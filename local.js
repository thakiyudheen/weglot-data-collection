require('dotenv').config();

const loggerFactory = require('./logger');
const { SERVICE_NAME } = require('./constants');
const { main } = require('./index');

const logger = loggerFactory(SERVICE_NAME);

const req = {
  method: 'GET',
  headers: {},
  body: {},
};

const res = {
  status(statusCode) {
    return {
      send: (data) => {
        console.log({ status: statusCode, data }, 'res.status.send');
      },
    };
  },
  send: (data) => {
    console.log({ data }, 'res.send');
  },
};

main(req, res)
  .then(() => logger.info('Local testing done'))
  .catch((err) => {
    logger.error({ err: err.message }, 'Local testing failed');
    process.exitCode = 1;
  })
  .finally(() => logger.info('Local testing finished'));
