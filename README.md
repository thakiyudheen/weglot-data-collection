# Weglot Crawler Automation (Docker)

This Docker version uses the same browser setup as
`google-review/incremental_google_review_docker`.

## Docker browser setup

- Base image: `ghcr.io/puppeteer/puppeteer:22.15.0`
- Chrome comes from the image at `/usr/bin/google-chrome-stable`
- `PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true`
- Puppeteer is pinned to `22.15.0`
- Persistent Chrome profile: `chrome_session/`
- No `puppeteer.config.cjs`, no `.cache/puppeteer`, no cookie JSON session file

Production launch args match the Google Docker crawler:

```text
--no-sandbox
--disable-setuid-sandbox
--lang=en-US
--window-size=1920,1080
--disable-blink-features=AutomationControlled
--disable-dev-shm-usage
--single-process
--no-zygote
--enable-automation removed via ignoreDefaultArgs
```

Only the `chrome_session/.gitkeep` placeholder is tracked; profile data inside
`chrome_session/` is ignored by Git but copied into the image at build time when
present. Log in once locally before building the final image if Weglot requires
manual reCAPTCHA completion.

## Build and run

```bash
docker build -t weglot-crawler .
docker run --env-file .env -p 8080:8080 weglot-crawler
```

`.env` is excluded from the image by `.dockerignore`; pass values with
`--env-file` or your host's environment settings.

For first-time manual login:

```bash
docker run --rm -it \
  --env-file .env \
  -e HEADLESS=false \
  -v "$PWD/chrome_session:/usr/src/app/chrome_session" \
  weglot-crawler npm run auth:check
```

## Apps Script web app

This crawler uses the Apps Script web app you already deployed. Leave that
script unchanged.

- `GET /exec?source=Weglot` → raw array from the `Index` tab:
  `[{ row, source, what, where }]`
- `POST /exec` → raw results array:
  `[{ what, row, where, result }]`

The web app inserts results at the top of the `Weglot` tab and maps
`inactive` keys into German/Spanish/French columns, `variables.entry` and
`limit.limit` into `Result`.

Set `WEGLOT_SHEET_WEBHOOK` to the `/exec` URL. Any `?token=...` query string is
preserved. `WEGLOT_SOURCE` defaults to `Weglot`.

## Crawl output

```js
{
  what: 'translation limit',
  row: 2,
  where: 'https://dashboard.weglot.com/...',
  result: { limit: '4,919,178 / 50,000 words' },
}
```

- `limit` → `{ limit: "<total words> / <word limit> words" }`
- `inactive` → `{ "English > German": "1,638,533", ... }` from `Total Words`
- `variables` → `{ entry: "Visa fee -> Visumgebühr" }`, `{ entry: "" }`, or `{}`

Every page waits `WEGLOT_PAGE_WAIT_MS` (default `2500` ms). Variable pages also
poll until data appears or `WEGLOT_VARIABLES_TIMEOUT_MS` (default `12000` ms).

## HTTP API

- `GET /health`
- `GET` or `POST /api/crawl-weglot`

## Environment variables

```sh
NODE_ENV=production
HEADLESS=true
DRY_RUN=true
LOGS_ENABLED=true
LOGS_LEVEL=info

WEGLOT_SHEET_WEBHOOK=
WEGLOT_EMAIL=
WEGLOT_PASSWORD=

WEGLOT_USER_DATA_DIR=/usr/src/app/chrome_session
WEGLOT_SOURCE=Weglot

WEGLOT_PAGE_WAIT_MS=2500
WEGLOT_VARIABLES_TIMEOUT_MS=12000
```

Start with `DRY_RUN=true`, verify the results, then set `DRY_RUN=false`.
