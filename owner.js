// Owner sign-in for DA Performance / Ask Toby / Pocket Mechanic.
// Credentials and the signing secret come only from environment variables.
// If any required owner env var is missing or malformed, login stays disabled.

const crypto = require("crypto");

const COOKIE_NAME = "da_owner";
const SESSION_TTL_SEC = 60 * 60 * 24 * 14;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const LOGIN_WINDOW_SEC = 15 * 60;
const LOGIN_MAX_ATTEMPTS = 8;

function envTrim(name) {
  return String(process.env[name] || "").trim();
}

function parsePasswordHash(raw) {
  const m = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/.exec(String(raw || "").trim());
  if (!m) return null;
  const N = parseInt(m[1], 10);
  const r = parseInt(m[2], 10);
  const p = parseInt(m[3], 10);
  if (N < 16384 || r < 8 || p < 1 || (N & (N - 1)) !== 0) return null;
  let salt;
  let hash;
  try {
    salt = Buffer.from(m[4], "base64url");
    hash = Buffer.from(m[5], "base64url");
  } catch (_) {
    return null;
  }
  if (salt.length < 16 || hash.length < 32) return null;
  return { N, r, p, salt, hash };
}

function ownerConfig() {
  const email = envTrim("OWNER_EMAIL").toLowerCase();
  const passwordHash = parsePasswordHash(envTrim("OWNER_PASSWORD_HASH"));
  const secret = envTrim("OWNER_SESSION_SECRET");
  if (!email || !email.includes("@") || !passwordHash || secret.length < 32) return null;
  return { email, passwordHash, secret };
}

function loginEnabled() {
  return !!ownerConfig();
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password || ""), salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return "scrypt$" + SCRYPT_N + "$" + SCRYPT_R + "$" + SCRYPT_P + "$" + salt.toString("base64url") + "$" + hash.toString("base64url");
}

function scryptVerify(password, parsed) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      String(password || ""),
      parsed.salt,
      parsed.hash.length,
      { N: parsed.N, r: parsed.r, p: parsed.p },
      (err, derived) => {
        if (err) return reject(err);
        if (derived.length !== parsed.hash.length) return resolve(false);
        resolve(crypto.timingSafeEqual(derived, parsed.hash));
      }
    );
  });
}

function safeEqualText(a, b) {
  const left = crypto.createHash("sha256").update(String(a || "")).digest();
  const right = crypto.createHash("sha256").update(String(b || "")).digest();
  return crypto.timingSafeEqual(left, right);
}

function b64urlJson(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64url");
}

function signToken(payload, secret) {
  const body = b64urlJson(payload);
  const sig = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  return body + "." + sig;
}

function readToken(token, secret) {
  const raw = String(token || "").trim();
  const dot = raw.lastIndexOf(".");
  if (dot < 8) return null;
  const body = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  const expect = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!payload || payload.role !== "owner" || !payload.sid || !payload.exp) return null;
    if (payload.exp * 1000 <= Date.now()) return null;
    return payload;
  } catch (_) {
    return null;
  }
}

function readCookie(req, name) {
  const raw = String((req.headers && req.headers.cookie) || "");
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return "";
}

function bearerToken(req) {
  const header = (req.get && req.get("authorization")) || "";
  const m = /^Bearer\s+(.+)$/i.exec(header);
  return m ? m[1].trim() : "";
}

function requestIsHttps(req) {
  if (req.secure) return true;
  const proto = String((req.get && req.get("x-forwarded-proto")) || "")
    .split(",")[0]
    .trim()
    .toLowerCase();
  return proto === "https";
}

function cookieHeader(token, req, maxAge) {
  const parts = [
    COOKIE_NAME + "=" + token,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=" + String(maxAge),
  ];
  if (requestIsHttps(req)) parts.push("Secure");
  return parts.join("; ");
}

function sessionKey(sid) {
  return "da:owner:sess:" + sid;
}

function createSessionStore(opts) {
  const redisConfigured = !!opts.redisConfigured;
  const getRedis = opts.getRedis;
  const mem = new Map();

  function prune() {
    const now = Date.now();
    for (const [sid, exp] of mem) {
      if (exp <= now) mem.delete(sid);
    }
  }

  return {
    async put(sid, ttlSec) {
      if (redisConfigured) {
        const redis = getRedis();
        if (!redis) throw new Error("owner session store unavailable");
        await redis.set(sessionKey(sid), "1", { EX: ttlSec });
        return;
      }
      prune();
      mem.set(sid, Date.now() + ttlSec * 1000);
    },
    async has(sid) {
      if (!sid) return false;
      if (redisConfigured) {
        const redis = getRedis();
        if (!redis) throw new Error("owner session store unavailable");
        const v = await redis.get(sessionKey(sid));
        return v === "1";
      }
      prune();
      const exp = mem.get(sid);
      return !!(exp && exp > Date.now());
    },
    async del(sid) {
      if (!sid) return;
      if (redisConfigured) {
        const redis = getRedis();
        if (!redis) throw new Error("owner session store unavailable");
        await redis.del(sessionKey(sid));
        return;
      }
      mem.delete(sid);
    },
  };
}

function mountOwner(app, opts) {
  const express = opts.express;
  const store = createSessionStore(opts);
  const clientIp = opts.clientIp;
  const rateLimited = opts.rateLimited;

  async function sessionFromToken(token) {
    const cfg = ownerConfig();
    if (!cfg || !token) return null;
    const payload = readToken(token, cfg.secret);
    if (!payload) return null;
    if (!(await store.has(payload.sid))) return null;
    return payload;
  }

  async function ownerFromRequest(req) {
    const bearer = bearerToken(req);
    if (bearer) {
      const fromBearer = await sessionFromToken(bearer);
      if (fromBearer) return fromBearer;
    }
    return sessionFromToken(readCookie(req, COOKIE_NAME));
  }

  async function isOwner(req) {
    try {
      return !!(await ownerFromRequest(req));
    } catch (_) {
      return false;
    }
  }

  app.get("/api/owner/me", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const owner = await isOwner(req);
      res.json({ owner, loginEnabled: loginEnabled(), unlimited: owner });
    } catch (e) {
      console.error("Owner status failed", e.message);
      res.status(503).json({ error: "Owner session store unavailable", owner: false, loginEnabled: loginEnabled() });
    }
  });

  app.post("/api/owner/login", express.json({ limit: "4kb" }), async (req, res) => {
    res.set("Cache-Control", "no-store");
    const cfg = ownerConfig();
    if (!cfg) {
      return res.status(503).json({ error: "Owner login is not configured" });
    }
    const ip = clientIp ? clientIp(req) : "unknown";
    try {
      if (rateLimited && (await rateLimited(ip, "owner-login", LOGIN_MAX_ATTEMPTS, LOGIN_WINDOW_SEC))) {
        res.set("Retry-After", String(LOGIN_WINDOW_SEC));
        return res.status(429).json({ error: "Too many requests" });
      }
    } catch (e) {
      console.error("Owner login rate limit failed", e.message);
    }

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    if (!email || !password) {
      return res.status(400).json({ error: "Email and password are required" });
    }

    let passwordOk = false;
    try {
      passwordOk = await scryptVerify(password, cfg.passwordHash);
    } catch (e) {
      console.error("Owner password verify failed", e.message);
      return res.status(500).json({ error: "Owner login failed" });
    }
    const emailOk = safeEqualText(email, cfg.email);
    if (!emailOk || !passwordOk) {
      return res.status(401).json({ error: "Invalid email or password" });
    }

    try {
      const sid = crypto.randomBytes(24).toString("base64url");
      const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC;
      await store.put(sid, SESSION_TTL_SEC);
      const token = signToken({ v: 1, role: "owner", sid, exp }, cfg.secret);
      res.setHeader("Set-Cookie", cookieHeader(token, req, SESSION_TTL_SEC));
      return res.json({
        ok: true,
        owner: true,
        unlimited: true,
        token,
        expiresAt: new Date(exp * 1000).toISOString(),
      });
    } catch (e) {
      console.error("Owner login failed", e.message);
      return res.status(503).json({ error: "Owner session store unavailable" });
    }
  });

  app.post("/api/owner/logout", express.json({ limit: "2kb" }), async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const session = await ownerFromRequest(req);
      if (session) await store.del(session.sid);
    } catch (e) {
      console.error("Owner logout failed", e.message);
    }
    res.setHeader("Set-Cookie", cookieHeader("", req, 0));
    res.json({ ok: true, owner: false });
  });

  return { isOwner, ownerFromRequest, loginEnabled, store };
}

module.exports = {
  mountOwner,
  loginEnabled,
  hashPassword,
  COOKIE_NAME,
  SESSION_TTL_SEC,
};
