require('dotenv').config();

const loggerFactory = require('./logger');
const { SERVICE_NAME, WEGLOT_DASHBOARD_URL } = require('./constants');
const {
  closeWeglotSession,
  ensureAuthenticated,
  openWeglotSession,
} = require('./weglot');
const { isHeadless } = require('./utils');

const logger = loggerFactory(SERVICE_NAME);

async function main() {
  const session = await openWeglotSession({ headless: isHeadless() });
  try {
    await ensureAuthenticated(session.page, WEGLOT_DASHBOARD_URL);
    logger.info({ url: session.page.url() }, 'Weglot auth check succeeded');
  } finally {
    await closeWeglotSession(session);
  }
}

main()
  .then(() => logger.info('Weglot auth check finished'))
  .catch((err) => {
    logger.error({ err: err.message }, 'Weglot auth check failed');
    process.exitCode = 1;
  });
