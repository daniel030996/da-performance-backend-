// DA Performance backend
// - POST /api/vehicle : DVLA Vehicle Enquiry proxy (key only from DVLA_API_KEY env var, never sent to the browser)
// - POST /api/log     : anonymous search/diagnosis log (no reg plates stored)
// - GET  /api/log     : read log entries (requires LOG_READ_TOKEN bearer token)
// - POST /api/log-fault : append a fault entry to Redis list da:fault-log (last 10,000)
// - GET  /api/fault-log : return the fault log array
// - GET  /            : the DA Performance site (public/index.html)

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
// ALLOWED_ORIGINS=https://daperformance.co.uk,https://www.daperformance.co.uk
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
// Fault log: Redis list (last 10,000 entries). Survives restarts; 503 if Redis is down.
// ---------------------------------------------------------------------------
const FAULT_LOG_KEY = "da:fault-log";
const FAULT_LOG_MAX = 10000;
const FAULT_FIELD_MAX = 500;

function capField(value, max) {
  return String(value).trim().slice(0, max);
}

function requireFaultStore() {
  if (!redis || !redisReady) throw new Error("fault log store unavailable");
}

async function appendFault(entry) {
  requireFaultStore();
  const results = await redis
    .multi()
    .rPush(FAULT_LOG_KEY, JSON.stringify(entry))
    .lTrim(FAULT_LOG_KEY, -FAULT_LOG_MAX, -1)
    .lLen(FAULT_LOG_KEY)
    .exec();
  return Number(results[2]);
}

async function readFaultLog() {
  requireFaultStore();
  const rows = await redis.lRange(FAULT_LOG_KEY, 0, -1);
  return rows
    .map((row) => {
      try {
        const e = JSON.parse(row);
        return e && typeof e === "object" && !Array.isArray(e) ? e : null;
      } catch (_) {
        return null;
      }
    })
    .filter(Boolean);
}

app.post("/api/log-fault", express.json({ limit: "10kb" }), async (req, res) => {
  if (rateLimited(req.ip)) return res.status(429).json({ error: "Too many requests" });
  const body = req.body || {};
  const vehicle = body.vehicle;
  const problem = body.problem;
  let time = body.time;

  if (typeof vehicle !== "string" || typeof problem !== "string") {
    return res.status(400).json({ error: "vehicle and problem must be strings" });
  }
  if (time === undefined || time === null || time === "") {
    time = new Date().toISOString();
  } else if (typeof time !== "string" && typeof time !== "number") {
    return res.status(400).json({ error: "time must be a string or number" });
  }

  const entry = {
    vehicle: capField(vehicle, FAULT_FIELD_MAX),
    problem: capField(problem, FAULT_FIELD_MAX),
    time: capField(time, FAULT_FIELD_MAX),
  };
  if (!entry.vehicle || !entry.problem) {
    return res.status(400).json({ error: "vehicle and problem are required" });
  }

  try {
    const count = await appendFault(entry);
    return res.status(201).json({ ok: true, count });
  } catch (e) {
    console.error("Fault log append failed", e.message);
    return res.status(503).json({ error: "Fault log store unavailable" });
  }
});

app.get("/api/fault-log", async (_req, res) => {
  try {
    const entries = await readFaultLog();
    res.set("Cache-Control", "no-store");
    return res.json(entries);
  } catch (e) {
    console.error("Fault log read failed", e.message);
    return res.status(503).json({ error: "Fault log store unavailable" });
  }
});

app.listen(PORT, () => console.log(`DA Performance backend listening on ${PORT}`));
