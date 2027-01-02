# Ask Toby

Friendly UK car fault guide. Look up a registration (DVLA), pick a make and model, or check an OBD code. The page ranks likely faults and shows garage and DIY cost ranges.

This is **guidance only, not professional advice**.

The live site is the Render web service `da-performance-dvla-api` (https://da-performance-dvla-api.onrender.com/), deploying the `dvla-api` branch. The service name, environment variable names, API routes, Redis keys and `public/data/` paths stay as they are so the running deploy keeps working.

| Route | Purpose |
|---|---|
| `GET /` | Ask Toby (`public/index.html`). Styles and scripts are served minified from `/assets/<name>.<hash>.<ext>` with a long immutable cache. HTML stays `no-cache` and sends `Link` preload headers for the hashed CSS, hashed app script and the display font. `/app.js` and `/styles.css` use a short browser cache and a longer Cloudflare edge cache (`s-maxage=3600`, `stale-while-revalidate=86400`) with an ETag. Startup JSON (`catalog.json`, `trims.json`, `safety.json`, `legacy-faults.json`, `/obd/*.json`) is also served at hashed `/assets/….js` URLs so Cloudflare can cache it by default file extension. The original `.json` URLs stay in place. |
| `GET /privacy` | Privacy policy |
| `GET /faults/<make>` | Crawlable common-fault page for a make |
| `GET /faults/<make>/<model>` | Same for a popular (researched) model |
| `GET /sitemap.xml` | Generated at startup, with a stable `lastmod` from `public/data/index.json` mtime, including the fault pages. Cached for 5 minutes in the browser and 1 hour on the edge. |
| `GET /sw.js` | Lightweight service worker for the website. HTML is network-first, hashed `/assets/*` and startup JSON (`catalog.json`, `trims.json`, `safety.json`, `/obd/*`) try the network for a fresh versioned URL first and only reuse an older query-string match when offline, `/data/*` is stale-while-revalidate, and `/api/*` plus `/health` stay network-only. |
| `GET /favicon.ico` | Icon built from the existing 32×32 favicon |
| `GET /log.js` | Anonymous search logging used by the page |
| `GET /health` | `{"ok":true}` |
| `GET /api/site-hash` | `{sha256, bytes, files}` of the page shell and the assets split out of it (app script, parts shopping script, catalog, legacy faults, safety rules, OBD shards, styles, privacy, robots). `/sitemap.xml` is generated at request time and is not part of the hash. `public/data/` is not part of the hash. |
| `GET /api/config-public` | Public parts-shop config: retailer search templates and optional affiliate tags from env. Missing IDs are omitted so the page uses plain search links. |
| `POST /api/vehicle` | `{registration}` → DVLA Vehicle Enquiry (make, year, fuel, engine size, colour, MOT status, MOT expiry, tax status, tax due date, CO₂, Euro status, month of first registration, type approval, revenue weight). DVLA does not return the model, BHP or ECU. A successful result is cached for 6 hours at `dvla:v1:<REG>`. |
| `POST /api/log` | Anonymous search log `{type, make, model, query, matchedFault, count}` (`count` is the number of results shown, a whole number 0 to 50, optional). Registrations, VINs, NI numbers, postcodes, emails and phone numbers are stripped (see `scrub.js`). Plate lookups store no query text. |
| `GET /api/log?since=<id>&limit=1000` | Read log entries. Needs `Authorization: Bearer $LOG_READ_TOKEN` |
| `POST /api/log-fault` | Append a fault entry `{description, make, model, year, fuel, engine, timestamp}` (legacy `{vehicle, problem, time}` still accepted). Not used by the pages. |
| `GET /api/fault-log?limit=100` | Last logged faults. Needs `Authorization: Bearer $LOG_READ_TOKEN` |
| `GET /api/not-found?limit=100` | Recent unknown-path hits (path, timestamp, user agent). Same bearer token. Not public. |
| `POST /api/mot` | Optional DVSA MOT history for `{registration}`. Returns `{available:false}` with HTTP 200 when the DVSA env vars are unset, so the page never errors. When they are set, returns `{available:true, motHistory}` (latest test, mileage, advisories, major/dangerous defects, outstanding recall). Cached for 24 hours at `mot:v1:<REG>`. The page calls this after `/api/vehicle`, so the registration lookup does not wait on DVSA. |
| `GET /data/…` | Fault JSON used by the page. `Cache-Control: public, max-age=300, s-maxage=3600, stale-while-revalidate=86400` plus an ETag. Missing files answer `Cache-Control: no-store`. |

## Environment variables (set on the host, never committed)

- `DVLA_API_KEY` (required — the process exits if it is missing), `DVLA_API_URL` (optional)
- `REDIS_URL` — Key Value URL for the search log, fault log, DVLA lookup cache (`dvla:v1:<REG>`, 6 hours) and MOT history cache (`mot:v1:<REG>`, 24 hours). If unset, those caches use process memory and are lost on restart.
- `DVSA_API_KEY`, `DVSA_CLIENT_ID`, `DVSA_CLIENT_SECRET` — optional. All three are required before `/api/mot` calls the DVSA MOT History API. Leave them unset and the route returns `{available:false}`.
- `DVSA_TOKEN_URL` — optional OAuth token URL. Defaults to the published Microsoft Entra DVSA tenant (`https://login.microsoftonline.com/a455b827-244f-4c97-b5b4-ce5d13b4d00c/oauth2/v2.0/token`). Set this to the URL in the DVSA credential email if it differs.
- `DVSA_SCOPE_URL` — optional. Defaults to `https://tapi.dvsa.gov.uk/.default`.
- `DVSA_API_URL` — optional history URL prefix. Defaults to `https://history.mot.api.gov.uk/v1/trade/vehicles/registration/`.
- `LOG_READ_TOKEN` — bearer token for `GET /api/log`, `GET /api/fault-log` and `GET /api/not-found`
- `ALLOWED_ORIGINS` — comma-separated browser origins allowed to call the API (for example `https://da-performance-dvla-api.onrender.com`). Requests with no Origin, such as curl, are still allowed.
- `PORT` — set by the host
- `OWNER_EMAIL`, `OWNER_PASSWORD_HASH`, `OWNER_SESSION_SECRET` — owner sign-in. Leave all three unset to keep owner login disabled. See `docs/search-credits.md`.
- `AFFILIATE_AMAZON_TAG` — optional Amazon UK Associates tag (`tag=` on amazon.co.uk search links)
- `AFFILIATE_EBAY_CAMPID` — optional eBay Partner Network campaign ID (`campid` / `mkcid` on ebay.co.uk search links)
- `AFFILIATE_AWIN_ID` — optional Awin publisher ID. When set, Euro Car Parts and GSF Car Parts links go through `awin1.com`.
- `AFFILIATE_AWIN_ECP_MID` — optional Awin merchant ID for Euro Car Parts. Defaults to `3997`.
- `AFFILIATE_AWIN_GSF_MID` — optional Awin merchant ID for GSF Car Parts. Defaults to `12707`.

Redis keys stay `da:search-log` and `da:fault-log`. Unknown paths are kept separately in `da:not-found-log` (or memory when Redis is unset). Vehicle lookups use `dvla:v1:<REG>` (6 hours). MOT history uses `mot:v1:<REG>` (24 hours).

## Local run

```bash
npm install
DVLA_API_KEY=local npm start
```

Open http://localhost:3000 . A dummy key is enough to view the site and use make/model or OBD. A real DVLA key is required for a live registration lookup.

`public/index.html` is the page shell. The lookup behaviour is in `public/app.js`. Make and model lists (`catalog.json`), UK trim names where a published line-up gives them (`trims.json`), the older embedded fault notes (`legacy-faults.json`), safety rules (`safety.json`) and OBD codes (`public/obd/<first three characters>.json`, so P0420 is `P04.json`) load when they are needed. Lists are sorted when they are drawn. That keeps the first page small. `public/data/` is still the fault database and is maintained separately.

`GET /api/site-hash` hashes those shell files, in the order given by `files`, as `path + newline + bytes + newline`. `sha256` is that digest and `bytes` is the sum of the file sizes. It does not read `public/data/`.

## Search credits and the native apps

The iOS and Android apps live in `mobile/` (Capacitor). They use the Pocket Mechanic UI and talk to this server for vehicle lookup, fault data, and search credits.

- Paid app download: £3.99, includes 5 searches
- In-app top-up `searches_10`: 10 searches for £1.99
- Website free-search limit: `WEB_FREE_SEARCH_LIMIT`, **off unless set**

A search is a diagnosis that returns ranked fault results, or an OBD lookup that returns a known code. A registration lookup on its own does not use a search. See `docs/search-credits.md`.

Store launch steps for Daniel are in `docs/app-store-launch.md`. Cloud builds (no local Mac required) are in `.github/workflows/mobile-build.yml`.

Credit routes:

| Route | Purpose |
|---|---|
| `GET /api/credits/config` | Public flags and product ids |
| `POST /api/credits/session` | Create or restore an anonymous account |
| `GET /api/credits/balance` | Remaining searches (`Authorization: Bearer`) |
| `POST /api/credits/consume` | Atomic decrement, idempotent by `searchId` |
| `POST /api/iap/apple` | Validate an Apple `searches_10` purchase |
| `POST /api/iap/google` | Validate a Google Play `searches_10` purchase |
| `POST /api/iap/restore` | Restore account and unused top-ups |
| `POST /api/owner/login` | Owner email and password. Sets an HttpOnly cookie and returns a bearer token |
| `POST /api/owner/logout` | Ends the owner session |
| `GET /api/owner/me` | `{ owner, loginEnabled, unlimited }` |
