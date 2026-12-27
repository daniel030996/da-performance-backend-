# Search credits

Ask Toby uses a server-side search balance for the iOS and Android apps. The public website stays unlimited unless `WEB_FREE_SEARCH_LIMIT` is set.

## What counts as a search

A search is used when:

- a diagnosis returns ranked fault results for a vehicle and a symptom (`Start Diagnosis` / `Ask Toby`)
- viewing common faults for a selected make and model, when search credits or the website free-search limit are enabled
- an OBD lookup returns a known code explanation

A search is **not** used for:

- a DVLA registration lookup on its own
- viewing common faults on the website while `WEB_FREE_SEARCH_LIMIT` is off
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

Set `WEB_FREE_SEARCH_LIMIT=3` (or `true`) to give each website visitor 3 free searches, then show a paywall. Store buttons stay hidden until live App Store and Google Play URLs are configured; until then the dialog says the apps are coming soon.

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

## Owner sign-in

The site owner can sign in and then search without using credits or the website free-search limit. Regular visitors and app users stay on the normal credit rules.

Owner login is **disabled unless all three** of these Render environment variables are set:

| Name | Format |
|---|---|
| `OWNER_EMAIL` | The owner email address, for example `daniel@example.com` |
| `OWNER_PASSWORD_HASH` | `scrypt$16384$8$1$<salt>$<hash>` using base64url salt and hash |
| `OWNER_SESSION_SECRET` | Random string, at least 32 characters |

Generate the password hash and session secret (replace the password; never commit the output):

```bash
node -e "const c=require('crypto');const pw=process.argv[1];if(!pw){console.error('password required');process.exit(1)}const salt=c.randomBytes(16);c.scrypt(pw,salt,64,{N:16384,r:8,p:1},(e,h)=>{if(e)throw e;console.log('OWNER_PASSWORD_HASH=scrypt$16384$8$1$'+salt.toString('base64url')+'$'+h.toString('base64url'));console.log('OWNER_SESSION_SECRET='+c.randomBytes(32).toString('base64url'))})" 'choose-a-long-password'
```

The website stores the session in an HttpOnly `da_owner` cookie (`SameSite=Lax`, `Secure` on HTTPS). The apps store the bearer token from `POST /api/owner/login`. `POST /api/owner/logout` revokes the session. Failed logins are rate limited.

Owner routes:

| Route | Purpose |
|---|---|
| `POST /api/owner/login` | `{email, password}` → session cookie and bearer token |
| `POST /api/owner/logout` | Revoke the current owner session |
| `GET /api/owner/me` | Whether this request is the signed-in owner |
