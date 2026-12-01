require('dotenv').config();

const express = require('express');
const loggerFactory = require('./logger');
const { SERVICE_NAME } = require('./constants');
const { main } = require('./index');

const logger = loggerFactory(SERVICE_NAME);
const app = express();

app.use(express.json({ limit: '1mb' }));

app.get('/health', (req, res) => {
  res.status(200).send({ success: true });
});

app.get('/api/crawl-weglot', main);
app.post('/api/crawl-weglot', main);

app.use((err, req, res, next) => {
  logger.error({ err: err.message }, 'Weglot Express request failed');
  res.status(500).send({ success: false });
});

const port = Number(process.env.PORT) || 8080;

if (require.main === module) {
  app.listen(port, () => {
    logger.info(
      { port, route: '/api/crawl-weglot' },
      'Weglot Express server listening'
    );
  });
}

module.exports = app;
