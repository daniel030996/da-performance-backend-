// Ask Toby
// - POST /api/vehicle : DVLA Vehicle Enquiry proxy (key only from DVLA_API_KEY env var, never sent to the browser)
// - POST /api/log     : anonymous search/diagnosis log (no reg plates stored)
// - GET  /api/log     : read log entries (requires LOG_READ_TOKEN bearer token)
// - POST /api/log-fault : append a fault entry (Redis list da:fault-log, last 10,000; JSON file fallback)
// - GET  /api/fault-log : return the last 100 faults (?limit=N, max 10,000)
// - GET  /            : the Ask Toby site (public/index.html)
// Redis key names (da:search-log, da:fault-log) are kept so existing log data is not orphaned.

const path = require("path");
const crypto = require("crypto");
const express = require("express");
const cors = require("cors");

const app = express();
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

if (!DVLA_API_KEY) {
  console.error("DVLA_API_KEY is not set. Add it in your host's environment settings.");
  process.exit(1);
}

// Optional: restrict which other sites may call this API, e.g.
// ALLOWED_ORIGINS=https://example.com,https://www.example.com
const allowed = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
app.use(cors(allowed.length ? { origin: allowed } : {}));

// ---------------------------------------------------------------------------
// Fault data: public/data/ served at /data/ (JSON, compressed, short cache + ETag)
// File names are not versioned, so clients revalidate after 5 minutes.
// ---------------------------------------------------------------------------
const compression = require("compression");
const DATA_MAX_AGE = parseInt(process.env.DATA_MAX_AGE || "300", 10);
app.use(
  "/data",
  compression({ threshold: 1024 }),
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
      res.setHeader("Cache-Control", `public, max-age=${DATA_MAX_AGE}`);
    },
  }),
  (_req, res) => res.status(404).json({ error: "Not found" })
);

// ---------------------------------------------------------------------------
// Site
// ---------------------------------------------------------------------------
app.use(
  express.static(path.join(__dirname, "public"), {
    setHeaders(res, filePath) {
      if (filePath.endsWith(".html") || filePath.endsWith("log.js")) {
        res.setHeader("Cache-Control", "no-cache");
      }
    },
  })
);

app.get("/health", (_req, res) => res.json({ ok: true }));

// ---------------------------------------------------------------------------
// DVLA vehicle lookup
// ---------------------------------------------------------------------------
app.post("/api/vehicle", express.json({ limit: "10kb" }), async (req, res) => {
  const raw = (req.body && req.body.registration) || "";
  const registration = String(raw).replace(/\s+/g, "").toUpperCase();

  if (!/^[A-Z0-9]{1,8}$/.test(registration)) {
    return res.status(400).json({ error: "Please provide a valid UK registration." });
  }

  try {
    const dvlaRes = await fetch(DVLA_URL, {
      method: "POST",
      headers: {
        "x-api-key": DVLA_API_KEY,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ registrationNumber: registration }),
    });

    if (dvlaRes.status === 404) {
      return res.status(404).json({ error: "Vehicle not found." });
    }
    if (!dvlaRes.ok) {
      const detail = await dvlaRes.text();
      console.error("DVLA error", dvlaRes.status, detail);
      return res.status(502).json({ error: "Vehicle lookup failed. Please try again." });
    }

    const v = await dvlaRes.json();
    return res.json({
      registration: v.registrationNumber || registration,
      make: v.make || null,
      // DVLA VES does not return a model; kept for frontend compatibility.
      model: v.model || null,
      year: v.yearOfManufacture || null,
      fuel: v.fuelType || null,
      engineSize: v.engineCapacity ? `${v.engineCapacity}cc` : null,
      colour: v.colour || null,
    });
  } catch (err) {
    console.error("Lookup error", err);
    return res.status(500).json({ error: "Server error during vehicle lookup." });
  }
});

// ---------------------------------------------------------------------------
// Search log storage: Render Key Value (Redis stream) or in-memory fallback
// ---------------------------------------------------------------------------
let redis = null;
let redisReady = false;
const memLog = []; // fallback only: lost on restart/spin-down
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

// ---------------------------------------------------------------------------
// Privacy: strip anything that looks like a UK registration or contact detail
// ---------------------------------------------------------------------------
const REG_PATTERNS = [
  /\b[A-Z]{2}[0-9]{2}\s?[A-Z]{3}\b/gi, // current:  AB12 CDE
  /\b[A-Z][0-9]{1,3}\s?[A-Z]{3}\b/gi, // prefix:   A123 BCD
  /\b[A-Z]{3}\s?[0-9]{1,3}[A-Z]\b/gi, // suffix:   ABC 123D
];
function scrub(value, max) {
  if (value === undefined || value === null) return null;
  let s = String(value).replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  s = s.replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "[email]");
  s = s.replace(/\+?\d[\d\s-]{8,}\d/g, "[number]");
  for (const re of REG_PATTERNS) s = s.replace(re, "[reg]");
  s = s.replace(/\s+/g, " ").slice(0, max);
  return s || null;
}

const TYPES = new Set(["diagnosis", "obd", "plate"]);

// Simple per-IP rate limit for the public log endpoint
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const rec = hits.get(ip) || { start: now, n: 0 };
  if (now - rec.start > 60000) {
    rec.start = now;
    rec.n = 0;
  }
  rec.n++;
  hits.set(ip, rec);
  if (hits.size > 5000) hits.clear();
  return rec.n > 30;
}

// Accept JSON or text/plain (text/plain avoids a CORS preflight for cross-site pages)
app.post(
  "/api/log",
  express.text({ type: ["text/plain", "application/json"], limit: "4kb" }),
  async (req, res) => {
    if (rateLimited(req.ip)) return res.status(429).json({ error: "Too many requests" });
    let body;
    try {
      body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    } catch (_) {
      return res.status(400).json({ error: "Invalid JSON" });
    }
    if (!body || typeof body !== "object") return res.status(400).json({ error: "Invalid body" });

    const type = TYPES.has(body.type) ? body.type : "diagnosis";
    let query = scrub(body.query, 500);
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

// GET /api/log?since=<last id>&limit=1000   (Authorization: Bearer <LOG_READ_TOKEN>)
app.get("/api/log", async (req, res) => {
  if (!LOG_READ_TOKEN) return res.status(503).json({ error: "Log reading is not configured" });
  if (!tokenOk(req)) return res.status(401).json({ error: "Unauthorized" });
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

// ---------------------------------------------------------------------------
// Fault log: Redis list (last 10,000 entries) when REDIS_URL is set, so entries
// survive Render redeploys; 503 if Redis is down. Without REDIS_URL, falls back
// to a JSON file next to server.js (ephemeral on Render: lost on redeploy).
// ---------------------------------------------------------------------------
const fs = require("fs");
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
  return { ok: true, value: capField(value, FAULT_FIELD_MAX) };
}

function buildNewFaultEntry(body) {
  if (typeof body.description !== "string" || !body.description.trim()) {
    return { error: "description must be a non-empty string" };
  }
  const entry = { description: capField(body.description, FAULT_FIELD_MAX) };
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
    vehicle: capField(vehicle, FAULT_FIELD_MAX),
    problem: capField(problem, FAULT_FIELD_MAX),
    time: capField(time, FAULT_FIELD_MAX),
  };
  if (!entry.vehicle || !entry.problem) return { error: "vehicle and problem are required" };
  return { entry };
}

app.post("/api/log-fault", express.json({ limit: "10kb" }), async (req, res) => {
  if (rateLimited(req.ip)) return res.status(429).json({ error: "Too many requests" });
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
  res.redirect(301, "/privacy.html");
});

app.listen(PORT, () => console.log(`Ask Toby listening on ${PORT}`));
