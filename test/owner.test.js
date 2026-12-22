const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("child_process");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { hashPassword } = require("../owner");

const root = path.join(__dirname, "..");
const disabledPort = 3771;
const enabledPort = 3772;
const limitedPort = 3773;

const OWNER_EMAIL = "owner-test@example.com";
const OWNER_PASSWORD = "owner-test-password-not-real";
const OWNER_PASSWORD_HASH = hashPassword(OWNER_PASSWORD);
const OWNER_SESSION_SECRET = crypto.randomBytes(32).toString("base64url");

let disabledChild;
let enabledChild;
let limitedChild;

function request(port, method, urlPath, { body, headers } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: "127.0.0.1", port, method, path: urlPath, headers: headers || {} },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
        });
      }
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

function json(res) {
  return JSON.parse(res.body.toString("utf8"));
}

function cookieFrom(res) {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const hit = list.find((row) => String(row).startsWith("da_owner="));
  if (!hit) return "";
  return String(hit).split(";")[0];
}

async function waitFor(port) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      const res = await request(port, "GET", "/health");
      if (res.status === 200) return;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("owner test server did not start on " + port);
}

function startServer(port, extraEnv) {
  return spawn(process.execPath, ["server.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DVLA_API_KEY: "test-key",
      REDIS_URL: "",
      LOG_READ_TOKEN: "test-log-token",
      CREDITS_TEST_MODE: "1",
      OWNER_EMAIL: "",
      OWNER_PASSWORD_HASH: "",
      OWNER_SESSION_SECRET: "",
      WEB_FREE_SEARCH_LIMIT: "",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

before(async () => {
  disabledChild = startServer(disabledPort, {});
  enabledChild = startServer(enabledPort, {
    OWNER_EMAIL,
    OWNER_PASSWORD_HASH,
    OWNER_SESSION_SECRET,
    WEB_FREE_SEARCH_LIMIT: "3",
  });
  limitedChild = startServer(limitedPort, {
    OWNER_EMAIL,
    OWNER_PASSWORD_HASH,
    OWNER_SESSION_SECRET,
  });
  await Promise.all([waitFor(disabledPort), waitFor(enabledPort), waitFor(limitedPort)]);
});

after(() => {
  for (const child of [disabledChild, enabledChild, limitedChild]) {
    if (child && !child.killed) child.kill("SIGTERM");
  }
});

test("owner login stays disabled when env vars are unset", async () => {
  const me = json(await request(disabledPort, "GET", "/api/owner/me"));
  assert.equal(me.owner, false);
  assert.equal(me.loginEnabled, false);

  const login = await request(disabledPort, "POST", "/api/owner/login", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: OWNER_EMAIL, password: OWNER_PASSWORD }),
  });
  assert.equal(login.status, 503);
  assert.match(json(login).error, /not configured/i);

  const home = await request(disabledPort, "GET", "/");
  assert.equal(home.status, 200);
  assert.match(home.body.toString("utf8"), /owner(?:\.[a-f0-9]{10})?\.js/);
  const js = await request(disabledPort, "GET", "/owner.js");
  assert.equal(js.status, 200);
  assert.match(js.body.toString("utf8"), /Owner sign in/);
});

test("wrong owner credentials are rejected", async () => {
  const badEmail = await request(enabledPort, "POST", "/api/owner/login", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "nobody@example.com", password: OWNER_PASSWORD }),
  });
  assert.equal(badEmail.status, 401);

  const badPassword = await request(enabledPort, "POST", "/api/owner/login", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: OWNER_EMAIL, password: "wrong-password" }),
  });
  assert.equal(badPassword.status, 401);
  assert.equal(json(badPassword).error, "Invalid email or password");
});

test("valid owner login succeeds with cookie and bearer token", async () => {
  const login = await request(enabledPort, "POST", "/api/owner/login", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: OWNER_EMAIL, password: OWNER_PASSWORD }),
  });
  assert.equal(login.status, 200);
  const body = json(login);
  assert.equal(body.ok, true);
  assert.equal(body.owner, true);
  assert.ok(body.token);
  const setCookie = String(login.headers["set-cookie"] || "");
  assert.match(setCookie, /da_owner=/);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);

  const cookie = cookieFrom(login);
  const meCookie = json(await request(enabledPort, "GET", "/api/owner/me", { headers: { Cookie: cookie } }));
  assert.equal(meCookie.owner, true);
  assert.equal(meCookie.unlimited, true);

  const meBearer = json(
    await request(enabledPort, "GET", "/api/owner/me", {
      headers: { Authorization: "Bearer " + body.token },
    })
  );
  assert.equal(meBearer.owner, true);
});

test("owner bypasses credit deduction and WEB_FREE_SEARCH_LIMIT", async () => {
  const session = json(
    await request(enabledPort, "POST", "/api/credits/session", {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceId: "web-owner-limit", platform: "web" }),
    })
  );
  assert.equal(session.searchesLeft, 3);

  const login = json(
    await request(enabledPort, "POST", "/api/owner/login", {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: OWNER_EMAIL, password: OWNER_PASSWORD }),
    })
  );

  const loginRes = await request(enabledPort, "POST", "/api/owner/login", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: OWNER_EMAIL, password: OWNER_PASSWORD }),
  });
  const cookie = cookieFrom(loginRes);

  for (let i = 0; i < 5; i++) {
    const consume = await request(enabledPort, "POST", "/api/credits/consume", {
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + login.token,
      },
      body: JSON.stringify({ searchId: "owner-search-" + i + "xx", kind: "diagnosis" }),
    });
    assert.equal(consume.status, 200);
    const row = json(consume);
    assert.equal(row.ok, true);
    assert.equal(row.owner, true);
    assert.equal(row.unlimited, true);
  }

  const cookieConsume = await request(enabledPort, "POST", "/api/credits/consume", {
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ searchId: "owner-cookie-search", kind: "obd" }),
  });
  assert.equal(cookieConsume.status, 200);
  assert.equal(json(cookieConsume).unlimited, true);

  const balance = json(
    await request(enabledPort, "GET", "/api/credits/balance", {
      headers: { Authorization: "Bearer " + session.token },
    })
  );
  assert.equal(balance.searchesLeft, 3);

  const ownerBalance = json(
    await request(enabledPort, "GET", "/api/credits/balance", {
      headers: { Authorization: "Bearer " + login.token },
    })
  );
  assert.equal(ownerBalance.unlimited, true);
  assert.equal(ownerBalance.owner, true);
});

test("regular users remain limited when the website cap is on", async () => {
  const session = json(
    await request(enabledPort, "POST", "/api/credits/session", {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceId: "web-regular-limit", platform: "web" }),
    })
  );
  assert.equal(session.searchesLeft, 3);

  const consume = (searchId) =>
    request(enabledPort, "POST", "/api/credits/consume", {
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.token },
      body: JSON.stringify({ searchId, kind: "diagnosis" }),
    });

  assert.equal(json(await consume("regular-aaaaaa")).searchesLeft, 2);
  assert.equal(json(await consume("regular-bbbbbb")).searchesLeft, 1);
  assert.equal(json(await consume("regular-cccccc")).searchesLeft, 0);
  const empty = await consume("regular-dddddd");
  assert.equal(empty.status, 402);

  const appSession = json(
    await request(enabledPort, "POST", "/api/credits/session", {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceId: "app-regular-limit", platform: "ios" }),
    })
  );
  assert.equal(appSession.searchesLeft, 5);
  const appConsume = await request(enabledPort, "POST", "/api/credits/consume", {
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + appSession.token },
    body: JSON.stringify({ searchId: "app-regular-1", kind: "obd" }),
  });
  assert.equal(json(appConsume).searchesLeft, 4);
});

test("logout revokes owner access", async () => {
  const loginRes = await request(enabledPort, "POST", "/api/owner/login", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: OWNER_EMAIL, password: OWNER_PASSWORD }),
  });
  const login = json(loginRes);
  const cookie = cookieFrom(loginRes);

  const logout = await request(enabledPort, "POST", "/api/owner/logout", {
    headers: { "Content-Type": "application/json", Cookie: cookie, Authorization: "Bearer " + login.token },
    body: "{}",
  });
  assert.equal(logout.status, 200);
  assert.match(String(logout.headers["set-cookie"] || ""), /Max-Age=0/);

  const me = json(
    await request(enabledPort, "GET", "/api/owner/me", {
      headers: { Authorization: "Bearer " + login.token, Cookie: cookie },
    })
  );
  assert.equal(me.owner, false);

  const consume = await request(enabledPort, "POST", "/api/credits/consume", {
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + login.token },
    body: JSON.stringify({ searchId: "after-logout-1", kind: "diagnosis" }),
  });
  assert.equal(consume.status, 401);
});

test("owner login is rate limited after repeated failures", async () => {
  let last = null;
  for (let i = 0; i < 9; i++) {
    last = await request(limitedPort, "POST", "/api/owner/login", {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: OWNER_EMAIL, password: "wrong-" + i }),
    });
  }
  assert.equal(last.status, 429);
});
