const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');

puppeteer.use(StealthPlugin());

const loggerFactory = require('./logger');
const {
  DEFAULT_VIEWPORT,
  INACTIVE_TABLE_SELECTOR,
  LIMIT_TABLE_SELECTOR,
  LOGIN_TIMEOUT_MS,
  NO_RESULTS_SELECTOR,
  NO_RESULTS_TEXT,
  PAGE_LOAD_WAIT_MS,
  SERVICE_NAME,
  VARIABLES_LOAD_TIMEOUT_MS,
  WEGLOT_DASHBOARD_URL,
  WEGLOT_LOGIN_URL,
} = require('./constants');
const { fetchInputRows, postCrawlResults } = require('./sheet');
const { isDryRun, isHeadless, requestJitter, sleep } = require('./utils');

const logger = loggerFactory(SERVICE_NAME);

// Docker uses the same persistent Chrome profile pattern as the Google
// crawler: the profile lives in chrome_session/ next to the app.
const USER_DATA_DIR = String(
  process.env.WEGLOT_USER_DATA_DIR || path.join(__dirname, 'chrome_session')
).trim();
// Login-page screenshots are saved in the project folder.
const SCREENSHOT_DIR = path.join(__dirname, 'screenshots');
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const USERNAME_SELECTOR = '#username, input[name="_username"]';
const PASSWORD_SELECTOR = '#password, input[name="_password"]';
const LOGIN_BUTTON_SELECTOR =
  '#login-form button[name="login"], #login-form button.g-recaptcha, #login-form button[type="submit"]';

class WeglotAuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WeglotAuthError';
  }
}

// Weglot served a block page ("Invalid recaptcha" / "not allowed"). Retrying does not help.
class WeglotBlockedError extends WeglotAuthError {
  constructor(message) {
    super(message);
    this.name = 'WeglotBlockedError';
    this.code = 'BLOCKED_BY_WEGLOT';
  }
}

const MAX_LOGIN_ATTEMPTS = 3;
const LOGIN_RETRY_DELAY_MS = 15000;

// ==========================================
// Session and authentication
// ==========================================

async function isLoginPage(page) {
  const url = page.url();
  if (url.includes('/login')) return true;

  const title = await page.title().catch(() => '');
  if (/welcome back|log in|sign in/i.test(title)) {
    const form = await page.$('#login-form').catch(() => null);
    if (form) {
      await form.dispose();
      return true;
    }
  }
  return false;
}

async function gotoAfterLogin(page, targetUrl) {
  const url = targetUrl || WEGLOT_DASHBOARD_URL;
  if (page.url() === url) return;

  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    logger.info({ url }, 'Navigated to target URL after Weglot login');
  } catch (err) {
    logger.warn({ err: err.message, url }, 'Could not navigate after login');
  }
}

/** Clicks "Accept All" on the Axeptio cookie banner if it is showing. */
async function dismissCookieBanner(page) {
  const button = await page.$('#axeptio_btn_acceptAll').catch(() => null);
  if (!button) return false;
  await button.click().catch(() => {});
  logger.info('Accepted the Weglot cookie banner');
  await sleep(1000);
  return true;
}

/**
 * Logs what the page shows: URL, title, login form text, its fields and
 * buttons, any error messages, and whether reCAPTCHA is on the page.
 */
async function logLoginPageState(page, label, { screenshot = false } = {}) {
  const state = await page
    .evaluate(() => {
      const textOf = (el) =>
        el ? (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim() : '';
      const form = document.querySelector('#login-form');
      const fieldRoot = form || document;
      return {
        url: location.href,
        title: document.title,
        loginFormFound: Boolean(form),
        formText: textOf(form).slice(0, 1000),
        fields: Array.from(fieldRoot.querySelectorAll('input, button, label')).map((el) => ({
          tag: el.tagName.toLowerCase(),
          name: el.getAttribute('name'),
          id: el.id || null,
          type: el.getAttribute('type'),
          text: textOf(el) || el.value || null,
        })),
        alerts: Array.from(
          document.querySelectorAll('[role="alert"], .alert, .error, .invalid-feedback, .form-error')
        )
          .map(textOf)
          .filter(Boolean)
          .slice(0, 10),
        recaptchaFrames: document.querySelectorAll('iframe[src*="recaptcha"]').length,
        bodyText: textOf(document.body).slice(0, 1000),
      };
    })
    .catch((err) => ({ evaluateError: err.message, url: page.url() }));

  logger.warn({ label, ...state }, 'Weglot login page state');

  if (screenshot) {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    const file = path.join(SCREENSHOT_DIR, `weglot-login-${label}-${Date.now()}.png`);
    await page
      .screenshot({ path: file, fullPage: true })
      .then(() => logger.warn({ label, file }, 'Weglot login screenshot saved'))
      .catch((err) =>
        logger.warn({ label, err: err.message }, 'Could not save Weglot login screenshot')
      );
  }
}

/**
 * Goes to the Weglot login page and signs in with WEGLOT_EMAIL and
 * WEGLOT_PASSWORD. The login button is the reCAPTCHA-enabled submit button.
 */
async function attemptLogin(page, targetUrl) {
  await sleep(requestJitter());
  try {
    await page.goto(WEGLOT_LOGIN_URL, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
  } catch (err) {
    logger.warn(
      { err: err.message },
      'Initial Weglot login navigation failed, checking login state anyway'
    );
  }

  await dismissCookieBanner(page);
  await logLoginPageState(page, 'root-page', { screenshot: true });
  await throwIfBlocked(page);

  if (!(await isLoginPage(page))) {
    logger.info('Weglot session is active');
    await gotoAfterLogin(page, targetUrl);
    return;
  }

  const email = String(process.env.WEGLOT_EMAIL || '').trim();
  const password = process.env.WEGLOT_PASSWORD || '';
  if (!email || !password) {
    throw new WeglotAuthError(
      'WEGLOT_EMAIL or WEGLOT_PASSWORD is not set, cannot sign in'
    );
  }

  logger.info(
    { url: page.url(), emailChars: email.length, passwordChars: password.length },
    'Filling Weglot login form'
  );
  await logLoginPageState(page, 'before-fill');

  try {
    await page.waitForSelector(USERNAME_SELECTOR, { timeout: 30000 });
    await page.type(USERNAME_SELECTOR, email, { delay: 30 });
    await page.waitForSelector(PASSWORD_SELECTOR, { timeout: 30000 });
    await page.type(PASSWORD_SELECTOR, password, { delay: 30 });

    await sleep(300 + Math.random() * 400);
    await page.click(LOGIN_BUTTON_SELECTOR);
    logger.info('Clicked Weglot login button');
  } catch (err) {
    await logLoginPageState(page, 'submit-failed');
    throw new WeglotAuthError(`Could not submit Weglot login: ${err.message}`);
  }

  await sleep(3000);
  await logLoginPageState(page, 'after-submit', { screenshot: true });
  await throwIfBlocked(page);

  const deadline = Date.now() + LOGIN_TIMEOUT_MS;
  let lastStateLog = Date.now();
  while (Date.now() < deadline) {
    if (!(await isLoginPage(page))) {
      logger.info({ url: page.url() }, 'Signed in to Weglot');
      await gotoAfterLogin(page, targetUrl);
      return;
    }
    await throwIfBlocked(page);
    if (Date.now() - lastStateLog >= 15000) {
      lastStateLog = Date.now();
      await logLoginPageState(page, 'still-on-login', { screenshot: true });
    }
    await sleep(1500);
  }

  await logLoginPageState(page, 'timeout', { screenshot: true });
  throw new WeglotAuthError(
    `Weglot login unsuccessful, still on ${page.url()}. If reCAPTCHA is blocking, run HEADLESS=false and sign in once manually.`
  );
}

/** Throws WeglotBlockedError when the page shows Weglot's block message. */
async function throwIfBlocked(page) {
  const text = await page
    .evaluate(() => (document.body ? document.body.innerText : ''))
    .catch(() => '');
  if (/invalid recaptcha|not allowed in here/i.test(text)) {
    logger.error({ url: page.url() }, 'Weglot blocked the login (BLOCKED_BY_WEGLOT)');
    throw new WeglotBlockedError(
      'BLOCKED_BY_WEGLOT: Weglot rejected this browser ("Invalid recaptcha"). Retrying will not help; ask Weglot to allow this server.'
    );
  }
}

/**
 * Signs in up to MAX_LOGIN_ATTEMPTS times for transient failures.
 * In production, a captcha/block page is also retried: refresh the login page and
 * try again, up to MAX_LOGIN_ATTEMPTS times total.
 */
async function ensureAuthenticated(page, targetUrl = WEGLOT_DASHBOARD_URL) {
  const retryBlocked = process.env.NODE_ENV === 'production';
  let lastError;

  for (let attempt = 1; attempt <= MAX_LOGIN_ATTEMPTS; attempt++) {
    try {
      return await attemptLogin(page, targetUrl);
    } catch (err) {
      const isBlocked = err instanceof WeglotBlockedError;
      const canRetryBlocked = isBlocked && retryBlocked && attempt < MAX_LOGIN_ATTEMPTS;
      const canRetryAuth = !isBlocked && err instanceof WeglotAuthError && attempt < MAX_LOGIN_ATTEMPTS;

      if (!canRetryBlocked && !canRetryAuth) {
        throw err;
      }

      lastError = err;
      logger.warn(
        {
          attempt,
          maxAttempts: MAX_LOGIN_ATTEMPTS,
          blocked: isBlocked,
          err: err.message,
        },
        isBlocked
          ? 'Weglot captcha/block detected, refreshing and retrying login'
          : 'Weglot login attempt failed'
      );

      await sleep(LOGIN_RETRY_DELAY_MS * attempt);

      // On captcha/block, refresh and go back to the login page before the next try.
      if (isBlocked) {
        try {
          await page.goto(WEGLOT_LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
          await sleep(2000);
        } catch (navErr) {
          logger.warn({ err: navErr.message }, 'Could not refresh login page after captcha/block');
        }
      }
    }
  }

  throw lastError;
}

async function openWeglotSession({ headless = true } = {}) {
  const isProduction = process.env.NODE_ENV === 'production';

  logger.info(
    { headless, userDataDir: USER_DATA_DIR },
    'Launching Puppeteer for Weglot'
  );

  const browser = await puppeteer.launch({
    headless,
    userDataDir: USER_DATA_DIR,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--lang=en-US',
      `--window-size=${DEFAULT_VIEWPORT.width},${DEFAULT_VIEWPORT.height}`,
      '--disable-blink-features=AutomationControlled',
      ...(isProduction
        ? ['--disable-dev-shm-usage', '--single-process', '--no-zygote']
        : []),
      ...(headless ? [] : ['--start-maximized']),
    ],
    ignoreDefaultArgs: ['--enable-automation'],
  });

  try {
    const page = await browser.newPage();
    await page.setUserAgent(USER_AGENT);
    await page.setViewport(DEFAULT_VIEWPORT);
    return { browser, page };
  } catch (err) {
    await browser.close();
    throw err;
  }
}

async function closeWeglotSession({ browser }) {
  await browser.close();
}

// ==========================================
// Crawling by row type
// ==========================================

function normalizeType(what) {
  const value = String(what || '')
    .toLowerCase()
    .replace(/[.\s]+$/g, '');
  if (/inactive\s+translations?|inactive/.test(value)) return 'inactive';
  if (/variables?/.test(value)) return 'variables';
  if (/translation\s+limit|limit/.test(value)) return 'limit';
  return 'unknown';
}

function resolveUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) throw new Error('Where URL is empty');
  if (/^https?:\/\//i.test(raw)) return raw;
  return new URL(raw, WEGLOT_DASHBOARD_URL).toString();
}

async function waitForTable(page, selector, timeout = 15000) {
  try {
    const table = await page.waitForSelector(selector, { timeout });
    await table.dispose();
    return true;
  } catch {
    return false;
  }
}

/** Translation limit: "42,310 / 50,000 words" from the project table. */
async function extractTranslationLimit(page) {
  const found = await waitForTable(page, LIMIT_TABLE_SELECTOR);
  if (!found) return {};

  return page.evaluate((selector) => {
    const getHeaders = (table) => {
      const headerCells = Array.from(table.querySelectorAll('thead th'));
      if (headerCells.length === 0) {
        const firstRow = table.querySelector('tr');
        if (firstRow) {
          return Array.from(firstRow.querySelectorAll('th'));
        }
      }
      return headerCells;
    };

    const table = document.querySelector(selector);
    if (!table) return {};

    const headers = getHeaders(table).map((cell) =>
      cell.innerText.trim().toLowerCase()
    );
    const totalIndex = headers.findIndex((header) =>
      header.includes('total words')
    );
    const limitIndex = headers.findIndex((header) => header.includes('limit'));
    if (totalIndex === -1) return {};

    const rows = table.querySelectorAll('tbody tr');
    const dataRows = rows.length > 0 ? rows : table.querySelectorAll('tr');

    for (const tr of dataRows) {
      const cells = Array.from(tr.querySelectorAll('td'));
      const totalText = (cells[totalIndex]?.innerText || '').trim();
      if (!totalText) continue;

      const limitText =
        limitIndex >= 0 ? (cells[limitIndex]?.innerText || '').trim() : '';
      const limitValue = limitText
        .replace(/\bwords?\b/gi, '')
        .replace(/\s+/g, ' ')
        .trim();

      return {
        limit: limitValue ? `${totalText} / ${limitValue} words` : totalText,
      };
    }

    return {};
  }, LIMIT_TABLE_SELECTOR);
}

/** Inactive translations: language -> Total Words value. */
async function extractInactiveTranslations(page) {
  const found = await waitForTable(page, INACTIVE_TABLE_SELECTOR);
  if (!found) return {};

  return page.evaluate((selector) => {
    const getHeaders = (table) => {
      const headerCells = Array.from(table.querySelectorAll('thead th'));
      if (headerCells.length === 0) {
        const firstRow = table.querySelector('tr');
        if (firstRow) {
          return Array.from(firstRow.querySelectorAll('th'));
        }
      }
      return headerCells;
    };

    for (const table of document.querySelectorAll(selector)) {
      const headers = getHeaders(table).map((cell) =>
        cell.innerText.trim().toLowerCase()
      );
      const languageIndex = headers.findIndex((header) =>
        header.includes('language')
      );
      const totalIndex = headers.findIndex((header) =>
        header.includes('total words')
      );
      if (languageIndex === -1 || totalIndex === -1) continue;

      const rows = table.querySelectorAll('tbody tr');
      const dataRows = rows.length > 0 ? rows : table.querySelectorAll('tr');
      const result = {};

      for (const tr of dataRows) {
        const cells = Array.from(tr.querySelectorAll('td'));
        const language = (cells[languageIndex]?.innerText || '')
          .replace(/\s+/g, ' ')
          .trim();
        const totalWords = (cells[totalIndex]?.innerText || '')
          .replace(/\s+/g, ' ')
          .trim();
        if (!language || !totalWords) continue;
        result[language] = totalWords;
      }

      if (Object.keys(result).length > 0) return result;
    }
    return {};
  }, INACTIVE_TABLE_SELECTOR);
}

const VARIABLES_WORD_SELECTOR =
  '.word_from, [class*="word_from"], [data-testid*="source"]';
const VARIABLES_TRANSLATION_SELECTOR =
  '.word_to, [class*="word_to"], [data-testid*="translation"]';

/** Variables pages render late, so poll until data appears or the timeout ends. */
async function variablesState(page) {
  return page.evaluate(
    (cardSelector, expectedText, wordSelector, translationSelector) => {
      const textOf = (node) =>
        node
          ? String(node.innerText || node.textContent || node.value || '').trim()
          : '';

      const cards = Array.from(document.querySelectorAll(cardSelector));
      const hasNoResults = cards.some((node) => {
        const text = textOf(node);
        return (
          /No results/i.test(text) ||
          text.toLowerCase().includes(expectedText.toLowerCase())
        );
      });
      if (hasNoResults) return { ready: true, status: 'no-results' };

      for (const table of document.querySelectorAll('table')) {
        const headers = Array.from(table.querySelectorAll('thead th')).map(
          (cell) => textOf(cell).toLowerCase()
        );
        const sourceIndex = headers.findIndex(
          (header) =>
            header.includes('source') ||
            header.includes('original') ||
            header.includes('variable') ||
            header.includes('phrase')
        );
        const translationIndex = headers.findIndex(
          (header) =>
            header.includes('translation') ||
            header.includes('translated') ||
            header.includes('target')
        );
        if (sourceIndex === -1 || translationIndex === -1) continue;

        const firstRow =
          table.querySelector('tbody tr') || table.querySelector('tr');
        if (!firstRow) continue;
        const cells = Array.from(firstRow.querySelectorAll('td'));
        if (textOf(cells[sourceIndex]) || textOf(cells[translationIndex])) {
          return { ready: true, status: 'entry' };
        }
      }

      if (
        textOf(document.querySelector(wordSelector)) ||
        textOf(document.querySelector(translationSelector))
      ) {
        return { ready: true, status: 'entry' };
      }

      return {
        ready: false,
        status: cards.length > 0 ? 'empty-card' : 'waiting',
      };
    },
    NO_RESULTS_SELECTOR,
    NO_RESULTS_TEXT,
    VARIABLES_WORD_SELECTOR,
    VARIABLES_TRANSLATION_SELECTOR
  );
}

async function waitForVariables(page, timeout = VARIABLES_LOAD_TIMEOUT_MS) {
  const deadline = Date.now() + timeout;
  let state = { ready: false, status: 'waiting' };

  while (Date.now() < deadline) {
    state = await variablesState(page);
    if (state.ready) return state;
    await sleep(500);
  }

  return state;
}

/** Variables: { entry: "source -> translation" }, { entry: "" } or {}. */
async function extractVariables(page) {
  const state = await waitForVariables(page);
  const result = await page.evaluate(
    (cardSelector, expectedText, wordSelector, translationSelector) => {
      const textOf = (node) =>
        node
          ? String(node.innerText || node.textContent || node.value || '').trim()
          : '';

      const cards = Array.from(document.querySelectorAll(cardSelector));
      const hasNoResults = cards.some((node) => {
        const text = textOf(node);
        return (
          /No results/i.test(text) ||
          text.toLowerCase().includes(expectedText.toLowerCase())
        );
      });
      if (hasNoResults) return {};

      // Variable suggestion tables: source/original/variable -> translation.
      for (const table of document.querySelectorAll('table')) {
        const headers = Array.from(table.querySelectorAll('thead th')).map(
          (cell) => textOf(cell).toLowerCase()
        );
        const sourceIndex = headers.findIndex(
          (header) =>
            header.includes('source') ||
            header.includes('original') ||
            header.includes('variable') ||
            header.includes('phrase')
        );
        const translationIndex = headers.findIndex(
          (header) =>
            header.includes('translation') ||
            header.includes('translated') ||
            header.includes('target')
        );
        if (sourceIndex === -1 || translationIndex === -1) continue;

        const firstRow =
          table.querySelector('tbody tr') || table.querySelector('tr');
        if (!firstRow) continue;
        const cells = Array.from(firstRow.querySelectorAll('td'));
        const source = textOf(cells[sourceIndex]);
        const translation = textOf(cells[translationIndex]);
        if (source || translation) {
          return { entry: [source, translation].filter(Boolean).join(' -> ') };
        }
      }

      const fromText = textOf(document.querySelector(wordSelector));
      const toText = textOf(document.querySelector(translationSelector));
      if (fromText || toText) {
        return { entry: [fromText, toText].filter(Boolean).join(' -> ') };
      }

      if (cards.length > 0) return { entry: '' };
      return {};
    },
    NO_RESULTS_SELECTOR,
    NO_RESULTS_TEXT,
    VARIABLES_WORD_SELECTOR,
    VARIABLES_TRANSLATION_SELECTOR
  );

  logger.info(
    { status: state.status, resultKeys: Object.keys(result) },
    'Variables page checked'
  );
  return result;
}

async function crawlRow(session, row) {
  const type = normalizeType(row.what);
  const result = {
    what: row.what,
    row: row.row,
    where: row.where,
    result: {},
  };

  logger.info({ row: row.row, what: row.what, type }, 'Crawling Weglot row');

  try {
    const url = resolveUrl(row.where);
    await session.page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    });
    await session.page.waitForSelector('body', { timeout: 15000 }).catch(() => {});
    await sleep(PAGE_LOAD_WAIT_MS);

    if (await isLoginPage(session.page)) {
      throw new WeglotAuthError(
        'Weglot redirected to the login page while crawling'
      );
    }

    if (type === 'limit') {
      result.result = await extractTranslationLimit(session.page);
      if (Object.keys(result.result).length === 0) {
        result.result = { noResult: true };
      }
    } else if (type === 'inactive') {
      result.result = await extractInactiveTranslations(session.page);
      if (Object.keys(result.result).length === 0) {
        result.result = { noResult: true };
      }
    } else if (type === 'variables') {
      result.result = await extractVariables(session.page);
    } else {
      result.result = { error: `Unknown what type: ${row.what}` };
    }

    logger.info(
      {
        row: result.row,
        what: result.what,
        resultKeys: Object.keys(result.result || {}),
      },
      'Weglot row result'
    );
  } catch (err) {
    result.result = { error: err.message };
    logger.error(
      { row: result.row, err: err.message },
      'Weglot row failed'
    );
  }

  return result;
}

async function run(res) {
  const dryRun = isDryRun();
  const rows = await fetchInputRows();
  logger.info({ totalRows: rows.length }, 'Fetched Weglot input rows');

  if (rows.length === 0) {
    return res.status(200).send({
      success: true,
      message: 'Ok',
      totalRows: 0,
      failedCount: 0,
      failedRowNumbers: [],
      results: [],
      dryRun,
    });
  }

  const session = await openWeglotSession({ headless: isHeadless() });
  try {
    await ensureAuthenticated(session.page, WEGLOT_DASHBOARD_URL);

    const results = [];
    for (const row of rows) {
      results.push(await crawlRow(session, row));
      await sleep(requestJitter());
    }

    let posted;
    if (!dryRun) {
      posted = await postCrawlResults(results);
    } else {
      logger.info({ rows: results.length }, 'Dry run enabled, rows not posted');
    }

    const failedResults = results.filter(
      (result) => result.result && result.result.error
    );
    const failedRowNumbers = failedResults.map((result) => result.row);
    const success = failedResults.length === 0;
    const summary = {
      success,
      totalRows: rows.length,
      failedCount: failedResults.length,
      failedRowNumbers,
      results,
      posted,
      dryRun,
    };

    logger.info({ resultCount: results.length }, 'Weglot crawl results ready');
    

    if (success) {
      logger.info(
        {
          totalRows: summary.totalRows,
          failedCount: summary.failedCount,
          dryRun,
        },
        'Weglot crawl completed successfully'
      );
    } else {
      logger.error(
        {
          totalRows: summary.totalRows,
          failedCount: summary.failedCount,
          failedRowNumbers,
        },
        'Weglot crawl finished with failures'
      );
    }

    return res.status(200).send({ ...summary, message: 'Ok' });
  } finally {
    await closeWeglotSession(session);
  }
}

module.exports = {
  closeWeglotSession,
  crawlRow,
  ensureAuthenticated,
  extractInactiveTranslations,
  extractTranslationLimit,
  extractVariables,
  normalizeType,
  openWeglotSession,
  run,
};
