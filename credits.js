// Search credits, anonymous accounts, and store receipt validation.
// Persistence uses the same REDIS_URL Key Value instance as the search log.
// Without REDIS_URL, credits live in process memory (local testing only).

const crypto = require("crypto");

const APP_INITIAL_SEARCHES = clampInt(process.env.APP_INITIAL_SEARCHES, 5, 0, 1000);
const TOPUP_SEARCHES = 10;
const TOPUP_PRODUCT_ID = "searches_10";
const ACCOUNT_TTL_SEC = 60 * 60 * 24 * 400;
const WEB_VISITOR_TTL_SEC = 60 * 60 * 24 * 400;

function clampInt(raw, fallback, min, max) {
  const n = parseInt(String(raw == null ? "" : raw), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function webFreeSearchLimit() {
  const raw = String(process.env.WEB_FREE_SEARCH_LIMIT || "").trim().toLowerCase();
  if (!raw || raw === "0" || raw === "false" || raw === "off" || raw === "no") return null;
  if (raw === "true" || raw === "on" || raw === "yes") return 3;
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

function testMode() {
  return String(process.env.CREDITS_TEST_MODE || "").trim() === "1";
}

function randomId(bytes) {
  return crypto.randomBytes(bytes || 24).toString("base64url");
}

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token || "")).digest("hex");
}

function nowIso() {
  return new Date().toISOString();
}

function createMemoryStore() {
  const kv = new Map();
  const hashes = new Map();
  const sets = new Map();
  return {
    kind: "memory",
    async get(key) {
      return kv.has(key) ? kv.get(key) : null;
    },
    async set(key, value) {
      kv.set(key, value);
    },
    async setnx(key, value) {
      if (kv.has(key)) return false;
      kv.set(key, value);
      return true;
    },
    async hgetall(key) {
      const h = hashes.get(key);
      return h ? Object.assign({}, h) : {};
    },
    async hset(key, fields) {
      const h = hashes.get(key) || {};
      Object.assign(h, fields);
      hashes.set(key, h);
    },
    async hincrby(key, field, by) {
      const h = hashes.get(key) || {};
      const next = (parseInt(h[field] || "0", 10) || 0) + by;
      h[field] = String(next);
      hashes.set(key, h);
      return next;
    },
    async sadd(key, member) {
      const s = sets.get(key) || new Set();
      const had = s.has(member);
      s.add(member);
      sets.set(key, s);
      return had ? 0 : 1;
    },
    async sismember(key, member) {
      const s = sets.get(key);
      return s && s.has(member) ? 1 : 0;
    },
    async evalConsume(accountKey, usedKey, searchId) {
      const h = hashes.get(accountKey) || {};
      const used = sets.get(usedKey) || new Set();
      if (used.has(searchId)) {
        return { ok: true, replay: true, searches: parseInt(h.searches || "0", 10) || 0 };
      }
      const n = parseInt(h.searches || "0", 10) || 0;
      if (n < 1) return { ok: false, searches: 0 };
      h.searches = String(n - 1);
      hashes.set(accountKey, h);
      used.add(searchId);
      sets.set(usedKey, used);
      return { ok: true, replay: false, searches: n - 1 };
    },
  };
}

function createRedisStore(getRedis) {
  const CONSUME_LUA = `
    local account = KEYS[1]
    local used = KEYS[2]
    local searchId = ARGV[1]
    if redis.call('SISMEMBER', used, searchId) == 1 then
      return {1, 1, tonumber(redis.call('HGET', account, 'searches') or '0')}
    end
    local n = tonumber(redis.call('HGET', account, 'searches') or '0')
    if n < 1 then
      return {0, 0, 0}
    end
    redis.call('HINCRBY', account, 'searches', -1)
    redis.call('SADD', used, searchId)
    redis.call('EXPIRE', used, ${ACCOUNT_TTL_SEC})
    redis.call('EXPIRE', account, ${ACCOUNT_TTL_SEC})
    return {1, 0, n - 1}
  `;
  return {
    kind: "keyvalue",
    async get(key) {
      const redis = getRedis();
      if (!redis) throw new Error("credit store unavailable");
      return redis.get(key);
    },
    async set(key, value, ttl) {
      const redis = getRedis();
      if (!redis) throw new Error("credit store unavailable");
      if (ttl) await redis.set(key, value, { EX: ttl });
      else await redis.set(key, value);
    },
    async setnx(key, value, ttl) {
      const redis = getRedis();
      if (!redis) throw new Error("credit store unavailable");
      const ok = ttl
        ? await redis.set(key, value, { EX: ttl, NX: true })
        : await redis.set(key, value, { NX: true });
      return ok === "OK" || ok === true;
    },
    async hgetall(key) {
      const redis = getRedis();
      if (!redis) throw new Error("credit store unavailable");
      return (await redis.hGetAll(key)) || {};
    },
    async hset(key, fields, ttl) {
      const redis = getRedis();
      if (!redis) throw new Error("credit store unavailable");
      await redis.hSet(key, fields);
      if (ttl) await redis.expire(key, ttl);
    },
    async hincrby(key, field, by) {
      const redis = getRedis();
      if (!redis) throw new Error("credit store unavailable");
      return redis.hIncrBy(key, field, by);
    },
    async sadd(key, member, ttl) {
      const redis = getRedis();
      if (!redis) throw new Error("credit store unavailable");
      const n = await redis.sAdd(key, member);
      if (ttl) await redis.expire(key, ttl);
      return n;
    },
    async sismember(key, member) {
      const redis = getRedis();
      if (!redis) throw new Error("credit store unavailable");
      return redis.sIsMember(key, member);
    },
    async evalConsume(accountKey, usedKey, searchId) {
      const redis = getRedis();
      if (!redis) throw new Error("credit store unavailable");
      const raw = await redis.eval(CONSUME_LUA, { keys: [accountKey, usedKey], arguments: [searchId] });
      const ok = Number(raw[0]) === 1;
      const replay = Number(raw[1]) === 1;
      const searches = Number(raw[2]) || 0;
      return { ok, replay, searches };
    },
  };
}

function accountKey(id) {
  return "da:credit:acct:" + id;
}
function deviceKey(deviceId) {
  return "da:credit:device:" + hashToken(deviceId);
}
function restoreKey(token) {
  return "da:credit:restore:" + hashToken(token);
}
function tokenKey(token) {
  return "da:credit:token:" + hashToken(token);
}
function usedKey(id) {
  return "da:credit:used:" + id;
}
function txKey(platform, txId) {
  return "da:credit:tx:" + platform + ":" + hashToken(txId);
}
function webKey(visitorId) {
  return "da:web:visitor:" + hashToken(visitorId);
}

function publicConfig() {
  return {
    webFreeSearchLimit: webFreeSearchLimit(),
    appInitialSearches: APP_INITIAL_SEARCHES,
    topUp: {
      productId: TOPUP_PRODUCT_ID,
      searches: TOPUP_SEARCHES,
      price: "£1.99",
    },
    paidApp: { price: "£3.99", searches: APP_INITIAL_SEARCHES },
    searchDefinition: {
      counts: [
        "A diagnosis that returns ranked fault results for a vehicle and symptom (Start Diagnosis / Ask Toby).",
        "An OBD code lookup that returns a known code explanation.",
      ],
      doesNotCount: [
        "A DVLA registration lookup on its own.",
        "Opening Handy Guides, My Garage, or search history.",
        "Automatic re-runs after changing year, fuel, engine or trim on the same diagnosis.",
        "Failed lookups (invalid plate, unknown OBD code, empty symptom).",
      ],
    },
  };
}

async function readAccount(store, id) {
  if (!id) return null;
  const row = await store.hgetall(accountKey(id));
  if (!row || !row.id) return null;
  return {
    id: row.id,
    searches: parseInt(row.searches || "0", 10) || 0,
    platform: row.platform || "",
    created: row.created || "",
    restoreHash: row.restoreHash || "",
  };
}

async function issueSession(store, { deviceId, restoreToken, platform }) {
  const plat = platform === "ios" || platform === "android" || platform === "web" ? platform : "app";
  let accountId = null;
  if (restoreToken) {
    accountId = await store.get(restoreKey(restoreToken));
  }
  if (!accountId && deviceId) {
    accountId = await store.get(deviceKey(deviceId));
  }
  let created = false;
  let restore = restoreToken || "";
  if (!accountId) {
    accountId = randomId(16);
    restore = restore || randomId(24);
    const grant = plat === "web" ? webFreeSearchLimit() || 0 : APP_INITIAL_SEARCHES;
    await store.hset(
      accountKey(accountId),
      {
        id: accountId,
        searches: String(grant),
        platform: plat,
        created: nowIso(),
        restoreHash: hashToken(restore),
      },
      ACCOUNT_TTL_SEC
    );
    await store.set(restoreKey(restore), accountId, ACCOUNT_TTL_SEC);
    created = true;
  } else {
    const acct = await readAccount(store, accountId);
    if (!acct) {
      accountId = null;
    } else if (!restore) {
      restore = randomId(24);
      await store.hset(accountKey(accountId), { restoreHash: hashToken(restore) }, ACCOUNT_TTL_SEC);
      await store.set(restoreKey(restore), accountId, ACCOUNT_TTL_SEC);
    }
  }
  if (!accountId) {
    return issueSession(store, { deviceId, restoreToken: "", platform: plat });
  }
  if (deviceId) await store.set(deviceKey(deviceId), accountId, ACCOUNT_TTL_SEC);
  const token = randomId(24);
  await store.set(tokenKey(token), accountId, ACCOUNT_TTL_SEC);
  const acct = await readAccount(store, accountId);
  return {
    accountId,
    token,
    restoreToken: restore,
    searchesLeft: acct ? acct.searches : 0,
    created,
    platform: plat,
  };
}

async function accountFromAuth(store, req) {
  const header = (req.get && req.get("authorization")) || "";
  const m = /^Bearer\s+(.+)$/i.exec(header);
  const token = m ? m[1].trim() : String((req.body && req.body.token) || "").trim();
  if (!token) return null;
  const id = await store.get(tokenKey(token));
  if (!id) return null;
  return readAccount(store, id);
}

async function consumeSearch(store, account, searchId, kind) {
  const id = String(searchId || "").trim();
  if (!/^[A-Za-z0-9._:-]{8,80}$/.test(id)) {
    const err = new Error("Invalid search id");
    err.status = 400;
    throw err;
  }
  const k = kind === "obd" ? "obd" : "diagnosis";
  const result = await store.evalConsume(accountKey(account.id), usedKey(account.id), k + ":" + id);
  return result;
}

async function grantTopUp(store, accountId, platform, transactionId) {
  const key = txKey(platform, transactionId);
  const claimed = await store.setnx(key, accountId, ACCOUNT_TTL_SEC);
  if (!claimed) {
    const owner = (await store.get(key)) || accountId;
    const acct = await readAccount(store, owner);
    return { replay: true, searchesLeft: acct ? acct.searches : 0, accountId: owner };
  }
  const searches = await store.hincrby(accountKey(accountId), "searches", TOPUP_SEARCHES);
  await store.hset(accountKey(accountId), { updated: nowIso() }, ACCOUNT_TTL_SEC);
  return { replay: false, searchesLeft: searches, accountId };
}

function b64urlJson(part) {
  const pad = part.length % 4 === 0 ? "" : "=".repeat(4 - (part.length % 4));
  return JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/") + pad, "base64").toString("utf8"));
}

function decodeJwsPayload(jws) {
  const parts = String(jws || "").split(".");
  if (parts.length < 2) return null;
  try {
    return b64urlJson(parts[1]);
  } catch (_) {
    return null;
  }
}

function appleConfigured() {
  return !!(
    process.env.APPLE_ISSUER_ID &&
    process.env.APPLE_KEY_ID &&
    process.env.APPLE_PRIVATE_KEY &&
    process.env.APPLE_BUNDLE_ID
  );
}

function googleConfigured() {
  return !!(process.env.GOOGLE_PLAY_PACKAGE_NAME && process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
}

function appleJwt() {
  const header = Buffer.from(JSON.stringify({ alg: "ES256", kid: process.env.APPLE_KEY_ID, typ: "JWT" })).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      iss: process.env.APPLE_ISSUER_ID,
      iat: now,
      exp: now + 1200,
      aud: "appstoreconnect-v1",
      bid: process.env.APPLE_BUNDLE_ID,
    })
  ).toString("base64url");
  const key = String(process.env.APPLE_PRIVATE_KEY || "").replace(/\\n/g, "\n");
  const sign = crypto.createSign("SHA256");
  sign.update(header + "." + payload);
  const sig = sign.sign({ key, dsaEncoding: "ieee-p1363" }).toString("base64url");
  return header + "." + payload + "." + sig;
}

async function appleLookupTransaction(transactionId) {
  const hosts = [
    "https://api.storekit.itunes.apple.com",
    "https://api.storekit-sandbox.itunes.apple.com",
  ];
  const token = appleJwt();
  let lastErr = null;
  for (const host of hosts) {
    const res = await fetch(host + "/inApps/v1/transactions/" + encodeURIComponent(transactionId), {
      headers: { Authorization: "Bearer " + token },
    });
    if (res.status === 404) {
      lastErr = new Error("Transaction not found");
      continue;
    }
    if (!res.ok) {
      lastErr = new Error("Apple lookup failed (" + res.status + ")");
      continue;
    }
    const body = await res.json();
    const signed = body.signedTransactionInfo;
    const payload = signed ? decodeJwsPayload(signed) : body;
    return payload;
  }
  throw lastErr || new Error("Apple lookup failed");
}

function googleServiceAccount() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON || "";
  return JSON.parse(raw);
}

async function googleAccessToken() {
  const sa = googleServiceAccount();
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/androidpublisher",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    })
  ).toString("base64url");
  const sign = crypto.createSign("RSA-SHA256");
  sign.update(header + "." + payload);
  const jwt = header + "." + payload + "." + sign.sign(sa.private_key).toString("base64url");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=" + encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer") + "&assertion=" + encodeURIComponent(jwt),
  });
  if (!res.ok) throw new Error("Google auth failed");
  const body = await res.json();
  if (!body.access_token) throw new Error("Google auth failed");
  return body.access_token;
}

async function googleLookupPurchase(productId, purchaseToken) {
  const pkg = process.env.GOOGLE_PLAY_PACKAGE_NAME;
  const access = await googleAccessToken();
  const url =
    "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/" +
    encodeURIComponent(pkg) +
    "/purchases/products/" +
    encodeURIComponent(productId) +
    "/tokens/" +
    encodeURIComponent(purchaseToken);
  const res = await fetch(url, { headers: { Authorization: "Bearer " + access } });
  if (!res.ok) throw new Error("Google purchase lookup failed (" + res.status + ")");
  return res.json();
}

async function validateApplePurchase(body) {
  const productId = String((body && body.productId) || TOPUP_PRODUCT_ID);
  if (productId !== TOPUP_PRODUCT_ID) {
    const err = new Error("Unknown product");
    err.status = 400;
    throw err;
  }
  if (testMode() && body && body.test === true && body.transactionId) {
    return { transactionId: String(body.transactionId), productId };
  }
  if (!appleConfigured()) {
    const err = new Error("Apple in-app purchase validation is not configured");
    err.status = 503;
    throw err;
  }
  let transactionId = String((body && body.transactionId) || "").trim();
  if (body && body.signedTransaction) {
    const payload = decodeJwsPayload(body.signedTransaction);
    if (!payload) {
      const err = new Error("Invalid signed transaction");
      err.status = 400;
      throw err;
    }
    if (payload.bundleId && payload.bundleId !== process.env.APPLE_BUNDLE_ID) {
      const err = new Error("Bundle id mismatch");
      err.status = 400;
      throw err;
    }
    if (payload.productId && payload.productId !== TOPUP_PRODUCT_ID) {
      const err = new Error("Unknown product");
      err.status = 400;
      throw err;
    }
    transactionId = String(payload.transactionId || payload.originalTransactionId || transactionId);
  }
  if (!transactionId) {
    const err = new Error("transactionId is required");
    err.status = 400;
    throw err;
  }
  const live = await appleLookupTransaction(transactionId);
  if (!live) {
    const err = new Error("Apple could not confirm this purchase");
    err.status = 402;
    throw err;
  }
  if (live.bundleId && live.bundleId !== process.env.APPLE_BUNDLE_ID) {
    const err = new Error("Bundle id mismatch");
    err.status = 400;
    throw err;
  }
  if (live.productId && live.productId !== TOPUP_PRODUCT_ID) {
    const err = new Error("Unknown product");
    err.status = 400;
    throw err;
  }
  if (live.revocationDate) {
    const err = new Error("This purchase was refunded");
    err.status = 402;
    throw err;
  }
  return { transactionId: String(live.transactionId || transactionId), productId: TOPUP_PRODUCT_ID };
}

async function validateGooglePurchase(body) {
  const productId = String((body && body.productId) || TOPUP_PRODUCT_ID);
  const purchaseToken = String((body && body.purchaseToken) || "").trim();
  if (productId !== TOPUP_PRODUCT_ID) {
    const err = new Error("Unknown product");
    err.status = 400;
    throw err;
  }
  if (testMode() && body && body.test === true && purchaseToken) {
    return { transactionId: purchaseToken, productId };
  }
  if (!googleConfigured()) {
    const err = new Error("Google Play purchase validation is not configured");
    err.status = 503;
    throw err;
  }
  if (!purchaseToken) {
    const err = new Error("purchaseToken is required");
    err.status = 400;
    throw err;
  }
  const live = await googleLookupPurchase(productId, purchaseToken);
  // 0 = purchased, 1 = cancelled, 2 = pending
  if (Number(live.purchaseState) !== 0) {
    const err = new Error("This purchase is not completed");
    err.status = 402;
    throw err;
  }
  return { transactionId: purchaseToken, productId };
}

function mountCredits(app, opts) {
  const express = opts.express;
  const getRedis = opts.getRedis;
  const redisConfigured = !!opts.redisConfigured;
  const store = redisConfigured ? createRedisStore(getRedis) : createMemoryStore();
  const isOwner = typeof opts.isOwner === "function" ? opts.isOwner : async () => false;

  app.get("/api/credits/config", (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(publicConfig());
  });

  app.post("/api/credits/session", express.json({ limit: "8kb" }), async (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const session = await issueSession(store, {
        deviceId: String(body.deviceId || "").slice(0, 120),
        restoreToken: String(body.restoreToken || "").slice(0, 120),
        platform: String(body.platform || "app"),
      });
      res.set("Cache-Control", "no-store");
      res.json(session);
    } catch (e) {
      console.error("Credit session failed", e.message);
      res.status(503).json({ error: "Credit store unavailable" });
    }
  });

  app.get("/api/credits/balance", async (req, res) => {
    try {
      if (await isOwner(req)) {
        res.set("Cache-Control", "no-store");
        return res.json({ searchesLeft: null, unlimited: true, owner: true });
      }
      const acct = await accountFromAuth(store, req);
      if (!acct) return res.status(401).json({ error: "Sign in to this device first" });
      res.set("Cache-Control", "no-store");
      res.json({ searchesLeft: acct.searches, accountId: acct.id });
    } catch (e) {
      console.error("Credit balance failed", e.message);
      res.status(503).json({ error: "Credit store unavailable" });
    }
  });

  app.post("/api/credits/consume", express.json({ limit: "8kb" }), async (req, res) => {
    try {
      if (await isOwner(req)) {
        res.set("Cache-Control", "no-store");
        return res.json({ ok: true, replay: false, unlimited: true, owner: true, searchesLeft: null });
      }
      const acct = await accountFromAuth(store, req);
      if (!acct) return res.status(401).json({ error: "Sign in to this device first" });
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const result = await consumeSearch(store, acct, body.searchId, body.kind);
      if (!result.ok) {
        return res.status(402).json({ error: "No searches left", searchesLeft: 0 });
      }
      res.set("Cache-Control", "no-store");
      res.json({ ok: true, replay: !!result.replay, searchesLeft: result.searches });
    } catch (e) {
      if (e.status === 400) return res.status(400).json({ error: e.message });
      console.error("Credit consume failed", e.message);
      res.status(503).json({ error: "Credit store unavailable" });
    }
  });

  async function handlePurchase(req, res, platform) {
    try {
      const acct = await accountFromAuth(store, req);
      if (!acct) return res.status(401).json({ error: "Sign in to this device first" });
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const verified = platform === "apple" ? await validateApplePurchase(body) : await validateGooglePurchase(body);
      const granted = await grantTopUp(store, acct.id, platform, verified.transactionId);
      res.set("Cache-Control", "no-store");
      res.json({
        ok: true,
        replay: granted.replay,
        searchesLeft: granted.searchesLeft,
        productId: TOPUP_PRODUCT_ID,
        added: granted.replay ? 0 : TOPUP_SEARCHES,
      });
    } catch (e) {
      const status = e.status || 502;
      if (status >= 500) console.error(platform + " purchase validation failed", e.message);
      res.status(status).json({ error: e.message || "Purchase could not be confirmed" });
    }
  }

  app.post("/api/iap/apple", express.json({ limit: "32kb" }), (req, res) => handlePurchase(req, res, "apple"));
  app.post("/api/iap/google", express.json({ limit: "32kb" }), (req, res) => handlePurchase(req, res, "google"));

  app.post("/api/iap/restore", express.json({ limit: "32kb" }), async (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const session = await issueSession(store, {
        deviceId: String(body.deviceId || "").slice(0, 120),
        restoreToken: String(body.restoreToken || "").slice(0, 120),
        platform: String(body.platform || "app"),
      });
      const purchases = Array.isArray(body.purchases) ? body.purchases.slice(0, 20) : [];
      let searchesLeft = session.searchesLeft;
      for (const p of purchases) {
        const platform = p && p.platform === "google" ? "google" : "apple";
        try {
          const verified = platform === "apple" ? await validateApplePurchase(p) : await validateGooglePurchase(p);
          const granted = await grantTopUp(store, session.accountId, platform, verified.transactionId);
          searchesLeft = granted.searchesLeft;
        } catch (e) {
          if (e.status === 503) throw e;
        }
      }
      res.set("Cache-Control", "no-store");
      res.json({
        ok: true,
        accountId: session.accountId,
        token: session.token,
        restoreToken: session.restoreToken,
        searchesLeft,
      });
    } catch (e) {
      const status = e.status || 503;
      if (status >= 500) console.error("Restore failed", e.message);
      res.status(status).json({ error: e.message || "Restore failed" });
    }
  });

  return { store, webFreeSearchLimit, publicConfig };
}

module.exports = {
  mountCredits,
  webFreeSearchLimit,
  publicConfig,
  APP_INITIAL_SEARCHES,
  TOPUP_PRODUCT_ID,
  TOPUP_SEARCHES,
};
