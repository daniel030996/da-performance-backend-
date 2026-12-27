const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("child_process");
const http = require("http");
const path = require("path");

const root = path.join(__dirname, "..");
const port = 3767;
let child;

function request(method, urlPath, { body, headers } = {}) {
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

before(async () => {
  child = spawn(process.execPath, ["server.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DVLA_API_KEY: "test-key",
      REDIS_URL: "",
      LOG_READ_TOKEN: "test-log-token",
      CREDITS_TEST_MODE: "1",
      WEB_FREE_SEARCH_LIMIT: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      const res = await request("GET", "/health");
      if (res.status === 200) return;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("credits test server did not start");
});

after(() => {
  if (child && !child.killed) child.kill("SIGTERM");
});

test("credit config keeps the website limit off by default", async () => {
  const res = await request("GET", "/api/credits/config");
  assert.equal(res.status, 200);
  const body = JSON.parse(res.body.toString("utf8"));
  assert.equal(body.webFreeSearchLimit, null);
  assert.equal(body.appInitialSearches, 5);
  assert.equal(body.topUp.productId, "searches_10");
  assert.equal(body.topUp.searches, 10);
  assert.ok(Array.isArray(body.searchDefinition.counts));
  assert.match(body.searchDefinition.counts.join(" "), /diagnosis/i);
});

test("app session grants 5 searches and consume is atomic and idempotent", async () => {
  const sessionRes = await request("POST", "/api/credits/session", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ deviceId: "device-a", platform: "ios" }),
  });
  assert.equal(sessionRes.status, 200);
  const session = JSON.parse(sessionRes.body.toString("utf8"));
  assert.equal(session.searchesLeft, 5);
  assert.ok(session.token);
  assert.ok(session.restoreToken);

  const consume = (searchId) =>
    request("POST", "/api/credits/consume", {
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.token },
      body: JSON.stringify({ searchId, kind: "diagnosis" }),
    });

  const first = JSON.parse((await consume("search-aaaaaa")).body.toString("utf8"));
  assert.equal(first.searchesLeft, 4);
  const replay = JSON.parse((await consume("search-aaaaaa")).body.toString("utf8"));
  assert.equal(replay.replay, true);
  assert.equal(replay.searchesLeft, 4);

  for (let i = 0; i < 4; i++) {
    const row = JSON.parse((await consume("search-bbbbb" + i)).body.toString("utf8"));
    assert.equal(row.searchesLeft, 3 - i);
  }
  const empty = await consume("search-cccccc");
  assert.equal(empty.status, 402);
});

test("restore token brings the same balance back after a new device id", async () => {
  const first = JSON.parse(
    (
      await request("POST", "/api/credits/session", {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceId: "device-restore-1", platform: "android" }),
      })
    ).body.toString("utf8")
  );
  await request("POST", "/api/credits/consume", {
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + first.token },
    body: JSON.stringify({ searchId: "restore-search-1", kind: "obd" }),
  });
  const restored = JSON.parse(
    (
      await request("POST", "/api/credits/session", {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deviceId: "device-restore-2",
          restoreToken: first.restoreToken,
          platform: "android",
        }),
      })
    ).body.toString("utf8")
  );
  assert.equal(restored.accountId, first.accountId);
  assert.equal(restored.searchesLeft, 4);
});

test("apple and google top-ups are idempotent in test mode", async () => {
  const session = JSON.parse(
    (
      await request("POST", "/api/credits/session", {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceId: "device-iap", platform: "ios" }),
      })
    ).body.toString("utf8")
  );
  const apple = await request("POST", "/api/iap/apple", {
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.token },
    body: JSON.stringify({ test: true, transactionId: "apple-tx-1", productId: "searches_10" }),
  });
  assert.equal(apple.status, 200);
  const appleBody = JSON.parse(apple.body.toString("utf8"));
  assert.equal(appleBody.searchesLeft, 15);
  const appleAgain = JSON.parse(
    (
      await request("POST", "/api/iap/apple", {
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.token },
        body: JSON.stringify({ test: true, transactionId: "apple-tx-1", productId: "searches_10" }),
      })
    ).body.toString("utf8")
  );
  assert.equal(appleAgain.replay, true);
  assert.equal(appleAgain.searchesLeft, 15);

  const google = JSON.parse(
    (
      await request("POST", "/api/iap/google", {
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.token },
        body: JSON.stringify({ test: true, purchaseToken: "google-tx-1", productId: "searches_10" }),
      })
    ).body.toString("utf8")
  );
  assert.equal(google.searchesLeft, 25);
});

test("website limit stays unused while WEB_FREE_SEARCH_LIMIT is off", async () => {
  const home = await request("GET", "/");
  assert.equal(home.status, 200);
  const html = home.body.toString("utf8");
  assert.match(html, /id="new-search"/);
  assert.match(html, /web-limit(?:\.[a-f0-9]{10})?\.js/);
  const js = await request("GET", "/web-limit.js");
  assert.equal(js.status, 200);
  assert.match(js.body.toString("utf8"), /webFreeSearchLimit/);
  assert.match(js.body.toString("utf8"), /Coming soon to App Store/);
  assert.doesNotMatch(js.body.toString("utf8"), /apps\.apple\.com\/app\/ask-toby/);
  assert.doesNotMatch(js.body.toString("utf8"), /play\.google\.com\/store\/apps\/details\?id=uk\.co\.asktoby\.app/);
});
