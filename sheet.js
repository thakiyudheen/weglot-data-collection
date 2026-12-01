const loggerFactory = require('./logger');
const { SERVICE_NAME } = require('./constants');

const logger = loggerFactory(SERVICE_NAME);

// The deployed Apps Script filters the Index tab with ?source=Weglot.
const WEGLOT_SOURCE =
  String(process.env.WEGLOT_SOURCE || 'Weglot').trim() || 'Weglot';

async function parseWebhookResponse(response, label) {
  const text = await response.text();
  let result;
  try {
    result = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `${label} did not return JSON (status ${response.status}): ${text.slice(
        0,
        250
      )}`
    );
  }

  if (result.error) {
    throw new Error(`Sheet Error: ${result.error}`);
  }
  if (result.ok === false) {
    throw new Error(`Sheet Error: ${result.error || 'unknown error'}`);
  }
  if (result.status === 'error') {
    throw new Error(`Sheet Error: ${result.message}`);
  }
  return result;
}

function webhookUrl(source) {
  const webhook = process.env.WEGLOT_SHEET_WEBHOOK;
  if (!webhook) {
    throw new Error('WEGLOT_SHEET_WEBHOOK is not set');
  }

  const url = new URL(webhook);
  if (source) url.searchParams.set('source', source);
  // Preserve any existing query values, e.g. ?token=...
  return url.toString();
}

async function readRows(source) {
  const response = await fetch(webhookUrl(source), {
    redirect: 'follow',
  });
  if (!response.ok) {
    throw new Error(`${source} webhook responded with status ${response.status}`);
  }

  const result = await parseWebhookResponse(response, `${source} webhook`);
  const rows = Array.isArray(result)
    ? result
    : Array.isArray(result.data)
    ? result.data
    : Array.isArray(result.result)
    ? result.result
    : null;
  if (!rows) {
    throw new Error(`${source} webhook returned an unknown response`);
  }
  return rows;
}

async function writeRows(data) {
  const response = await fetch(webhookUrl(), {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    throw new Error(`Sheet webhook HTTP error! status ${response.status}`);
  }
  return parseWebhookResponse(response, 'Sheet webhook');
}

function normalizeKey(key) {
  return String(key || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function pick(row, aliases) {
  const wanted = aliases.map(normalizeKey);
  for (const [key, value] of Object.entries(row || {})) {
    if (wanted.includes(normalizeKey(key))) return value;
  }
  return undefined;
}

/**
 * Reads the Apps Script task list.
 * GET /exec?source=Weglot -> [{ row, source, what, where }]
 */
async function fetchInputRows() {
  const rows = await readRows(WEGLOT_SOURCE);
  return rows
    .filter((row) => row && (pick(row, ['what']) || pick(row, ['where'])))
    .map((row, index) => ({
      row: Number(row.row || row.rowNumber || index + 2),
      source: String(pick(row, ['source']) || '').trim(),
      what: String(pick(row, ['what']) || '').trim(),
      where: String(pick(row, ['where', 'url']) || '').trim(),
      time: String(
        pick(row, [
          'time',
          'crawl frequency and time',
          'crawlfrequency',
          'frequency',
        ]) || ''
      ).trim(),
    }));
}

/**
 * Posts the raw results array to the Apps Script.
 * POST /exec body: [{ what, row, where, result }, ...]
 */
async function postCrawlResults(results) {
  const rows = results.map((result) => ({
    what: result.what,
    row: result.row,
    where: result.where,
    result: result.result || {},
  }));

  if (rows.length > 0) {
    await writeRows(rows);
  }

  logger.info({ rows: rows.length }, 'Posted Weglot crawl results');
  return { postedRows: rows.length };
}

module.exports = {
  fetchInputRows,
  postCrawlResults,
};
