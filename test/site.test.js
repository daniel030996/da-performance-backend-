const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("child_process");
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const zlib = require("zlib");
const vm = require("vm");

const root = path.join(__dirname, "..");
const port = 3765;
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

function siteHashLocal() {
  const listed = [
    "public/index.html",
    "public/app.js",
    "public/styles.css",
    "public/log.js",
    "public/privacy.html",
    "public/catalog.json",
    "public/legacy-faults.json",
    "public/safety.json",
    "public/trims.json",
    "public/robots.txt",
    "public/sitemap.xml",
  ];
  const shards = fs
    .readdirSync(path.join(root, "public", "obd"))
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => "public/obd/" + name);
  const files = listed.concat(shards);
  const hash = crypto.createHash("sha256");
  let bytes = 0;
  for (const rel of files) {
    const buf = fs.readFileSync(path.join(root, rel));
    hash.update(rel + "\n");
    hash.update(buf);
    hash.update("\n");
    bytes += buf.length;
  }
  return { sha256: hash.digest("hex"), bytes, files };
}

before(async () => {
  child = spawn(process.execPath, ["server.js"], {
    cwd: root,
    env: { ...process.env, PORT: String(port), DVLA_API_KEY: "test-key", REDIS_URL: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (b) => { log += b; });
  child.stderr.on("data", (b) => { log += b; });
  const deadline = Date.now() + 8000;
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
});

test("app helpers keep same-origin hosts and plate checks", () => {
  const sandbox = {
    console,
    fetch: () => Promise.reject(new Error("offline")),
    requestIdleCallback() {},
    setTimeout,
    clearTimeout,
    location: { hostname: "asktoby.co.uk" },
    window: {},
    document: {
      createElement() {
        return { textContent: "" };
      },
      getElementById() {
        return { appendChild() {}, options: { length: 2 }, innerHTML: "", value: "" };
      },
      querySelector(sel) {
        if (sel === ".modes") return { addEventListener() {}, querySelectorAll() { return []; } };
        return null;
      },
      body: { children: [] },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "public/app.js"), "utf8"), sandbox, { filename: "app.js" });
  assert.equal(sandbox.askApi("/api/vehicle"), "/api/vehicle");
  sandbox.location.hostname = "www.asktoby.co.uk";
  assert.equal(sandbox.askApi("/api/log"), "/api/log");
  sandbox.location.hostname = "da-performance-dvla-api.onrender.com";
  assert.equal(sandbox.askApi("/api/vehicle"), "/api/vehicle");
  sandbox.location.hostname = "localhost";
  assert.equal(sandbox.askApi("/api/vehicle"), "/api/vehicle");
  sandbox.location.hostname = "example.com";
  assert.equal(sandbox.askApi("/api/vehicle"), "https://da-performance-dvla-api.onrender.com/api/vehicle");
  assert.equal(sandbox.isValidUkPlate("AB12CDE"), true);
  assert.equal(sandbox.isValidUkPlate("A1BCD"), true);
  assert.equal(sandbox.isValidUkPlate("NOTAPLATE"), false);
  assert.equal(sandbox.isValidUkPlate("AB12 CDE"), false);
  assert.equal(sandbox.normalisePlate("ab12 cde"), "AB12CDE");
  const log = fs.readFileSync(path.join(root, "public/log.js"), "utf8");
  assert.match(log, /asktoby\.co\.uk/);
  assert.match(log, /www\.asktoby\.co\.uk/);
});

test("home shell is small and points at the split assets", async () => {
  const res = await request("GET", "/");
  assert.equal(res.status, 200);
  const html = res.body.toString("utf8");
  assert.ok(res.body.length < 40000, "index.html should stay a small shell");
  assert.match(html, /rel="canonical" href="https:\/\/asktoby\.co\.uk\/"/);
  assert.match(html, /application\/ld\+json/);
  assert.match(html, /src="\/app\.js"/);
  assert.doesNotMatch(html, /const vehicleData/);
  assert.doesNotMatch(html, /P0010/);
  assert.match(res.headers["content-security-policy"], /connect-src 'self'/);
  const gzip = await request("GET", "/", { headers: { "Accept-Encoding": "gzip" } });
  assert.equal(gzip.headers["content-encoding"], "gzip");
});

test("catalog, safety and P0420 shard are served and cacheable", async () => {
  const catalog = await request("GET", "/catalog.json");
  assert.equal(catalog.status, 200);
  const makes = JSON.parse(catalog.body.toString("utf8")).vehicleData;
  assert.ok(makes.Ford.Focus.Petrol.includes("1.0"));
  assert.match(catalog.headers["cache-control"], /immutable/);
  const trims = await request("GET", "/trims.json");
  assert.equal(trims.status, 200);
  assert.match(trims.headers["cache-control"], /immutable/);
  const trimBody = JSON.parse(trims.body.toString("utf8"));
  assert.ok(trimBody.trims.Ford.Focus.Petrol["1.0"].includes("Titanium"));
  assert.deepEqual(trimBody.engines.Morgan["Plus Four"].Petrol, ["2.0"]);

  const shard = await request("GET", "/obd/P04.json", { headers: { "Accept-Encoding": "gzip" } });
  assert.equal(shard.status, 200);
  assert.equal(shard.headers["content-encoding"], "gzip");
  assert.match(shard.headers["cache-control"], /immutable/);
  const json = JSON.parse(zlib.gunzipSync(shard.body).toString("utf8"));
  assert.match(json.P0420.title, /Catalyst/);
  assert.match(json.P0420.advice, /catalytic converter/i);

  const safety = JSON.parse((await request("GET", "/safety.json")).body.toString("utf8"));
  assert.equal(safety.safety.disclaimer.storage_key, "da-disclaimer-ack-v1");
});

test("site-hash matches the files it names", async () => {
  const res = await request("GET", "/api/site-hash");
  assert.equal(res.status, 200);
  assert.equal(res.headers["cache-control"], "no-store");
  const body = JSON.parse(res.body.toString("utf8"));
  const local = siteHashLocal();
  assert.deepEqual(body.files, local.files);
  assert.equal(body.sha256, local.sha256);
  assert.equal(body.bytes, local.bytes);
  assert.ok(body.files.includes("public/index.html"));
  assert.ok(body.files.includes("public/obd/P04.json"));
  assert.ok(body.files.every((rel) => !rel.startsWith("public/data/")));
});

test("invalid plates are rejected and the minute limit is 10", async () => {
  for (let i = 1; i <= 10; i++) {
    const res = await request("POST", "/api/vehicle", {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ registration: "NOTAPLATE" }),
    });
    assert.equal(res.status, 400, "request " + i);
    const body = JSON.parse(res.body.toString("utf8"));
    assert.match(body.error, /valid UK registration/);
  }
  const limited = await request("POST", "/api/vehicle", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ registration: "NOTAPLATE" }),
  });
  assert.equal(limited.status, 429);
  const body = JSON.parse(limited.body.toString("utf8"));
  assert.equal(body.limit, "minute");
  assert.equal(limited.headers["retry-after"], "60");
});

test("privacy, robots and sitemap", async () => {
  const privacy = await request("GET", "/privacy");
  assert.equal(privacy.status, 200);
  assert.match(privacy.body.toString("utf8"), /What this site keeps/);
  assert.match(privacy.body.toString("utf8"), /rel="canonical" href="https:\/\/asktoby\.co\.uk\/privacy"/);
  const robots = await request("GET", "/robots.txt");
  assert.match(robots.body.toString("utf8"), /Sitemap: https:\/\/asktoby\.co\.uk\/sitemap\.xml/);
  assert.match(robots.body.toString("utf8"), /Disallow: \/api\//);
  const sitemap = await request("GET", "/sitemap.xml");
  assert.match(sitemap.body.toString("utf8"), /https:\/\/asktoby\.co\.uk\/privacy/);
});

test("sorting is natural and trims follow the engine", () => {
  const sandbox = {
    console,
    Intl,
    fetch: () => Promise.reject(new Error("offline")),
    requestIdleCallback() {},
    setTimeout,
    clearTimeout,
    location: { hostname: "asktoby.co.uk" },
    window: {},
    document: {
      createElement() { return { textContent: "" }; },
      getElementById() { return { appendChild() {}, options: { length: 2 }, innerHTML: "", value: "" }; },
      querySelector(sel) {
        if (sel === ".modes") return { addEventListener() {}, querySelectorAll() { return []; } };
        return null;
      },
      body: { children: [] },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "public/app.js"), "utf8"), sandbox, { filename: "app.js" });
  const host = (value) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(host(sandbox.askSort(["Model 10", "Model 3", "model S"])), ["Model 3", "Model 10", "model S"]);
  assert.deepEqual(host(sandbox.askSort(["2.0", "1.0", "Electric", "1.6"], "engine")), ["1.0", "1.6", "2.0", "Electric"]);
  assert.deepEqual(host(sandbox.askSort(["Petrol", "diesel", "Hybrid", "Electric"])), ["diesel", "Electric", "Hybrid", "Petrol"]);
  sandbox.askLoadCatalog({
    Tesla: {
      "Model Y": { Electric: ["Electric"] },
      "Model 3": { Electric: ["Electric"] },
      "Model S": { Electric: ["Electric"] },
      "Model X": { Electric: ["Electric"] },
    },
    Ford: { Focus: { Petrol: ["1.5", "1.0"], Diesel: ["2.0", "1.5"] } },
    Morgan: { "Plus Four": { Petrol: [] }, "Plus 6": { Petrol: [] }, "4/4": { Petrol: [] } },
    BMW: { "3 Series": { Petrol: ["3.0", "2.0"] }, "1 Series": { Petrol: ["2.0", "1.5"] }, M3: { Petrol: ["3.0"] }, X1: { Petrol: ["2.0"] } },
  }, JSON.parse(fs.readFileSync(path.join(root, "public/trims.json"), "utf8")));
  assert.deepEqual(host(sandbox.modelsFor("Tesla")), ["Model 3", "Model S", "Model X", "Model Y"]);
  assert.deepEqual(host(sandbox.modelsFor("BMW")), ["1 Series", "3 Series", "M3", "X1"]);
  assert.deepEqual(host(sandbox.modelsFor("Morgan")), ["4/4", "Plus 6", "Plus Four"]);
  assert.deepEqual(host(sandbox.fuelsFor("Ford", "Focus")), ["Diesel", "Petrol"]);
  assert.deepEqual(host(sandbox.enginesFor("Ford", "Focus", "Petrol")), ["1.0", "1.5"]);
  assert.deepEqual(host(sandbox.enginesFor("Morgan", "Plus Four", "Petrol")), ["2.0"]);
  const focus10 = sandbox.trimsFor("Ford", "Focus", "Petrol", "1.0");
  assert.deepEqual(host(focus10), host(sandbox.askSort(focus10)));
  assert.ok(focus10.includes("Titanium") && focus10.includes("Zetec"));
  assert.equal(focus10.includes("ST"), false);
  assert.equal(host(sandbox.trimsFor("Ford", "Focus", "Petrol", "2.0")).length, 0);
  assert.ok(sandbox.trimsFor("Ford", "Focus", "Diesel", "2.0").includes("ST"));
  assert.ok(sandbox.trimsFor("Volkswagen", "Golf", "Petrol", "2.0").includes("GTI"));
  assert.equal(sandbox.trimsFor("Volkswagen", "Golf", "Petrol", "1.0").includes("GTI"), false);
  assert.deepEqual(host(sandbox.trimsFor("Morgan", "Plus Four", "Petrol", "2.0")), []);
  assert.ok(sandbox.trimsFor("Tesla", "Model 3", "Electric", "Electric").includes("Long Range"));
  const looked = sandbox.lookupVehicle("Ford", "Focus", "Petrol");
  assert.equal(looked.make, "Ford");
  assert.equal(looked.model, "Focus");
  assert.equal(Object.prototype.hasOwnProperty.call(looked, "trim"), false);
  assert.equal(sandbox.engineLabel("1.0"), "1.0L");
  assert.equal(sandbox.engineLabel("Electric"), "Electric");
});

test("health check", async () => {
  const res = await request("GET", "/health");
  assert.deepEqual(JSON.parse(res.body.toString("utf8")), { ok: true });
});
