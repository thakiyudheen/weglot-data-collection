const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function requestJitter() {
  return 2000 + Math.random() * 1500;
}

function isDryRun() {
  return String(process.env.DRY_RUN || '').toLowerCase() === 'true';
}

function isHeadless() {
  return process.env.HEADLESS === 'true';
}

function escapeCsv(value) {
  const text = value == null ? '' : String(value);
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

module.exports = {
  escapeCsv,
  isDryRun,
  isHeadless,
  requestJitter,
  sleep,
};
