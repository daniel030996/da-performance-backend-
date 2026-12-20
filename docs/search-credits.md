# Search credits

Ask Toby uses a server-side search balance for the iOS and Android apps. The public website stays unlimited unless `WEB_FREE_SEARCH_LIMIT` is set.

## What counts as a search

A search is used when:

- a diagnosis returns ranked fault results for a vehicle and a symptom (`Start Diagnosis` / `Ask Toby`)
- an OBD lookup returns a known code explanation

A search is **not** used for:

- a DVLA registration lookup on its own
- opening Handy Guides, My Garage, or search history
- an automatic re-run after changing year, fuel, engine or trim on the same diagnosis
- a failed lookup (invalid plate, unknown OBD code, empty symptom)

The same definition is used for the website free-search limit.

## App balance

- Paid download (£3.99) includes **5 searches**.
- Top-up product `searches_10`: **10 searches for £1.99**.
- Credits live on the server, keyed by an anonymous account. The app stores a device id and a restore token so the balance can come back after a reinstall.
- `Restore Purchases` re-links the restore token and any unused `searches_10` receipts. Each store transaction is credited once.

## Website limit (off by default)

`WEB_FREE_SEARCH_LIMIT` is unset on the live site today. With the flag off:

- `/api/credits/config` returns `webFreeSearchLimit: null`
- `public/web-limit.js` does nothing
- website diagnosis and OBD lookups stay unlimited

Set `WEB_FREE_SEARCH_LIMIT=3` (or `true`) to give each website visitor 3 free searches, then show App Store and Google Play links.

## Persistence

Credits use the existing `REDIS_URL` Key Value instance (`da-performance-search-log`). Keys:

- `da:credit:acct:<id>`
- `da:credit:device:<hash>`
- `da:credit:restore:<hash>`
- `da:credit:token:<hash>`
- `da:credit:used:<id>`
- `da:credit:tx:<platform>:<hash>`
- `da:web:visitor:<hash>`

If `REDIS_URL` is unset, credits sit in process memory (local testing only).

## Environment variables

Never commit real values.

| Name | Purpose |
|---|---|
| `REDIS_URL` | Existing Key Value URL. Required in production so credits survive deploys. |
| `WEB_FREE_SEARCH_LIMIT` | Website free searches. Unset/0/false/off = disabled. `3` or `true` = 3 searches. |
| `APP_INITIAL_SEARCHES` | Searches granted to a new app account. Default `5`. |
| `CREDITS_TEST_MODE` | `1` only in automated tests. Never set on Render. |
| `APPLE_ISSUER_ID` | App Store Connect issuer id |
| `APPLE_KEY_ID` | App Store Connect API key id |
| `APPLE_PRIVATE_KEY` | `.p8` private key, with `\n` for newlines |
| `APPLE_BUNDLE_ID` | iOS bundle id, e.g. `uk.co.asktoby.app` |
| `GOOGLE_PLAY_PACKAGE_NAME` | Android application id, e.g. `uk.co.asktoby.app` |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Play Console service-account JSON |

Without the Apple or Google secrets, purchase endpoints return 503 and do not grant credits.
