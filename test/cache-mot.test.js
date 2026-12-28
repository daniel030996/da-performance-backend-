const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("child_process");
const http = require("http");
const path = require("path");
const { createVehicleCache, vehicleCacheKey, VEHICLE_TTL_SEC } = require("../vehicle-cache");
const mot = require("../mot");
const { make } = require("./support/app-harness");

const root = path.join(__dirname, "..");
const port = 3777;
const EDGE = "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400";
let child;
let mock;
let mockPort;
let dvlaHits = 0;

function request(method, urlPath, { body, headers } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: "127.0.0.1", port, method, path: urlPath, headers: headers || {} },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") });
        });
      }
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

const sampleHistory = {
  registration: "AB12CDE",
  make: "FORD",
  model: "FOCUS",
  fuelType: "Petrol",
  hasOutstandingRecall: "Yes",
  motTests: [
    {
      completedDate: "2024-05-14T10:23:41.000Z",
      testResult: "PASSED",
      expiryDate: "2025-05-13",
      odometerValue: "85421",
      odometerUnit: "mi",
      odometerResultType: "READ",
      defects: [
        { text: "Front brake disc worn, pitted or scored, but not seriously weakened", type: "ADVISORY", dangerous: false },
        { text: "Nearside Front Tyre worn close to the legal limit", type: "ADVISORY", dangerous: false },
        { text: "Offside Front Suspension arm pin or bush worn but not resulting in excessive movement", type: "ADVISORY", dangerous: false },
      ],
    },
    {
      completedDate: "2023.05.01 09:00:00",
      testResult: "FAILED",
      odometerValue: "72100",
      odometerUnit: "MI",
      odometerResultType: "READ",
      rfrAndComments: [
        { text: "Exhaust emissions exceed default limit", type: "MAJOR", dangerous: false },
        { text: "Oil leak, but not excessive", type: "ADVISORY", dangerous: false },
      ],
    },
    {
      completedDate: "2022-04-02",
      testResult: "PASSED",
      odometerValue: "61000",
      odometerUnit: "MI",
      odometerResultType: "READ",
      defects: [],
    },
  ],
};

before(async () => {
  mock = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      dvlaHits += 1;
      let registration = "AB12CDE";
      try {
        registration = JSON.parse(Buffer.concat(chunks).toString("utf8")).registrationNumber || registration;
      } catch (_) {}
      if (registration === "ZZ99ZZZ") return;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        registrationNumber: registration,
        make: "FORD",
        yearOfManufacture: 2019,
        fuelType: "PETROL",
        engineCapacity: 999,
        colour: "BLUE",
        motStatus: "Valid",
        motExpiryDate: "2026-06-01",
        taxStatus: "Taxed",
        taxDueDate: "2026-05-01",
        co2Emissions: 121,
        euroStatus: "EURO 6",
        monthOfFirstRegistration: "2019-03",
        typeApproval: "M1",
        revenueWeight: 1680,
      }));
    });
  });
  mockPort = await listen(mock);
  child = spawn(process.execPath, ["server.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DVLA_API_KEY: "test-key",
      DVLA_API_URL: "http://127.0.0.1:" + mockPort + "/vehicle",
      UPSTREAM_TIMEOUT_MS: "400",
      REDIS_URL: "",
      DVSA_API_KEY: "",
      DVSA_CLIENT_ID: "",
      DVSA_CLIENT_SECRET: "",
      LOG_READ_TOKEN: "test-log-token",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (b) => { log += b; });
  child.stderr.on("data", (b) => { log += b; });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      const res = await request("GET", "/health");
      if (res.status === 200) return;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not start\n" + log);
});

after(() => {
  if (child && !child.killed) child.kill("SIGTERM");
  if (mock) mock.close();
});

test("edge cache headers for data, app.js and styles.css keep HTML and API private", async () => {
  const data = await request("GET", "/data/index.json");
  assert.equal(data.status, 200);
  assert.equal(data.headers["cache-control"], EDGE);
  assert.ok(data.headers.etag);

  const app = await request("GET", "/app.js");
  assert.equal(app.status, 200);
  assert.equal(app.headers["cache-control"], EDGE);
  assert.ok(app.headers.etag);
  assert.match(app.body, /function plateLookup/);

  const css = await request("GET", "/styles.css");
  assert.equal(css.status, 200);
  assert.equal(css.headers["cache-control"], EDGE);
  assert.ok(css.headers.etag);

  const home = await request("GET", "/");
  assert.equal(home.headers["cache-control"], "public, max-age=0, s-maxage=300, stale-while-revalidate=600");
  const privacyPage = await request("GET", "/privacy");
  assert.equal(privacyPage.status, 200);
  assert.match(privacyPage.body, /What this site keeps/);
  const sw = await request("GET", "/sw.js");
  assert.equal(sw.status, 200);
  assert.equal(sw.headers["cache-control"], "no-cache");
  const privacy = await request("GET", "/privacy.html");
  assert.equal(privacy.status, 200);
  assert.equal(privacy.headers["cache-control"], "no-cache");
  const fault = await request("GET", "/faults/ford");
  assert.equal(fault.headers["cache-control"], "public, max-age=0, s-maxage=300, stale-while-revalidate=600");
  const missing = await request("GET", "/no-such-cache-page");
  assert.equal(missing.status, 404);
  assert.equal(missing.headers["cache-control"], "no-cache");

  const motRes = await request("POST", "/api/mot", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ registration: "AB12CDE" }),
  });
  assert.equal(motRes.status, 200);
  assert.equal(motRes.headers["cache-control"], "no-store");
  assert.deepEqual(JSON.parse(motRes.body), { available: false });

  const apiMissing = await request("GET", "/api/no-such-cache");
  assert.equal(apiMissing.headers["cache-control"], "no-store");
});

test("repeat registration lookups skip DVLA and return MOT and tax fields", async () => {
  const beforeHits = dvlaHits;
  const first = await request("POST", "/api/vehicle", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ registration: "AB12 CDE" }),
  });
  assert.equal(first.status, 200);
  assert.equal(first.headers["cache-control"], "no-store");
  const body = JSON.parse(first.body);
  assert.equal(body.make, "FORD");
  assert.equal(body.motStatus, "Valid");
  assert.equal(body.motExpiryDate, "2026-06-01");
  assert.equal(body.taxStatus, "Taxed");
  assert.equal(body.taxDueDate, "2026-05-01");
  assert.equal(body.co2Emissions, 121);
  assert.equal(body.euroStatus, "EURO 6");
  assert.equal(body.monthOfFirstRegistration, "2019-03");
  assert.equal(body.typeApproval, "M1");
  assert.equal(body.revenueWeight, 1680);
  assert.equal(body.engineCapacity, 999);
  assert.equal(body.yearOfManufacture, 2019);
  assert.equal(body.fuelType, "PETROL");
  assert.equal(dvlaHits, beforeHits + 1);

  const second = await request("POST", "/api/vehicle", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ registration: "ab12cde" }),
  });
  assert.equal(second.status, 200);
  assert.deepEqual(JSON.parse(second.body), body);
  assert.equal(dvlaHits, beforeHits + 1);

  const other = await request("POST", "/api/vehicle", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ registration: "AB13CDE" }),
  });
  assert.equal(other.status, 200);
  assert.equal(JSON.parse(other.body).registration, "AB13CDE");
  assert.equal(dvlaHits, beforeHits + 2);
});

test("stalled DVLA lookups time out instead of hanging Express", async () => {
  const started = Date.now();
  const res = await request("POST", "/api/vehicle", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ registration: "ZZ99ZZZ" }),
  });
  assert.equal(res.status, 504);
  assert.match(res.body, /timed out/i);
  assert.ok(Date.now() - started < 4000, "timeout should fire quickly in tests");
});

test("vehicle cache uses Redis for 6 hours and memory when Redis is down", async () => {
  assert.equal(VEHICLE_TTL_SEC, 21600);
  assert.equal(vehicleCacheKey("ab12 cde"), "dvla:v1:AB12CDE");

  const store = new Map();
  const writes = [];
  const redis = {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async set(key, value, opts) {
      store.set(key, value);
      writes.push({ key, ex: opts && opts.EX });
    },
  };
  const cache = createVehicleCache({ getRedis: () => redis });
  await cache.set("ab12 cde", { make: "FORD", motStatus: "Valid" });
  assert.equal(writes[0].key, "dvla:v1:AB12CDE");
  assert.equal(writes[0].ex, 21600);
  assert.deepEqual(await cache.get("AB12CDE"), { make: "FORD", motStatus: "Valid" });

  let now = 1000;
  const broken = {
    async get() { throw new Error("redis down"); },
    async set() { throw new Error("redis down"); },
  };
  const memory = createVehicleCache({ getRedis: () => broken, now: () => now, ttlSec: 10 });
  await memory.set("AB12CDE", { make: "FORD" });
  assert.deepEqual(await memory.get("AB12CDE"), { make: "FORD" });
  now += 10001;
  assert.equal(await memory.get("AB12CDE"), null);

  const empty = createVehicleCache({ getRedis: () => null, now: () => 0 });
  await empty.set("XY99ZZZ", { make: "VAUXHALL" });
  assert.equal((await empty.get("XY99ZZZ")).make, "VAUXHALL");
});

test("MOT parser, matcher and unconfigured DVSA stay quiet", async () => {
  const history = mot.parseMotHistory(sampleHistory);
  assert.equal(history.latest.testResult, "PASSED");
  assert.equal(history.latest.completedDate, "2024-05-14");
  assert.equal(history.latest.odometerUnit, "MI");
  assert.equal(history.tests.length, 3);
  assert.equal(history.tests[1].completedDate, "2023-05-01");
  assert.equal(history.hasOutstandingRecall, "Yes");
  assert.ok(history.advisories.some((item) => /brake disc/i.test(item.text)));
  assert.ok(history.advisories.some((item) => /oil leak/i.test(item.text)));
  assert.ok(history.defects.some((item) => item.type === "MAJOR" && /emissions/i.test(item.text)));

  const fresh = mot.parseMotHistory({
    registration: "LF24AVX",
    make: "RENAULT",
    model: "CLIO",
    motTestDueDate: "2027-06-04",
    hasOutstandingRecall: "Unknown",
  });
  assert.equal(fresh.latest, null);
  assert.equal(fresh.motTestDueDate, "2027-06-04");
  assert.equal(fresh.advisories.length, 0);

  const causes = [
    { title: "Worn brake pads", fix: "Replace pads and inspect discs", kw: ["brake pad"] },
    { title: "Worn suspension arm", fix: "Check the wishbone bush", category: "knocking" },
    { title: "Blocked DPF", fix: "Exhaust emissions and diesel particulate filter", kw: ["dpf"] },
    { title: "Worn tyre", fix: "Replace the tyre" },
    { title: "Battery", fix: "Load test the battery" },
    { title: "Oil leak", fix: "Check the sump and rocker cover" },
    { title: "Thermostat", fix: "Replace the thermostat" },
  ];
  const flagged = mot.flagMotCauses(causes, history);
  const titles = flagged.filter((cause) => cause.motFlag).map((cause) => cause.title);
  assert.deepEqual(titles.sort(), ["Blocked DPF", "Oil leak", "Worn brake pads", "Worn suspension arm", "Worn tyre"].sort());
  assert.equal(flagged.find((cause) => cause.title === "Battery").motFlag, undefined);
  assert.equal(flagged.find((cause) => cause.title === "Thermostat").motFlag, undefined);
  assert.equal(causes[0].motFlag, undefined);
  assert.match(flagged[0].motNote, /brake disc/i);
  assert.equal(mot.advisoryMatchesCause("Nearside Front Tyre worn close to the legal limit", causes[3]), true);
  assert.equal(mot.advisoryMatchesCause("Nearside Front Tyre worn close to the legal limit", causes[4]), false);

  const quiet = mot.createMotService({
    env: {},
    fetch: async () => { throw new Error("DVSA should not be called"); },
  });
  assert.equal(quiet.configured, false);
  assert.deepEqual(await quiet.lookup("AB12CDE"), { available: false });
  assert.equal(mot.dvsaConfig({}).configured, false);
  assert.equal(mot.dvsaConfig({ DVSA_API_KEY: "k", DVSA_CLIENT_ID: "id", DVSA_CLIENT_SECRET: "secret" }).tokenUrl, mot.DEFAULT_TOKEN_URL);
  assert.equal(mot.DEFAULT_SCOPE, "https://tapi.dvsa.gov.uk/.default");
});

test("MOT history caches the OAuth token and the Redis registration entry", async () => {
  let now = 0;
  const calls = [];
  const store = new Map();
  const writes = [];
  const redis = {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async set(key, value, opts) {
      store.set(key, value);
      writes.push({ key, ex: opts && opts.EX });
    },
  };
  const fetchImpl = async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.includes("login.microsoftonline.com")) {
      return { ok: true, status: 200, json: async () => ({ access_token: "tok", expires_in: 3600 }) };
    }
    assert.match(href, /\/registration\/AB12CDE$/);
    return { ok: true, status: 200, json: async () => sampleHistory };
  };
  const service = mot.createMotService({
    fetch: fetchImpl,
    getRedis: () => redis,
    now: () => now,
    env: {
      DVSA_API_KEY: "key",
      DVSA_CLIENT_ID: "id",
      DVSA_CLIENT_SECRET: "secret",
    },
  });
  const first = await service.lookup("ab12 cde");
  assert.equal(first.available, true);
  assert.equal(first.motHistory.model, "FOCUS");
  assert.equal(calls.length, 2);
  assert.equal(writes[0].key, "mot:v1:AB12CDE");
  assert.equal(writes[0].ex, mot.MOT_TTL_SEC);

  await service.lookup("AB12CDE");
  assert.equal(calls.length, 2);

  store.clear();
  await service.lookup("AB12CDE");
  assert.equal(calls.length, 3);
  assert.equal(calls.filter((href) => href.includes("login.microsoftonline.com")).length, 1);

  now = (3600 - 60) * 1000 + 1;
  store.clear();
  await service.lookup("AB12CDE");
  assert.equal(calls.filter((href) => href.includes("login.microsoftonline.com")).length, 2);

  const missing = mot.createMotService({
    fetch: async (url) => {
      if (String(url).includes("login.microsoftonline.com")) {
        return { ok: true, status: 200, json: async () => ({ access_token: "tok", expires_in: 3600 }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
    getRedis: () => null,
    env: { DVSA_API_KEY: "key", DVSA_CLIENT_ID: "id", DVSA_CLIENT_SECRET: "secret" },
  });
  assert.deepEqual(await missing.lookup("ZZ99ZZZ"), { available: true, motHistory: null });
});

test("the page flags the same MOT topics and renders MOT and tax pills", () => {
  const page = make();
  const samples = [
    "Front brake disc worn",
    "Offside Front Suspension arm pin or bush worn",
    "Exhaust emissions exceed default limit",
    "Nearside Front Tyre worn close to the legal limit",
    "Battery insecure",
    "Oil leak, but not excessive",
    "Thermostat housing leaking coolant",
  ];
  for (const text of samples) {
    assert.deepEqual(Array.from(page.run("askMotTopics")(text)), mot.topicsFor(text), text);
  }
  const html = page.run("askMotStatusHtml")({
    motStatus: "Valid",
    motExpiryDate: "2026-06-01",
    taxStatus: "Untaxed",
    co2Emissions: 121,
    euroStatus: "EURO 6",
  });
  assert.match(html, /MOT valid until 1 Jun 2026/);
  assert.match(html, /mot-pill-ok/);
  assert.match(html, /Tax Untaxed/);
  assert.match(html, /mot-pill-bad/);
  assert.match(html, /CO2 121 g\/km/);
  assert.match(html, /EURO 6/);
  const taxed = page.run("askMotStatusHtml")({
    motStatus: "Valid",
    motExpiryDate: "2027-01-27",
    taxStatus: "Untaxed",
    co2Emissions: 127,
    monthOfFirstRegistration: "2014-06",
    yearOfManufacture: 2014,
    fuelType: "DIESEL",
  });
  assert.match(taxed, /CO2 127 g\/km · £170\/yr tax/);

  const expired = page.run("askMotStatusHtml")({ motStatus: "Not valid", motExpiryDate: "2024-01-02" });
  assert.match(expired, /MOT expired 2 Jan 2024/);
  const causes = page.run("askApplyMotFlags")([
    { title: "Worn brake pads", fix: "Replace the brake pads" },
    { title: "Battery", fix: "Load test the battery" },
  ], mot.parseMotHistory(sampleHistory));
  assert.equal(causes[0].motFlag, true);
  assert.equal(causes[1].motFlag, undefined);
});
