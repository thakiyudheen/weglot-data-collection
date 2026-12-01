require('dotenv').config();

const fs = require('fs');
const os = require('os');
const path = require('path');

const OUTPUT = path.join(__dirname, '..', '.session', 'weglot_cookies.json');

// Read cookies from the browser profile, not from an existing saved session.
// This avoids restoring stale cookies over the profile being exported.
process.env.WEGLOT_SESSION_PATH = path.join(
  os.tmpdir(),
  `weglot-session-source-${process.pid}.json`
);

const { closeWeglotSession, openWeglotSession } = require('../weglot');
const { WEGLOT_DASHBOARD_URL } = require('../constants');

async function main() {
  const session = await openWeglotSession({ headless: false });
  try {
    await session.page.goto(WEGLOT_DASHBOARD_URL, {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    });
    const cookies = await session.page.cookies();
    const saved = cookies.filter((cookie) =>
      cookie.domain.toLowerCase().includes('weglot')
    );

    if (saved.length === 0) {
      throw new Error(
        'No Weglot cookies found. Log in with HEADLESS=false first.'
      );
    }

    fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
    fs.writeFileSync(OUTPUT, JSON.stringify(saved, null, 2), { mode: 0o600 });
    console.log(
      `Saved ${saved.length} cookies (${saved
        .map((cookie) => cookie.name)
        .join(',')}) to ${OUTPUT}`
    );
  } finally {
    await closeWeglotSession(session);
  }
}

main().catch((err) => {
  console.error('Could not save Weglot cookies:', err.message);
  process.exit(1);
});
