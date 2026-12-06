# DA Performance backend (branch `dvla-api`)

Express service deployed on Render as `da-performance-dvla-api`.

| Route | Purpose |
|---|---|
| `GET /` | The DA Performance site (`public/index.html`, built from the master DA-PERFORMANCE.html) |
| `GET /log.js` | Search logging snippet loaded by the site |
| `GET /health` | `{"ok":true}` |
| `GET /api/site-hash` | `{sha256, bytes}` of `public/index.html` |
| `POST /api/log-fault` | Append a fault entry `{description, make, model, year, fuel, engine, timestamp}` (legacy `{vehicle, problem, time}` still accepted) |
| `GET /api/fault-log?limit=100` | Last logged faults; needs `Authorization: Bearer $LOG_READ_TOKEN` |
| `POST /api/vehicle` | `{registration}` → DVLA Vehicle Enquiry (make, model, year, fuel, engineSize, colour) |
| `POST /api/log` | Anonymous search/diagnosis log `{type, make, model, query, matchedFault}`; reg plates, emails and phone numbers are stripped |
| `GET /api/log?since=<id>&limit=1000` | Read log entries; needs `Authorization: Bearer $LOG_READ_TOKEN` |

## Environment variables (set in Render, never in files)
- `DVLA_API_KEY` (required), `DVLA_API_URL` (optional override)
- `REDIS_URL` – Render Key Value internal URL used to buffer the search log (in-memory fallback if unset; local testing only)
- `LOG_READ_TOKEN` – bearer token for `GET /api/log` and `GET /api/fault-log`
- `ALLOWED_ORIGINS` – comma-separated browser origins allowed to call the API (e.g. `https://da-performance-dvla-api.onrender.com`). Requests with no Origin (native apps, curl) still work.

## Updating the site
`public/index.html` is generated: the master file plus one `<script src="/log.js"></script>` tag before `</body>`.
Don't edit it by hand; regenerate it with the box script `node /workspace/da-performance-checks/build-site.js`, then push.
Render auto-deploys on every commit to `dvla-api`.
