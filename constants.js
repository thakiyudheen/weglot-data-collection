const SERVICE_NAME = 'weglot-crawler-automation';

const WEGLOT_LOGIN_URL = 'https://dashboard.weglot.com/login';
const WEGLOT_DASHBOARD_URL = 'https://dashboard.weglot.com/';
const DEFAULT_OUTPUT_TYPE = 'Output';
const LOGIN_TIMEOUT_MS = 2 * 60 * 1000;
const DEFAULT_VIEWPORT = { width: 1920, height: 1080 };

function positiveInt(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

// Give Weglot's client-side tables/cards time to render before reading them.
const PAGE_LOAD_WAIT_MS = positiveInt(process.env.WEGLOT_PAGE_WAIT_MS, 2500);
const VARIABLES_LOAD_TIMEOUT_MS = positiveInt(
  process.env.WEGLOT_VARIABLES_TIMEOUT_MS,
  12000
);

const LIMIT_TABLE_SELECTOR = 'table.table-hover.table-clickable';
const INACTIVE_TABLE_SELECTOR = 'table.table';
const NO_RESULTS_SELECTOR = 'div.card-full';
const NO_RESULTS_TEXT =
  'No translation variable suggestions were found.';

module.exports = {
  DEFAULT_OUTPUT_TYPE,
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
};
