// Ask Toby
// - POST /api/vehicle : DVLA Vehicle Enquiry proxy (key only from DVLA_API_KEY env var, never sent to the browser).
//                      Successful lookups are cached at dvla:v1:<REG> for 6 hours.
// - POST /api/mot     : optional DVSA MOT history (available:false when DVSA env vars are unset)
// - POST /api/log     : anonymous search/diagnosis log (no reg plates stored; optional result count)
// - GET  /api/log     : read log entries (requires LOG_READ_TOKEN bearer token)
// - POST /api/log-fault : append a fault entry (Redis list da:fault-log, last 10,000; JSON file fallback)
// - GET  /api/fault-log : last 100 faults (?limit=N, max 10,000); requires LOG_READ_TOKEN
// - GET  /api/site-hash : sha256 and byte length of the site shell and the assets
//                        extracted from it (see siteHashFiles). Does not include public/data/.
// - GET  /            : the Ask Toby site (public/index.html)
// Redis key names (da:search-log, da:fault-log) are kept so existing log data is not orphaned.

const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const compression = require("compression");
const seo = require("./seo");
const credits = require("./credits");
const owner = require("./owner");
const partsShop = require("./public/parts-shop");
const { createVehicleCache } = require("./vehicle-cache");
const mot = require("./mot");

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", true);

const PORT = process.env.PORT || 3000;
const DVLA_API_KEY = process.env.DVLA_API_KEY;
const DVLA_URL =
  process.env.DVLA_API_URL ||
  "https://driver-vehicle-licensing.api.gov.uk/vehicle-enquiry/v1/vehicles";
const LOG_READ_TOKEN = process.env.LOG_READ_TOKEN || "";
const REDIS_URL = process.env.REDIS_URL || "";
const LOG_STREAM = "da:search-log";
const LOG_MAX_ENTRIES = 50000;
const NOT_FOUND_STREAM = "da:not-found-log";
const NOT_FOUND_MAX = 2000;
const SITE_HASH_FILES = [
  "public/index.html",
  "public/app.js",
  "public/parts-shop.js",
  "public/styles.css",
  "public/log.js",
  "public/privacy.html",
  "public/catalog.json",
  "public/legacy-faults.json",
  "public/safety.json",
  "public/trims.json",
  "public/robots.txt",
];

if (!DVLA_API_KEY) {
  console.error("DVLA_API_KEY is not set. Add it in your host's environment settings.");
  process.exit(1);
}

function siteHashFiles() {
  const obdDir = path.join(__dirname, "public", "obd");
  const shards = fs
    .readdirSync(obdDir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => "public/obd/" + name);
  return SITE_HASH_FILES.concat(shards);
}

let siteHashCache = null;
function siteHash() {
  if (siteHashCache) return siteHashCache;
  try {
    const files = siteHashFiles();
    const hash = crypto.createHash("sha256");
    let bytes = 0;
    for (const rel of files) {
      const buf = fs.readFileSync(path.join(__dirname, rel));
      hash.update(rel + "\n");
      hash.update(buf);
      hash.update("\n");
      bytes += buf.length;
    }
    siteHashCache = { sha256: hash.digest("hex"), bytes, files };
    return siteHashCache;
  } catch (err) {
    console.error("site-hash failed", err.message);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Security headers
// Scripts and styles are same-origin files. Event handlers live in app.js, so
// script-src does not need 'unsafe-inline' or 'unsafe-eval'. The JSON-LD block
// is data for crawlers; it does not need to execute. Gauge colours are set from
// script via CSS variables, not style attributes.
// ---------------------------------------------------------------------------
app.use(
  helmet({
    xPoweredBy: false,
    frameguard: { action: "deny" },
    noSniff: true,
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
    hsts: { maxAge: 15552000, includeSubDomains: true, preload: false },
    crossOriginEmbedderPolicy: false,
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        workerSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", "data:", "https:"],
        fontSrc: ["'self'", "data:"],
        connectSrc: ["'self'", "https://da-performance-dvla-api.onrender.com"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: [],
      },
    },
  })
);

app.use((_req, res, next) => {
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=(), browsing-topics=()"
  );
  next();
});

// Optional: restrict which other sites may call this API, e.g.
// ALLOWED_ORIGINS=https://da-performance-dvla-api.onrender.com
// Requests with no Origin (native apps, curl) are always allowed through.
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
// Capacitor iOS/Android WebViews send these origins. Native HTTP clients send none.
const NATIVE_ORIGINS = [
  "capacitor://localhost",
  "ionic://localhost",
  "https://localhost",
  "http://localhost",
];

app.use(compression({ threshold: 1024 }));

// API responses are private to the caller. HTML stays no-cache further down.
app.use("/api", (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

const vehicleCache = createVehicleCache({
  getRedis() {
    return redis && redisReady ? redis : null;
  },
});

const motService = mot.createMotService({
  getRedis() {
    return redis && redisReady ? redis : null;
  },
});

app.use(
  cors((req, callback) => {
    const origin = req.header("Origin");
    if (!origin) return callback(null, { origin: false, credentials: false });
    if (allowedOrigins.includes(origin) || NATIVE_ORIGINS.includes(origin)) {
      return callback(null, { origin: true, credentials: false });
    }
    return callback(null, { origin: false, credentials: false });
  })
);

// ---------------------------------------------------------------------------
// Hashed, minified front-end assets. HTML stays short-cached and points at
// these names. Built once at startup; a minify failure falls back to the source.
// ---------------------------------------------------------------------------
let assets = null;

function assetUrl(kind, fallback) {
  return assets && assets[kind] ? assets[kind].url : fallback;
}

function applyAssetUrls(html) {
  return String(html)
    .replaceAll('href="/styles.css"', `href="${assetUrl("css", "/styles.css")}"`)
    .replaceAll('src="/parts-shop.js"', `src="${assetUrl("parts", "/parts-shop.js")}"`)
    .replaceAll('src="/app.js"', `src="${assetUrl("app", "/app.js")}"`)
    .replaceAll('src="/log.js"', `src="${assetUrl("log", "/log.js")}"`)
    .replaceAll('src="/pocket-web.js"', `src="${assetUrl("pocket", "/pocket-web.js")}"`)
    .replaceAll('src="/owner.js"', `src="${assetUrl("owner", "/owner.js")}"`)
    .replaceAll('src="/web-limit.js"', `src="${assetUrl("weblimit", "/web-limit.js")}"`);
}

function preloadLinkHeader() {
  const parts = [];
  if (assets && assets.css) parts.push(`<${assets.css.url}>; rel=preload; as=style`);
  if (assets && assets.app) parts.push(`<${assets.app.url}>; rel=preload; as=script`);
  parts.push("</fonts/barlow-condensed-700.woff2>; rel=preload; as=font; type=font/woff2; crossorigin");
  return parts.join(", ");
}

function sendPage(res, html, cacheControl = "public, max-age=0, s-maxage=300, stale-while-revalidate=600") {
  res.set("Cache-Control", cacheControl);
  const link = preloadLinkHeader();
  if (link) res.set("Link", link);
  res.type("html").send(applyAssetUrls(html));
}

function rewriteAppAssetUrls(code) {
  if (!assets) return code;
  let out = String(code);
  const pairs = [
    ["catalog", "catalog"],
    ["faults", "faults"],
    ["safety", "safety"],
    ["trims", "trims"],
  ];
  for (const [assetKey] of pairs) {
    if (!assets[assetKey]) continue;
    out = out.replace(new RegExp(assetKey + ":\\s*['\"][^'\"]+['\"]"), assetKey + ': "' + assets[assetKey].url + '"');
  }
  const obdMap = {};
  for (const [key, item] of Object.entries(assets)) {
    if (key.startsWith("obd:") && item && item.url) obdMap[key.slice(4)] = item.url;
  }
  if (Object.keys(obdMap).length) {
    out = out.replace(/OBD_ASSET\s*=\s*\{\}/, "OBD_ASSET=" + JSON.stringify(obdMap));
  }
  return out;
}

async function minifyAsset(name, source) {
  if (name.endsWith(".css")) {
    const CleanCSS = require("clean-css");
    const result = new CleanCSS({ level: 1, rebase: false }).minify(source);
    if (result.errors && result.errors.length) throw new Error(result.errors[0]);
    return result.styles || source;
  }
  const terser = require("terser");
  const result = await terser.minify(source, {
    compress: { inline: false, reduce_funcs: false, keep_fnames: true, passes: 2 },
    mangle: false,
    format: { comments: false },
  });
  if (!result || !result.code) throw new Error("empty minify output");
  return result.code;
}

async function prepareAssets() {
  const specs = [
    ["parts", "parts-shop", "public/parts-shop.js", "text/javascript; charset=utf-8"],
    ["app", "app", "public/app.js", "text/javascript; charset=utf-8"],
    ["log", "log", "public/log.js", "text/javascript; charset=utf-8"],
    ["css", "styles", "public/styles.css", "text/css; charset=utf-8"],
    ["pocket", "pocket-web", "public/pocket-web.js", "text/javascript; charset=utf-8"],
    ["owner", "owner", "public/owner.js", "text/javascript; charset=utf-8"],
    ["weblimit", "web-limit", "public/web-limit.js", "text/javascript; charset=utf-8"],
  ];
  const built = {};
  for (const [key, name, rel, type] of specs) {
    const source = fs.readFileSync(path.join(__dirname, rel), "utf8");
    let code = source;
    try {
      code = await minifyAsset(rel, source);
    } catch (err) {
      console.error("Asset minify failed, serving source", rel, err.message);
      code = source;
    }
    built[key] = { name, code, type, rel };
  }

  // JSON is not a default Cloudflare cache extension. Serve the same bytes at
  // hashed .js URLs, which Cloudflare already caches, without a settings change.
  const jsonSpecs = [
    ["catalog", "catalog", "public/catalog.json"],
    ["faults", "legacy-faults", "public/legacy-faults.json"],
    ["safety", "safety", "public/safety.json"],
    ["trims", "trims", "public/trims.json"],
  ];
  for (const [key, name, rel] of jsonSpecs) {
    const buf = fs.readFileSync(path.join(__dirname, rel));
    built[key] = { name, code: buf, type: "application/json; charset=utf-8", rel };
  }
  const obdDir = path.join(__dirname, "public", "obd");
  for (const file of fs.readdirSync(obdDir).filter((n) => n.endsWith(".json")).sort()) {
    const prefix = file.replace(/\.json$/i, "");
    const rel = "public/obd/" + file;
    built["obd:" + prefix] = {
      name: "obd-" + prefix.toLowerCase(),
      code: fs.readFileSync(path.join(__dirname, rel)),
      type: "application/json; charset=utf-8",
      rel,
    };
  }

  function stamp(item) {
    const hash = crypto.createHash("sha256").update(item.code).digest("hex").slice(0, 10);
    const ext = String(item.rel || "").endsWith(".css") ? "css" : "js";
    item.url = `/assets/${item.name}.${hash}.${ext}`;
  }

  assets = built;
  for (const item of Object.values(built)) stamp(item);
  if (built.app) {
    built.app.code = rewriteAppAssetUrls(built.app.code);
    stamp(built.app);
  }
  for (const item of Object.values(built)) {
    delete item.rel;
    delete item.name;
  }
}

function cssHref() {
  return assetUrl("css", "/styles.css");
}

seo.init(path.join(__dirname, "public", "data", "index.json"));

const HOME_HTML = fs.readFileSync(path.join(__dirname, "public", "index.html"), "utf8");
const SW_JS = fs.readFileSync(path.join(__dirname, "public", "sw.js"), "utf8");
const PRIVACY_HTML = fs.readFileSync(path.join(__dirname, "public", "privacy.html"), "utf8");
const UPSTREAM_TIMEOUT_MS = (() => {
  const n = Number(process.env.UPSTREAM_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : 9000;
})();

function isTimeoutError(err) {
  return !!(err && (err.name === "TimeoutError" || err.name === "AbortError" || err.code === "ABORT_ERR"));
}

function upstreamSignal() {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
  }
  return undefined;
}

app.get("/", (_req, res) => {
  sendPage(res, HOME_HTML);
});

app.get("/sitemap.xml", (_req, res) => {
  res.set("Cache-Control", "public, max-age=300, s-maxage=3600");
  res.type("application/xml").send(seo.sitemapXml());
});

app.get("/sw.js", (_req, res) => {
  res.set("Cache-Control", "no-cache");
  res.type("application/javascript").send(SW_JS);
});

app.get("/assets/:name", (req, res) => {
  const name = String(req.params.name || "");
  const hit = assets && Object.values(assets).find((item) => item.url.endsWith("/" + name));
  if (!hit || !/^[a-z0-9-]+\.[a-f0-9]{10}\.(js|css)$/.test(name)) {
    return sendHtmlNotFound(req, res);
  }
  res.set("Cache-Control", "public, max-age=31536000, immutable");
  res.type(hit.type).send(hit.code);
});

app.get("/faults/:make/:model", (req, res) => {
  const page = seo.renderModel(req.params.make, req.params.model, cssHref());
  if (!page) return sendHtmlNotFound(req, res);
  if (`${req.params.make}/${req.params.model}` !== page.canonicalSlug) {
    return res.redirect(301, "/faults/" + page.canonicalSlug);
  }
  sendPage(res, page.html);
});

app.get("/faults/:make", (req, res) => {
  const page = seo.renderMake(req.params.make, cssHref());
  if (!page) return sendHtmlNotFound(req, res);
  if (req.params.make !== page.canonicalSlug) return res.redirect(301, "/faults/" + page.canonicalSlug);
  sendPage(res, page.html);
});

// ---------------------------------------------------------------------------
// Fault data: public/data/ served at /data/ (JSON, compressed, short cache + ETag)
// File names are not versioned, so clients revalidate after 5 minutes.
// ---------------------------------------------------------------------------
const DATA_MAX_AGE = parseInt(process.env.DATA_MAX_AGE || "300", 10);
const EDGE_CACHE = "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400";
function dataCacheControl() {
  const age = Number.isFinite(DATA_MAX_AGE) && DATA_MAX_AGE >= 0 ? DATA_MAX_AGE : 300;
  return `public, max-age=${age}, s-maxage=3600, stale-while-revalidate=86400`;
}
app.use(
  "/data",
  express.static(path.join(__dirname, "public", "data"), {
    etag: true,
    lastModified: true,
    index: false,
    dotfiles: "ignore",
    fallthrough: true,
    setHeaders(res, filePath) {
      if (filePath.endsWith(".json")) {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
      }
      res.setHeader("Cache-Control", dataCacheControl());
    },
  }),
  (req, res) => {
    noteNotFound(req);
    res.set("Cache-Control", "no-store");
    res.status(404).json({ error: "Not found" });
  }
);

// ---------------------------------------------------------------------------
// Site
// ---------------------------------------------------------------------------
app.use(
  express.static(path.join(__dirname, "public"), {
    etag: true,
    lastModified: true,
    setHeaders(res, filePath) {
      const rel = filePath.split(path.sep).join("/");
      if (rel.endsWith("/app.js") || rel.endsWith("/parts-shop.js") || rel.endsWith("/styles.css")) {
        // Browsers revalidate within 5 minutes. Cloudflare may keep a stale copy for a day.
        res.setHeader("Cache-Control", EDGE_CACHE);
      } else if (
        rel.endsWith(".html") ||
        rel.endsWith("/log.js") ||
        rel.endsWith("/pocket-web.js") ||
        rel.endsWith("/owner.js") ||
        rel.endsWith("/robots.txt") ||
        rel.endsWith("/sw.js")
      ) {
        res.setHeader("Cache-Control", "no-cache");
      } else if (/\/obd\/[^/]+\.json$/.test(rel) || /\/(catalog|legacy-faults|safety|trims)\.json$/.test(rel)) {
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      } else if (rel.endsWith("/web-limit.js")) {
        res.setHeader("Cache-Control", "no-cache");
      } else if (/\.(css|woff2|svg|png|webmanifest)$/.test(rel)) {
        res.setHeader("Cache-Control", "public, max-age=604800");
      }
    },
  })
);

app.get("/health", (_req, res) => res.json({ ok: true }));

app.get("/api/site-hash", (_req, res) => {
  const meta = siteHash();
  if (!meta) return res.status(404).json({ error: "Not found" });
  res.set("Cache-Control", "no-store");
  return res.json(meta);
});

// Public affiliate tags and retailer search templates. No secrets.
app.get("/api/config-public", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(partsShop.publicConfig(process.env));
});

// ---------------------------------------------------------------------------
// Client IP and rate limiting (Redis fixed window; in-memory fallback)
// Behind Cloudflare + Render, prefer CF-Connecting-IP / True-Client-IP (not spoofable
// if traffic comes through CF), then the left-most public X-Forwarded-For hop,
// then req.ip. IPv6 rate-limit keys use the /64 prefix (privacy addresses share a
// network). Never log raw IPs.
// ---------------------------------------------------------------------------
function parseIpToken(raw) {
  if (raw == null) return null;
  let s = String(raw).trim();
  if (!s) return null;
  if (s.startsWith("[")) {
    const end = s.indexOf("]");
    if (end > 0) s = s.slice(1, end);
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(s)) {
    s = s.slice(0, s.lastIndexOf(":"));
  }
  s = s.replace(/^::ffff:/i, "");
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(s)) {
    const parts = s.split(".").map((n) => Number(n));
    if (parts.every((n) => n >= 0 && n <= 255)) return s;
    return null;
  }
  if (s.includes(":")) {
    if (expandIpv6(s)) return s.toLowerCase();
  }
  return null;
}

function expandIpv6(ip) {
  if (!ip || ip.includes(".")) return null;
  const lower = ip.toLowerCase();
  if ((lower.match(/::/g) || []).length > 1) return null;
  let head, tail;
  if (lower.includes("::")) {
    const parts = lower.split("::");
    head = parts[0] ? parts[0].split(":") : [];
    tail = parts[1] ? parts[1].split(":") : [];
  } else {
    head = lower.split(":");
    tail = [];
  }
  const all = head.concat(tail).filter((h) => h !== "");
  if (all.some((h) => !/^[0-9a-f]{1,4}$/.test(h))) return null;
  const missing = 8 - (head.filter(Boolean).length + tail.filter(Boolean).length);
  if (lower.includes("::")) {
    if (missing < 1 && !(head.filter(Boolean).length + tail.filter(Boolean).length === 8 && missing === 0)) {
      if (missing < 0) return null;
    }
    if (missing < 1) return null;
    const mid = Array(missing).fill("0000");
    const hextets = head.filter(Boolean).concat(mid).concat(tail.filter(Boolean));
    if (hextets.length !== 8) return null;
    return hextets.map((h) => h.padStart(4, "0"));
  }
  if (head.length !== 8) return null;
  return head.map((h) => h.padStart(4, "0"));
}

function isPublicIp(ip) {
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) {
    const [a, b] = ip.split(".").map(Number);
    if (a === 10 || a === 127 || a === 0) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a >= 224) return false;
    return true;
  }
  const hex = expandIpv6(ip);
  if (!hex) return false;
  const n = hex.join("");
  if (n === "00000000000000000000000000000000") return false; // ::
  if (n === "00000000000000000000000000000001") return false; // ::1
  if (hex[0].startsWith("fe8") || hex[0].startsWith("fe9") || hex[0].startsWith("fea") || hex[0].startsWith("feb")) return false;
  if (hex[0].startsWith("fc") || hex[0].startsWith("fd")) return false;
  if (hex[0].startsWith("ff")) return false;
  return true;
}

function clientIp(req) {
  const found = [];
  const add = (raw) => {
    const ip = parseIpToken(raw);
    if (ip && !found.includes(ip)) found.push(ip);
  };
  add(req.get && req.get("cf-connecting-ip"));
  add(req.get && req.get("true-client-ip"));
  add(req.get && req.get("x-real-ip"));
  for (const part of String((req.get && req.get("x-forwarded-for")) || "").split(",")) add(part);
  if (Array.isArray(req.ips)) for (const part of req.ips) add(part);
  add(req.ip);
  add(req.socket && req.socket.remoteAddress);
  const pub = found.find(isPublicIp);
  return pub || found[0] || "unknown";
}

// Stable rate-limit subject: IPv4 as-is, IPv6 collapsed to /64, then HMAC-SHA256
// so Redis never stores a raw IP. Key material: RATE_LIMIT_SALT, else a key derived
// from LOG_READ_TOKEN, else a random per-process salt (windows reset on restart).
function loadRateLimitHmacKey() {
  const salt = (process.env.RATE_LIMIT_SALT || "").trim();
  if (salt) return crypto.createHmac("sha256", "da-performance-rate-limit-v1").update(salt).digest();
  if (LOG_READ_TOKEN) {
    return crypto.createHmac("sha256", "da-performance-rate-limit-v1").update(LOG_READ_TOKEN).digest();
  }
  console.warn(
    "RATE_LIMIT_SALT and LOG_READ_TOKEN unset: rate-limit keys use a per-process salt (windows reset on restart)."
  );
  return crypto.randomBytes(32);
}
const RATE_LIMIT_HMAC_KEY = loadRateLimitHmacKey();

function rateLimitMaterial(ip) {
  const hex = expandIpv6(ip);
  if (hex) return `v6:${hex.slice(0, 4).join(":")}`;
  return `v4:${ip}`;
}

function rateLimitSubject(ip) {
  return crypto.createHmac("sha256", RATE_LIMIT_HMAC_KEY).update(rateLimitMaterial(ip)).digest("hex");
}

const memHits = new Map();
function memRateLimited(ip, bucket, limit, windowMs) {
  const now = Date.now();
  const key = `${bucket}:${ip}`;
  const rec = memHits.get(key) || { start: now, n: 0 };
  if (now - rec.start > windowMs) {
    rec.start = now;
    rec.n = 0;
  }
  rec.n++;
  memHits.set(key, rec);
  if (memHits.size > 20000) {
    for (const [k, v] of memHits) {
      if (now - v.start > windowMs) memHits.delete(k);
    }
    if (memHits.size > 20000) memHits.clear();
  }
  return rec.n > limit;
}

async function rateLimited(ip, bucket, limit, ttlSec) {
  const subject = rateLimitSubject(ip);
  if (redis && redisReady) {
    try {
      const key = `da:rl:${bucket}:${subject}`;
      const raw = await redis.incr(key);
      const n = typeof raw === "number" ? raw : parseInt(String(raw), 10);
      if (!Number.isFinite(n)) throw new Error("unexpected incr result");
      if (n === 1) await redis.expire(key, ttlSec);
      return n > limit;
    } catch (e) {
      console.error("Rate limit Redis fallback", e.message);
    }
  }
  return memRateLimited(subject, bucket, limit, ttlSec * 1000);
}

async function limitVehicle(ip) {
  if (await rateLimited(ip, "vehicle-min", 10, 60)) return "minute";
  if (await rateLimited(ip, "vehicle-day", 100, 86400)) return "day";
  return "";
}

// ---------------------------------------------------------------------------
// DVLA vehicle lookup
// ---------------------------------------------------------------------------
// UK formats (after stripping spaces, 2–7 alphanumeric chars):
//   current  AB12CDE
//   prefix   A1BCD / A12BCD / A123BCD
//   suffix   ABC1D / ABC12D / ABC123D
//   dateless / NI  ABC1, 1ABC, ABC1234, 1234ABC
//   diplomatic  123D456 / 123X456
//   military  AB12CD
const UK_PLATE_PATTERNS = [
  /^[A-Z]{2}[0-9]{2}[A-Z]{3}$/,
  /^[A-Z][0-9]{1,3}[A-Z]{3}$/,
  /^[A-Z]{3}[0-9]{1,3}[A-Z]$/,
  /^[A-Z]{1,3}[0-9]{1,4}$/,
  /^[0-9]{1,4}[A-Z]{1,3}$/,
  /^[0-9]{3}[DX][0-9]{3}$/,
  /^[A-Z]{2}[0-9]{2}[A-Z]{2}$/,
];

function isValidUkPlate(registration) {
  if (!/^[A-Z0-9]{2,7}$/.test(registration)) return false;
  return UK_PLATE_PATTERNS.some((re) => re.test(registration));
}

app.post("/api/vehicle", express.json({ limit: "10kb" }), async (req, res) => {
  const ip = clientIp(req);
  const limited = await limitVehicle(ip);
  if (limited) {
    res.set("Retry-After", limited === "day" ? "86400" : "60");
    return res.status(429).json({ error: "Too many requests", limit: limited });
  }

  const raw = (req.body && req.body.registration) || "";
  const registration = String(raw).replace(/\s+/g, "").toUpperCase();

  if (!isValidUkPlate(registration)) {
    return res.status(400).json({ error: "Please provide a valid UK registration." });
  }

  try {
    const cached = await vehicleCache.get(registration);
    if (cached) return res.json(cached);

    const dvlaRes = await fetch(DVLA_URL, {
      method: "POST",
      headers: {
        "x-api-key": DVLA_API_KEY,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ registrationNumber: registration }),
      signal: upstreamSignal(),
    });

    if (dvlaRes.status === 404) {
      return res.status(404).json({ error: "Vehicle not found." });
    }
    if (dvlaRes.status === 400) {
      return res.status(400).json({ error: "Please provide a valid UK registration." });
    }
    if (!dvlaRes.ok) {
      try {
        await dvlaRes.text();
      } catch (_) {}
      console.error("DVLA error", dvlaRes.status);
      return res.status(502).json({ error: "Vehicle lookup failed. Please try again." });
    }

    const v = await dvlaRes.json();
    const body = {
      registration: v.registrationNumber || registration,
      make: v.make || null,
      // DVLA VES does not return a model; kept for frontend compatibility.
      model: v.model || null,
      year: v.yearOfManufacture || null,
      yearOfManufacture: v.yearOfManufacture || null,
      fuel: v.fuelType || null,
      fuelType: v.fuelType || null,
      engineSize: v.engineCapacity ? `${v.engineCapacity}cc` : null,
      engineCapacity: v.engineCapacity == null || v.engineCapacity === "" ? null : v.engineCapacity,
      colour: v.colour || null,
      motStatus: v.motStatus || null,
      motExpiryDate: v.motExpiryDate || null,
      taxStatus: v.taxStatus || null,
      taxDueDate: v.taxDueDate || null,
      co2Emissions: v.co2Emissions == null || v.co2Emissions === "" ? null : v.co2Emissions,
      euroStatus: v.euroStatus || null,
      monthOfFirstRegistration: v.monthOfFirstRegistration || null,
      typeApproval: v.typeApproval || null,
      revenueWeight: v.revenueWeight == null || v.revenueWeight === "" ? null : v.revenueWeight,
    };
    await vehicleCache.set(registration, body);
    return res.json(body);
  } catch (err) {
    console.error("Lookup error", err.message);
    if (isTimeoutError(err)) {
      return res.status(504).json({ error: "Vehicle lookup timed out. Please try again." });
    }
    return res.status(500).json({ error: "Server error during vehicle lookup." });
  }
});

// DVSA MOT history. Never blocks /api/vehicle. Unconfigured hosts answer 200 { available: false }.
app.post("/api/mot", express.json({ limit: "10kb" }), async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!motService.configured) return res.json({ available: false });

  if (await rateLimited(clientIp(req), "mot-min", 20, 60)) {
    res.set("Retry-After", "60");
    return res.status(429).json({ error: "Too many requests", limit: "minute" });
  }

  const registration = String((req.body && req.body.registration) || "").replace(/\s+/g, "").toUpperCase();
  if (!isValidUkPlate(registration)) {
    return res.status(400).json({ error: "Please provide a valid UK registration." });
  }

  try {
    const result = await motService.lookup(registration);
    return res.json({
      available: result.available !== false,
      motHistory: result.motHistory || null,
    });
  } catch (err) {
    console.error("MOT history failed", err.message);
    if (isTimeoutError(err)) {
      return res.json({ available: true, motHistory: null, timedOut: true });
    }
    return res.json({ available: true, motHistory: null });
  }
});

// ---------------------------------------------------------------------------
// Search log storage: Render Key Value (Redis stream) or in-memory fallback
// ---------------------------------------------------------------------------
let redis = null;
let redisReady = false;
const memLog = []; // fallback only: lost on restart/spin-down
const memNotFound = [];
let memSeq = 0;

if (REDIS_URL) {
  const { createClient } = require("redis");
  redis = createClient({
    url: REDIS_URL,
    socket: { reconnectStrategy: (n) => Math.min(n * 500, 5000) },
  });
  redis.on("ready", () => {
    redisReady = true;
    console.log("Search log: connected to Key Value");
  });
  redis.on("end", () => (redisReady = false));
  redis.on("error", (e) => {
    redisReady = false;
    console.error("Search log: Key Value error", e.message);
  });
  redis.connect().catch((e) => console.error("Search log: Key Value connect failed", e.message));
} else {
  console.warn("REDIS_URL not set: search log uses in-memory storage (entries lost on restart).");
}

async function appendLog(entry) {
  const fields = { data: JSON.stringify(entry) };
  if (redis) {
    if (!redisReady) throw new Error("log store unavailable");
    return redis.xAdd(LOG_STREAM, "*", fields, {
      TRIM: { strategy: "MAXLEN", strategyModifier: "~", threshold: LOG_MAX_ENTRIES },
    });
  }
  const id = `${Date.now()}-${memSeq++}`;
  memLog.push({ id, ...entry });
  if (memLog.length > LOG_MAX_ENTRIES) memLog.splice(0, memLog.length - LOG_MAX_ENTRIES);
  return id;
}

function idGreater(a, b) {
  const [am, as] = a.split("-").map(Number);
  const [bm, bs] = b.split("-").map(Number);
  return am > bm || (am === bm && as > bs);
}

async function readLog(sinceId, limit) {
  if (redis) {
    if (!redisReady) throw new Error("log store unavailable");
    const start = sinceId ? `(${sinceId}` : "-";
    const rows = await redis.xRange(LOG_STREAM, start, "+", { COUNT: limit });
    return rows.map((r) => {
      let e = {};
      try {
        e = JSON.parse(r.message.data);
      } catch (_) {}
      return { id: r.id, ...e };
    });
  }
  return memLog.filter((e) => !sinceId || idGreater(e.id, sinceId)).slice(0, limit);
}

function notFoundEntry(req) {
  return {
    timestamp: new Date().toISOString(),
    path: scrub(req.path, 200) || "/",
    userAgent: scrub(req.get("user-agent"), 180) || null,
  };
}

function noteNotFound(req) {
  const entry = notFoundEntry(req);
  console.warn("404", entry.path);
  appendNotFound(entry).catch((e) => console.error("404 log failed", e.message));
}

function sendHtmlNotFound(req, res) {
  noteNotFound(req);
  res.status(404);
  sendPage(res, seo.renderNotFound(cssHref()), "no-cache");
}

async function appendNotFound(entry) {
  if (redis) {
    if (!redisReady) throw new Error("log store unavailable");
    return redis.xAdd(NOT_FOUND_STREAM, "*", { data: JSON.stringify(entry) }, {
      TRIM: { strategy: "MAXLEN", strategyModifier: "~", threshold: NOT_FOUND_MAX },
    });
  }
  const id = `${Date.now()}-${memSeq++}`;
  memNotFound.push({ id, ...entry });
  if (memNotFound.length > NOT_FOUND_MAX) memNotFound.splice(0, memNotFound.length - NOT_FOUND_MAX);
  return id;
}

async function readNotFound(limit) {
  if (redis) {
    if (!redisReady) throw new Error("log store unavailable");
    const read = typeof redis.xRevRange === "function"
      ? await redis.xRevRange(NOT_FOUND_STREAM, "+", "-", { COUNT: limit })
      : null;
    const rows = read
      ? read.reverse()
      : (await redis.xRange(NOT_FOUND_STREAM, "-", "+", { COUNT: NOT_FOUND_MAX })).slice(-limit);
    return rows.map((r) => {
      let e = {};
      try { e = JSON.parse(r.message.data); } catch (_) {}
      return { id: r.id, ...e };
    });
  }
  return memNotFound.slice(-limit);
}

// ---------------------------------------------------------------------------
// Privacy: strip anything that looks like a UK registration, VIN, NI number, postcode or contact detail
// (see scrub.js)
// ---------------------------------------------------------------------------
const { scrub } = require("./scrub");

const TYPES = new Set(["diagnosis", "obd", "plate"]);

// Accept JSON or text/plain (text/plain avoids a CORS preflight for cross-site pages)
app.post(
  "/api/log",
  express.text({ type: ["text/plain", "application/json"], limit: "4kb" }),
  async (req, res) => {
    if (await rateLimited(clientIp(req), "log-min", 30, 60)) {
      return res.status(429).json({ error: "Too many requests" });
    }
    let body;
    try {
      body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    } catch (_) {
      return res.status(400).json({ error: "Invalid JSON" });
    }
    if (!body || typeof body !== "object") return res.status(400).json({ error: "Invalid body" });

    const type = TYPES.has(body.type) ? body.type : "diagnosis";
    // A well-formed OBD code (e.g. P17BF) is kept as typed: it is not a plate or postcode
    const rawQuery = typeof body.query === "string" ? body.query.trim() : "";
    let query = type === "obd" && /^[PBCU][0-9A-F]{4}$/i.test(rawQuery) ? rawQuery.toUpperCase() : scrub(body.query, 500);
    if (type === "plate") query = null; // never log a plate search's text
    if (type === "obd" && query && !/^[PBCU][0-9A-F]{4}$/i.test(query)) query = scrub(query, 10);

    if (!body.query && !body.make && !body.matchedFault) {
      return res.status(400).json({ error: "Nothing to log" });
    }
    const entry = {
      timestamp: new Date().toISOString(),
      type,
      make: scrub(body.make, 60),
      model: scrub(body.model, 60),
      query,
      matchedFault: scrub(body.matchedFault, 160),
    };
    // Number of results shown (whole number 0-50 only; anything else is dropped)
    if (Number.isInteger(body.count) && body.count >= 0 && body.count <= 50) entry.count = body.count;
    try {
      const id = await appendLog(entry);
      return res.status(201).json({ ok: true, id });
    } catch (e) {
      console.error("Search log append failed", e.message);
      return res.status(503).json({ error: "Log store unavailable" });
    }
  }
);

function tokenOk(req) {
  if (!LOG_READ_TOKEN) return false;
  const h = req.get("authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  if (!m) return false;
  const a = crypto.createHash("sha256").update(m[1].trim()).digest();
  const b = crypto.createHash("sha256").update(LOG_READ_TOKEN).digest();
  return crypto.timingSafeEqual(a, b);
}

function requireLogToken(req, res) {
  if (!LOG_READ_TOKEN) {
    res.status(503).json({ error: "Log reading is not configured" });
    return false;
  }
  if (!tokenOk(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return false;
  }
  return true;
}

// GET /api/log?since=<last id>&limit=1000   (Authorization: Bearer <LOG_READ_TOKEN>)
app.get("/api/log", async (req, res) => {
  if (!requireLogToken(req, res)) return;
  const since = String(req.query.since || "");
  if (since && !/^\d+-\d+$/.test(since)) return res.status(400).json({ error: "Invalid since" });
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 1000, 1), 5000);
  try {
    const entries = await readLog(since, limit);
    res.set("Cache-Control", "no-store");
    return res.json({
      store: redis ? "keyvalue" : "memory",
      count: entries.length,
      last: entries.length ? entries[entries.length - 1].id : since || null,
      entries,
    });
  } catch (e) {
    console.error("Search log read failed", e.message);
    return res.status(503).json({ error: "Log store unavailable" });
  }
});

// GET /api/not-found?limit=100   (Authorization: Bearer <LOG_READ_TOKEN>)
app.get("/api/not-found", async (req, res) => {
  if (!requireLogToken(req, res)) return;
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 1000);
  try {
    const entries = await readNotFound(limit);
    res.set("Cache-Control", "no-store");
    return res.json({
      store: redis ? "keyvalue" : "memory",
      count: entries.length,
      entries,
    });
  } catch (e) {
    console.error("404 log read failed", e.message);
    return res.status(503).json({ error: "Log store unavailable" });
  }
});

// ---------------------------------------------------------------------------
// Fault log: Redis list (last 10,000 entries) when REDIS_URL is set, so entries
// survive Render redeploys; 503 if Redis is down. Without REDIS_URL, falls back
// to a JSON file next to server.js (ephemeral on Render: lost on redeploy).
// ---------------------------------------------------------------------------
const FAULT_LOG_KEY = "da:fault-log";
const FAULT_LOG_MAX = 10000;
const FAULT_LOG_DEFAULT_LIMIT = 100;
const FAULT_FIELD_MAX = 500;
const FAULT_LOG_FILE = path.join(__dirname, "fault-log.json");
const NEW_FAULT_FIELDS = ["make", "model", "year", "fuel", "engine", "timestamp"];

function capField(value, max) {
  return String(value).trim().slice(0, max);
}

function parseFaultRow(row) {
  try {
    const e = typeof row === "string" ? JSON.parse(row) : row;
    return e && typeof e === "object" && !Array.isArray(e) ? e : null;
  } catch (_) {
    return null;
  }
}

// File fallback: read/modify/write serialized through a promise chain, written atomically.
let fileQueue = Promise.resolve();
function withFileLock(fn) {
  const run = fileQueue.then(fn, fn);
  fileQueue = run.catch(() => {});
  return run;
}
async function readFaultFile() {
  try {
    const arr = JSON.parse(await fs.promises.readFile(FAULT_LOG_FILE, "utf8"));
    return Array.isArray(arr) ? arr.map(parseFaultRow).filter(Boolean) : [];
  } catch (e) {
    if (e.code === "ENOENT") return [];
    console.error("Fault log file unreadable, starting fresh:", e.message);
    return [];
  }
}
async function writeFaultFile(entries) {
  const tmp = `${FAULT_LOG_FILE}.${process.pid}.tmp`;
  await fs.promises.writeFile(tmp, JSON.stringify(entries));
  await fs.promises.rename(tmp, FAULT_LOG_FILE);
}

async function appendFault(entry) {
  if (redis) {
    if (!redisReady) throw new Error("fault log store unavailable");
    const results = await redis
      .multi()
      .rPush(FAULT_LOG_KEY, JSON.stringify(entry))
      .lTrim(FAULT_LOG_KEY, -FAULT_LOG_MAX, -1)
      .lLen(FAULT_LOG_KEY)
      .exec();
    return Number(results[2]);
  }
  return withFileLock(async () => {
    const entries = await readFaultFile();
    entries.push(entry);
    const kept = entries.slice(-FAULT_LOG_MAX);
    await writeFaultFile(kept);
    return kept.length;
  });
}

async function readFaultLog(limit) {
  if (redis) {
    if (!redisReady) throw new Error("fault log store unavailable");
    const rows = await redis.lRange(FAULT_LOG_KEY, -limit, -1);
    return rows.map(parseFaultRow).filter(Boolean);
  }
  return withFileLock(async () => (await readFaultFile()).slice(-limit));
}

function optionalFaultField(value) {
  if (value === undefined || value === null) return { ok: true, value: "" };
  if (typeof value !== "string" && typeof value !== "number") return { ok: false };
  return { ok: true, value: scrub(value, FAULT_FIELD_MAX) || "" };
}

function buildNewFaultEntry(body) {
  if (typeof body.description !== "string" || !body.description.trim()) {
    return { error: "description must be a non-empty string" };
  }
  const entry = { description: scrub(body.description, FAULT_FIELD_MAX) || "" };
  for (const key of ["make", "model", "year", "fuel", "engine"]) {
    const r = optionalFaultField(body[key]);
    if (!r.ok) return { error: `${key} must be a string or number` };
    entry[key] = r.value;
  }
  const ts = body.timestamp;
  if (ts === undefined || ts === null || ts === "") {
    entry.timestamp = new Date().toISOString();
  } else if (typeof ts !== "string" && typeof ts !== "number") {
    return { error: "timestamp must be a string or number" };
  } else {
    entry.timestamp = capField(ts, FAULT_FIELD_MAX) || new Date().toISOString();
  }
  return { entry };
}

function buildLegacyFaultEntry(body) {
  const { vehicle, problem } = body;
  let time = body.time;
  if (typeof vehicle !== "string" || typeof problem !== "string") {
    return { error: "description is required (or legacy vehicle and problem strings)" };
  }
  if (time === undefined || time === null || time === "") {
    time = new Date().toISOString();
  } else if (typeof time !== "string" && typeof time !== "number") {
    return { error: "time must be a string or number" };
  }
  const entry = {
    vehicle: scrub(vehicle, FAULT_FIELD_MAX) || "",
    problem: scrub(problem, FAULT_FIELD_MAX) || "",
    time: capField(time, FAULT_FIELD_MAX),
  };
  if (!entry.vehicle || !entry.problem) return { error: "vehicle and problem are required" };
  return { entry };
}

app.post("/api/log-fault", express.json({ limit: "10kb" }), async (req, res) => {
  if (await rateLimited(clientIp(req), "fault-min", 10, 60)) {
    return res.status(429).json({ error: "Too many requests" });
  }
  const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
  const hasLegacy = body.vehicle !== undefined || body.problem !== undefined;
  const useNew =
    body.description !== undefined ||
    (!hasLegacy && NEW_FAULT_FIELDS.some((k) => body[k] !== undefined));
  const built = useNew ? buildNewFaultEntry(body) : buildLegacyFaultEntry(body);
  if (built.error) return res.status(400).json({ error: built.error });

  try {
    const count = await appendFault(built.entry);
    return res.status(201).json({ ok: true, count, entry: built.entry });
  } catch (e) {
    console.error("Fault log append failed", e.message);
    return res.status(503).json({ error: "Fault log store unavailable" });
  }
});

app.get("/api/fault-log", async (req, res) => {
  if (!requireLogToken(req, res)) return;
  let limit = parseInt(req.query.limit, 10);
  if (!Number.isFinite(limit)) limit = FAULT_LOG_DEFAULT_LIMIT;
  limit = Math.min(Math.max(limit, 1), FAULT_LOG_MAX);
  try {
    const entries = await readFaultLog(limit);
    res.set("Cache-Control", "no-store");
    return res.json(entries);
  } catch (e) {
    console.error("Fault log read failed", e.message);
    return res.status(503).json({ error: "Fault log store unavailable" });
  }
});

app.get("/privacy", (_req, res) => {
  sendPage(res, PRIVACY_HTML);
});

const ownerAuth = owner.mountOwner(app, {
  express,
  clientIp,
  rateLimited,
  redisConfigured: !!REDIS_URL,
  getRedis() {
    return redis && redisReady ? redis : null;
  },
});

credits.mountCredits(app, {
  express,
  redisConfigured: !!REDIS_URL,
  isOwner: ownerAuth.isOwner,
  getRedis() {
    return redis && redisReady ? redis : null;
  },
});

// Unknown /api and /data paths stay JSON. Everything else gets the branded page.
app.use((req, res) => {
  if (req.path === "/api" || req.path.startsWith("/api/") || req.path === "/data" || req.path.startsWith("/data/")) {
    noteNotFound(req);
    res.set("Cache-Control", "no-store");
    return res.status(404).json({ error: "Not found" });
  }
  return sendHtmlNotFound(req, res);
});

// JSON errors for oversized / malformed bodies; never expose stack traces.
app.use((err, _req, res, next) => {
  if (!err) return next();
  const status = err.status || err.statusCode;
  if (err.type === "entity.too.large" || status === 413) {
    return res.status(413).json({ error: "Payload too large" });
  }
  if (err instanceof SyntaxError || err.type === "entity.parse.failed" || status === 400) {
    return res.status(400).json({ error: "Invalid JSON" });
  }
  console.error("Unhandled error", err.message);
  return res.status(status && status >= 400 && status < 600 ? status : 500).json({ error: "Server error" });
});

prepareAssets()
  .catch((err) => {
    console.error("Asset build failed", err.message);
    assets = null;
  })
  .then(() => {
    app.listen(PORT, "0.0.0.0", () => console.log(`Ask Toby listening on ${PORT}`));
  });
