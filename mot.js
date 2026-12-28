// DVSA MOT History API (trade v1).
// Optional. When DVSA_API_KEY, DVSA_CLIENT_ID and DVSA_CLIENT_SECRET are unset,
// lookup returns { available: false } and the page stays as it is.
//
// GET https://history.mot.api.gov.uk/v1/trade/vehicles/registration/{reg}
// OAuth2 client-credentials token, cached until ~60s before expiry.
// Per-registration history is cached at mot:v1:<REG> for 24 hours.

const MOT_TTL_SEC = 86400;
const TOKEN_SKEW_MS = 60 * 1000;
const MOT_MEM_MAX = 500;
const MOT_FETCH_MS = 9000;
const DEFAULT_TOKEN_URL =
  "https://login.microsoftonline.com/a455b827-244f-4c97-b5b4-ce5d13b4d00c/oauth2/v2.0/token";
const DEFAULT_SCOPE = "https://tapi.dvsa.gov.uk/.default";
const DEFAULT_HISTORY_ROOT = "https://history.mot.api.gov.uk/v1/trade/vehicles/registration/";

const MOT_TOPICS = [
  { id: "brakes", re: /brake\s*pads?|brake\s*dis[ck]s?|brake\s*caliper|parking\s*brake|\bbrakes?\b/i },
  { id: "suspension", re: /suspension|\bwishbone\b|suspension\s*arm|\bbush(?:es)?\b|ball\s*joint|shock\s*absorber|anti-?roll|coil\s*spring|\bstrut\b/i },
  { id: "exhaust", re: /exhaust|emission|\bdpf\b|particulate|catalytic|catalyst|\blambda\b/i },
  { id: "tyre", re: /\btyres?\b|\btires?\b|\btread\b/i },
  { id: "battery", re: /\bbattery\b|charging\s*system/i },
  { id: "oil", re: /oil\s*leak|rocker\s*cover|\bsump\b|oil\s*seep/i },
];

const RECALL_VALUES = new Set(["Yes", "No", "Unknown", "Unavailable"]);
const ADVISORY_TYPES = new Set(["ADVISORY", "MINOR", "PRS"]);
const DEFECT_TYPES = new Set(["MAJOR", "DANGEROUS", "FAIL"]);

function dvsaConfig(env) {
  const source = env || process.env;
  const apiKey = String(source.DVSA_API_KEY || "").trim();
  const clientId = String(source.DVSA_CLIENT_ID || "").trim();
  const clientSecret = String(source.DVSA_CLIENT_SECRET || "").trim();
  const root = String(source.DVSA_API_URL || "").trim() || DEFAULT_HISTORY_ROOT;
  return {
    configured: !!(apiKey && clientId && clientSecret),
    apiKey,
    clientId,
    clientSecret,
    tokenUrl: String(source.DVSA_TOKEN_URL || "").trim() || DEFAULT_TOKEN_URL,
    scope: String(source.DVSA_SCOPE_URL || "").trim() || DEFAULT_SCOPE,
    historyRoot: root.endsWith("/") ? root : root + "/",
  };
}

function motCacheKey(registration) {
  return "mot:v1:" + String(registration || "").replace(/\s+/g, "").toUpperCase();
}

function parseMotDate(value) {
  if (value == null || value === "") return null;
  const match = String(value).trim().match(/^(\d{4})[-.](\d{2})[-.](\d{2})/);
  if (!match) return null;
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return match[1] + "-" + match[2] + "-" + match[3];
}

function normaliseDefect(raw) {
  if (!raw || typeof raw !== "object") return null;
  const text = String(raw.text || raw.comment || "").replace(/\s+/g, " ").trim();
  if (!text) return null;
  const type = String(raw.type || raw.typeOfDefect || "").trim().toUpperCase();
  const dangerous = raw.dangerous === true || type === "DANGEROUS";
  return { text, type: type || null, dangerous };
}

function parseTest(raw) {
  if (!raw || typeof raw !== "object") return null;
  const defectsRaw = Array.isArray(raw.defects)
    ? raw.defects
    : Array.isArray(raw.rfrAndComments)
      ? raw.rfrAndComments
      : [];
  const defects = defectsRaw.map(normaliseDefect).filter(Boolean);
  const completedDate = parseMotDate(raw.completedDate);
  const testResult = String(raw.testResult || "").trim().toUpperCase() || null;
  if (!completedDate && !testResult && !defects.length) return null;
  const unit = raw.odometerUnit ? String(raw.odometerUnit).trim().toUpperCase() : null;
  return {
    completedDate,
    testResult,
    expiryDate: parseMotDate(raw.expiryDate),
    odometerValue: raw.odometerValue == null || raw.odometerValue === "" ? null : String(raw.odometerValue),
    odometerUnit: unit,
    odometerResultType: raw.odometerResultType ? String(raw.odometerResultType).trim().toUpperCase() : null,
    defects,
  };
}

function parseMotHistory(payload) {
  const body = Array.isArray(payload) ? payload[0] : payload;
  if (!body || typeof body !== "object") return null;
  const tests = (Array.isArray(body.motTests) ? body.motTests : [])
    .map(parseTest)
    .filter(Boolean)
    .sort((a, b) => String(b.completedDate || "").localeCompare(String(a.completedDate || "")));
  const advisories = [];
  const defects = [];
  for (const test of tests.slice(0, 2)) {
    for (const item of test.defects) {
      const row = {
        text: item.text,
        type: item.type,
        dangerous: item.dangerous,
        completedDate: test.completedDate,
      };
      if (item.dangerous || DEFECT_TYPES.has(item.type)) defects.push(row);
      else if (ADVISORY_TYPES.has(item.type)) advisories.push(row);
    }
  }
  const recallRaw = body.hasOutstandingRecall == null ? "" : String(body.hasOutstandingRecall).trim();
  const history = {
    registration: body.registration ? String(body.registration).replace(/\s+/g, "").toUpperCase() : null,
    make: body.make || null,
    model: body.model || null,
    motTestDueDate: parseMotDate(body.motTestDueDate),
    hasOutstandingRecall: RECALL_VALUES.has(recallRaw) ? recallRaw : null,
    latest: tests[0] || null,
    tests: tests.slice(0, 8),
    advisories,
    defects,
  };
  if (!history.latest && !history.motTestDueDate && !history.make && !history.registration && !history.hasOutstandingRecall) {
    return null;
  }
  return history;
}

function topicsFor(text) {
  const source = String(text || "");
  return MOT_TOPICS.filter((topic) => topic.re.test(source)).map((topic) => topic.id);
}

function causeText(cause) {
  if (!cause || typeof cause !== "object") return "";
  const keywords = Array.isArray(cause.kw) ? cause.kw.join(" ") : "";
  return [cause.title, cause.fix, keywords].filter(Boolean).join(" ");
}

function advisoryMatchesCause(advisoryText, cause) {
  const advisoryTopics = topicsFor(advisoryText);
  if (!advisoryTopics.length) return false;
  const causeTopics = topicsFor(causeText(cause));
  return advisoryTopics.some((id) => causeTopics.includes(id));
}

function flagMotCauses(causes, history) {
  const notes = []
    .concat((history && history.advisories) || [])
    .concat((history && history.defects) || [])
    .filter((item) => item && item.text);
  return (causes || []).map((cause) => {
    const hit = notes.find((item) => advisoryMatchesCause(item.text, cause));
    if (!hit) return cause;
    return Object.assign({}, cause, { motFlag: true, motNote: hit.text });
  });
}

function fetchTimeoutMs(env) {
  const raw = env && env.UPSTREAM_TIMEOUT_MS != null ? env.UPSTREAM_TIMEOUT_MS : process.env.UPSTREAM_TIMEOUT_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : MOT_FETCH_MS;
}

function withTimeout(opts, ms) {
  const next = Object.assign({}, opts || {});
  if (!next.signal && typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    next.signal = AbortSignal.timeout(ms);
  }
  return next;
}

function createMotService({ fetch: fetchImpl, getRedis, env, now, ttlSec, memMax } = {}) {
  const cfg = dvsaConfig(env);
  const http = fetchImpl || fetch;
  const clock = typeof now === "function" ? now : () => Date.now();
  const ttl = Number.isFinite(ttlSec) && ttlSec > 0 ? ttlSec : MOT_TTL_SEC;
  const maxMem = Number.isFinite(memMax) && memMax > 0 ? memMax : MOT_MEM_MAX;
  const timeoutMs = fetchTimeoutMs(env);
  const mem = new Map();
  let token = { value: "", exp: 0 };
  let pendingToken = null;

  function recall(key) {
    const hit = mem.get(key);
    if (!hit) return null;
    if (hit.exp <= clock()) {
      mem.delete(key);
      return null;
    }
    return hit.value;
  }

  function remember(key, value) {
    if (mem.has(key)) mem.delete(key);
    mem.set(key, { exp: clock() + ttl * 1000, value });
    while (mem.size > maxMem) {
      const oldest = mem.keys().next().value;
      mem.delete(oldest);
    }
  }

  async function readCache(registration) {
    const key = motCacheKey(registration);
    const redis = getRedis && getRedis();
    if (redis) {
      try {
        const raw = await redis.get(key);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? parsed : null;
      } catch (err) {
        console.error("MOT cache read failed", err.message);
      }
    }
    return recall(key);
  }

  async function writeCache(registration, value) {
    const key = motCacheKey(registration);
    const redis = getRedis && getRedis();
    if (redis) {
      try {
        await redis.set(key, JSON.stringify(value), { EX: ttl });
        return;
      } catch (err) {
        console.error("MOT cache write failed", err.message);
      }
    }
    remember(key, value);
  }

  async function requestToken() {
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      scope: cfg.scope,
    });
    const res = await http(cfg.tokenUrl, withTimeout({
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: body.toString(),
    }, timeoutMs));
    if (!res || !res.ok) {
      const status = res && res.status ? res.status : 0;
      throw new Error("DVSA token failed " + status);
    }
    const json = await res.json();
    if (!json || !json.access_token) throw new Error("DVSA token missing");
    const expiresIn = Number(json.expires_in);
    const lifeMs = (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 600) * 1000;
    token = { value: String(json.access_token), exp: clock() + lifeMs };
    return token.value;
  }

  function accessToken() {
    if (token.value && clock() < token.exp - TOKEN_SKEW_MS) return Promise.resolve(token.value);
    if (!pendingToken) {
      pendingToken = requestToken().finally(() => {
        pendingToken = null;
      });
    }
    return pendingToken;
  }

  return {
    configured: cfg.configured,
    memSize() {
      return mem.size;
    },
    async lookup(registration) {
      if (!cfg.configured) return { available: false };
      const reg = String(registration || "").replace(/\s+/g, "").toUpperCase();
      const cached = await readCache(reg);
      if (cached) return { available: true, motHistory: cached };
      const access = await accessToken();
      const res = await http(cfg.historyRoot + encodeURIComponent(reg), withTimeout({
        method: "GET",
        headers: {
          Authorization: "Bearer " + access,
          "X-API-Key": cfg.apiKey,
          Accept: "application/json",
        },
      }, timeoutMs));
      if (res && res.status === 404) return { available: true, motHistory: null };
      if (!res || !res.ok) {
        const status = res && res.status ? res.status : 0;
        throw new Error("DVSA history failed " + status);
      }
      const motHistory = parseMotHistory(await res.json());
      if (motHistory) await writeCache(reg, motHistory);
      return { available: true, motHistory: motHistory || null };
    },
  };
}

module.exports = {
  MOT_TTL_SEC,
  MOT_MEM_MAX,
  MOT_FETCH_MS,
  TOKEN_SKEW_MS,
  DEFAULT_TOKEN_URL,
  DEFAULT_SCOPE,
  DEFAULT_HISTORY_ROOT,
  dvsaConfig,
  motCacheKey,
  parseMotDate,
  parseMotHistory,
  topicsFor,
  advisoryMatchesCause,
  flagMotCauses,
  createMotService,
};
