/**
 * Minimal structured logger.
 *
 * Usage:
 *   const loggerFactory = require('./logger');
 *   const logger = loggerFactory('my-service');
 *   logger.info('Started');
 *   logger.info({ count: 3 }, 'Saved items');
 *   logger.error({ err: err.message }, 'Failed');
 *
 * Output is one JSON object per line (Google Cloud Logging friendly):
 *   { "severity": "INFO", "name": "my-service", "time": "...", "payload": {...}, "msg": "..." }
 *
 * Env vars:
 *   LOGS_ENABLED=false  -> silence all output
 *   LOGS_LEVEL=debug|info|warn|error|critical (default: debug)
 */

const LEVELS = { debug: 20, info: 30, warn: 40, error: 50, critical: 60 };

const SEVERITY = {
  debug: 'DEBUG',
  info: 'INFO',
  warn: 'WARN',
  error: 'ERROR',
  critical: 'CRITICAL',
};

// Keys that stay at the root of the log entry; everything else goes under `payload`.
const ROOT_KEYS = ['err', 'msg', 'req', 'res', 'request', 'response', 'errors', 'responseTime'];

const logsEnabled = !(process.env.LOGS_ENABLED === 'false');
const logsLevel = LEVELS[process.env.LOGS_LEVEL] ? process.env.LOGS_LEVEL : 'debug';
const minLevel = LEVELS[logsLevel];

function serializeError(err) {
  if (err instanceof Error) {
    return { type: err.name, message: err.message, stack: err.stack };
  }
  return err;
}

function buildEntry(name, level, args) {
  const [first, second] = args;
  let root = {};
  let payload = {};

  if (args.length > 1 && typeof first === 'string') {
    // logger.info('label', 'message') -> payload.payload = label
    payload = { payload: first };
    root.msg = second;
  } else if (args.length > 1 && first && typeof first === 'object') {
    // logger.info({ ...fields }, 'message')
    for (const [key, value] of Object.entries(first)) {
      if (key === 'payload') continue;
      if (ROOT_KEYS.includes(key)) {
        root[key] = key === 'err' ? serializeError(value) : value;
      } else {
        payload[key] = value;
      }
    }
    if (first.payload && typeof first.payload === 'object') {
      payload = { ...payload, ...first.payload };
    }
    root.msg = first.msg || second;
  } else if (first instanceof Error) {
    root.err = serializeError(first);
    root.msg = first.message;
  } else if (first !== undefined) {
    root.msg = typeof first === 'object' ? JSON.stringify(first) : String(first);
  }

  const entry = {
    severity: SEVERITY[level],
    name,
    time: new Date().toISOString(),
    ...root,
  };
  if (Object.keys(payload).length) {
    entry.payload = payload;
  }
  return entry;
}

function write(level, entry) {
  const line = JSON.stringify(entry) + '\n';
  // warn/error/critical go to stderr so they're easy to separate from normal output
  if (LEVELS[level] >= LEVELS.warn) {
    process.stderr.write(line);
  } else {
    process.stdout.write(line);
  }
}

module.exports = function loggerFactory(name) {
  const logger = {};

  for (const level of Object.keys(LEVELS)) {
    logger[level] = (...args) => {
      if (!logsEnabled || LEVELS[level] < minLevel) return;
      write(level, buildEntry(name, level, args));
    };
  }

  return logger;
};
