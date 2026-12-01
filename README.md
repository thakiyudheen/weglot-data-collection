# Weglot Crawler Automation

Logs in to Weglot, reads sheet-driven rows, crawls the requested dashboard
pages with Puppeteer, and posts the results back through the same Apps Script
web app pattern used by the Reddit crawler.

## Folder and Puppeteer setup

This project mirrors `reddit-questions-crawler-api`:

- `puppeteer.config.cjs` keeps the Puppeteer browser cache in `.cache/puppeteer`.
- `.session/weglot_cookies.json` stores reusable login cookies.
- `user_data/` is the optional persistent Chrome profile.
- `scripts/save-weglot-cookies.js` exports the current browser profile cookies.
- `server.js` exposes the crawler over HTTP.

## Apps Script web app

This crawler uses the Apps Script web app you already deployed. Leave that
script unchanged; the older local `appscript.js`/`appsctip.js` files are not the
active contract.

The active webhook contract is:

- `GET /exec?source=Weglot` → raw array from the `Index` tab:
  `[{ row, source, what, where }]`
- `POST /exec` → raw results array:
  `[{ what, row, where, result }]`

The web app inserts those results at the top of the `Weglot` tab and maps
`inactive` keys into German/Spanish/French columns, `variables.entry` and
`limit.limit` into `Result`.

Copy the `/exec` URL into `WEGLOT_SHEET_WEBHOOK`. If you use a `?token=...`
query string, keep it in that URL; the crawler preserves it. `WEGLOT_SOURCE`
defaults to `Weglot`.

## Setup

1. Install dependencies: `npm install`.
2. Copy `.env.example` to `.env` (a blank `.env` is already present) and fill in:
   - `WEGLOT_SHEET_WEBHOOK`: the Apps Script web app URL, not the
     `docs.google.com/spreadsheets/...` URL.
   - `WEGLOT_EMAIL` and `WEGLOT_PASSWORD`.
3. Keep `HEADLESS=false` and `DRY_RUN=true` for the first local run so you can
   complete any reCAPTCHA prompt and verify the crawled values.
4. Run `npm test` for a local crawl, or `npm run auth:check` to only verify the
   Weglot login.
5. After a successful headed login, run `npm run save:session` to write the
   current Weglot cookies to `.session/weglot_cookies.json`.

## Input rows

The crawler calls the webhook with `?type=Input` and expects these headers:

- `Source`
- `What`
- `where`
- `Crawl frequency and time`
- `to be added to` is present in the sheet but is not sent to the crawler.

Column names are matched case-insensitively, so `Where`/`where` both work.
All rows are combined into one array:

```js
[
  {
    row: 2,
    source: 'Weglot',
    what: 'translation limit',
    where: 'https://dashboard.weglot.com/workspaces/w-1c2392133a/projects',
    time: 'Wednesday morning 8 am IST',
  },
]
```

### Supported `What` values

Normalization ignores case, extra whitespace and a trailing period:

- `translation limit` → `limit`
- `inactive translations.` → `inactive`
- `Variables - german` → `variables`
- `Variables - spanish` → `variables`
- `Variables - french` → `variables`

## Crawl rules

Each crawled row is returned in this simple shape:

```js
{
  what: 'translation limit',
  row: 2,
  where: 'https://dashboard.weglot.com/...',
  result: { limit: '42,310 / 50,000 words' },
}
```

- `limit`: opens the `where` URL and reads `table.table-hover.table-clickable`.
  Result: `{ limit: "<total words> / <word limit> words" }`.
- `inactive`: opens the `where` URL and reads `table.table`, using the
  `Language` and `Total Words` columns. Result:
  `{ "<countryName>": "<totalWords>", ... }`.
- `variables`: opens the `where` URL, waits for the late-rendering cards/tables,
  then looks for a suggestion table or Weglot word nodes. Result:
  `{ entry: "Visa fee -> Visumgebühr" }`, `{ entry: "" }`, or `{}` when there
  are no suggestions.

Every page is given `WEGLOT_PAGE_WAIT_MS` (default `2500` ms) to render before
reading. Variable pages additionally poll until data appears or
`WEGLOT_VARIABLES_TIMEOUT_MS` (default `12000` ms) is reached. The crawler still
waits between rows before moving to the next one.

Failures are kept as `{ error: "<message>" }` inside `result`.

## HTTP API

- `GET /health`
- `GET` or `POST /api/crawl-weglot`

The Express server reuses the same `main` handler as `local.js`, so response
shape and error handling are identical.

Example response:

```json
{
  "success": true,
  "message": "Ok",
  "totalRows": 3,
  "failedCount": 0,
  "failedRowNumbers": [],
  "results": [],
  "dryRun": true
}
```

## Environment variables

```sh
WEGLOT_SHEET_WEBHOOK=
WEGLOT_EMAIL=
WEGLOT_PASSWORD=
HEADLESS=false
DRY_RUN=true
LOGS_ENABLED=true
LOGS_LEVEL=debug
WEGLOT_SESSION_PATH=
WEGLOT_USER_DATA_DIR=
WEGLOT_SOURCE=Weglot
WEGLOT_COOKIES_JSON=
WEGLOT_PAGE_WAIT_MS=2500
WEGLOT_VARIABLES_TIMEOUT_MS=12000
```

`WEGLOT_SESSION_PATH` overrides `.session/weglot_cookies.json`.
`WEGLOT_USER_DATA_DIR` overrides `./user_data`. On Render, use
`.env.render.example` and either a secret file or `WEGLOT_COOKIES_JSON`.

Render Web Service settings:

```text
Build Command: npm install
Start Command: npm start
Health Check Path: /health
```

## Notes

- `DRY_RUN=true` crawls without posting to the sheet.
- Cookies, credentials and OTPs are never logged; only counts and field lengths
  are logged.
- Logging uses the local `logger.js` helper with no direct `console.*` calls in
  the crawler logic.
