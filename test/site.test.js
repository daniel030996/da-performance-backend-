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
    env: { ...process.env, PORT: String(port), DVLA_API_KEY: "test-key", REDIS_URL: "", LOG_READ_TOKEN: "test-log-token" },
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
  assert.match(html, /src="\/assets\/parts-shop\.[a-f0-9]{10}\.js"/);
  assert.match(html, /src="\/assets\/app\.[a-f0-9]{10}\.js"/);
  assert.match(html, /href="\/assets\/styles\.[a-f0-9]{10}\.css"/);
  assert.match(html, /src="\/assets\/log\.[a-f0-9]{10}\.js"/);
  assert.match(html, /src="\/assets\/pocket-web\.[a-f0-9]{10}\.js"/);
  assert.match(html, /src="\/assets\/owner\.[a-f0-9]{10}\.js"/);
  assert.match(html, /src="\/assets\/web-limit\.[a-f0-9]{10}\.js"/);
  assert.match(html, /rel="manifest"/);
  assert.doesNotMatch(html, /<p data-fold="footer-note"/);
  assert.match(res.headers.link || "", /rel=preload; as=style/);
  assert.match(res.headers.link || "", /rel=preload; as=script/);
  assert.match(res.headers.link || "", /barlow-condensed-700\.woff2/);
  assert.match(html, /id="new-search"[^>]*>New search</);
  assert.doesNotMatch(html, /onclick=/);
  assert.doesNotMatch(html, /wake up/);
  assert.doesNotMatch(html, /const vehicleData/);
  assert.doesNotMatch(html, /P0010/);
  assert.equal(res.headers["cache-control"], "public, max-age=0, s-maxage=300, stale-while-revalidate=600");
  const csp = res.headers["content-security-policy"];
  assert.match(csp, /connect-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /worker-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-eval/);
  assert.doesNotMatch(csp, /unsafe-inline/);
  assert.doesNotMatch(csp, /tailwindcss/);
  assert.match(res.headers["permissions-policy"], /camera=\(\)/);
  assert.match(res.headers["permissions-policy"], /microphone=\(\)/);
  const script = html.match(/src="(\/assets\/app\.[a-f0-9]{10}\.js)"/);
  const js = await request("GET", script[1]);
  assert.equal(js.status, 200);
  assert.match(js.headers["cache-control"], /immutable/);
  assert.ok(js.body.length < fs.statSync(path.join(root, "public/app.js")).size);
  assert.match(js.body.toString("utf8"), /function plateLookup/);
  assert.match(js.body.toString("utf8"), /\/assets\/catalog\.[a-f0-9]{10}\.js/);
  const pocket = html.match(/src="(\/assets\/pocket-web\.[a-f0-9]{10}\.js)"/);
  const pocketJs = await request("GET", pocket[1]);
  assert.equal(pocketJs.status, 200);
  assert.match(pocketJs.headers["cache-control"], /immutable/);
  const pocketSrc = pocketJs.body.toString("utf8");
  assert.match(pocketSrc, /restoreSavedCar/);
  assert.match(pocketSrc, /Show less/);
  assert.match(pocketSrc, /serviceWorker/);
  assert.match(js.body.toString("utf8"), /share-results/);
  const cssHref = html.match(/href="(\/assets\/styles\.[a-f0-9]{10}\.css)"/);
  const css = await request("GET", cssHref[1]);
  assert.equal(css.status, 200);
  assert.match(css.headers["cache-control"], /immutable/);
  assert.match(css.body.toString("utf8"), /--hazard/);
  assert.match(css.body.toString("utf8"), /@media print/);
  const gzip = await request("GET", "/", { headers: { "Accept-Encoding": "gzip" } });
  assert.equal(gzip.headers["content-encoding"], "gzip");
});

test("catalog, safety and P0420 shard are served and cacheable", async () => {
  const catalog = await request("GET", "/catalog.json");
  assert.equal(catalog.status, 200);
  const makes = JSON.parse(catalog.body.toString("utf8")).vehicleData;
  assert.ok(makes.Ford.Focus.Petrol.includes("1.0"));
  assert.match(catalog.headers["cache-control"], /immutable/);
  const home = await request("GET", "/");
  const hashedApp = home.body.toString("utf8").match(/src="(\/assets\/app\.[a-f0-9]{10}\.js)"/);
  const appJs = (await request("GET", hashedApp[1])).body.toString("utf8");
  const hashedCatalog = appJs.match(/\/assets\/catalog\.[a-f0-9]{10}\.js/);
  assert.ok(hashedCatalog, "website app.js should load catalog from a hashed cacheable URL");
  const catalogJs = await request("GET", hashedCatalog[0]);
  assert.equal(catalogJs.status, 200);
  assert.match(catalogJs.headers["content-type"], /json/);
  assert.match(catalogJs.headers["cache-control"], /immutable/);
  assert.deepEqual(JSON.parse(catalogJs.body.toString("utf8")).vehicleData.Ford.Focus.Petrol.includes("1.0"), true);
  const hashedObd = appJs.match(/\/assets\/obd-p04\.[a-f0-9]{10}\.js/);
  assert.ok(hashedObd, "website app.js should load OBD shards from hashed cacheable URLs");
  const obdJs = await request("GET", hashedObd[0]);
  assert.equal(obdJs.status, 200);
  assert.match(obdJs.headers["cache-control"], /immutable/);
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
  const xml = sitemap.body.toString("utf8");
  const lastmod = fs.statSync(path.join(root, "public/data/index.json")).mtime.toISOString().slice(0, 10);
  assert.match(xml, /https:\/\/asktoby\.co\.uk\/privacy/);
  assert.match(xml, new RegExp("<lastmod>" + lastmod + "</lastmod>"));
  const sitemapAgain = await request("GET", "/sitemap.xml");
  assert.equal(sitemapAgain.body.toString("utf8"), xml);
  assert.match(xml, /https:\/\/asktoby\.co\.uk\/faults\/ford</);
  assert.match(xml, /https:\/\/asktoby\.co\.uk\/faults\/ford\/focus/);
  assert.equal(sitemap.headers["cache-control"], "public, max-age=300, s-maxage=3600");
  const sw = await request("GET", "/sw.js");
  assert.equal(sw.status, 200);
  assert.equal(sw.headers["cache-control"], "no-cache");
  const swBody = sw.body.toString("utf8");
  assert.match(swBody, /\/api\//);
  assert.match(swBody, /\/health/);
  assert.match(swBody, /\/assets\//);
  assert.match(swBody, /\/data\//);
  assert.match(swBody, /staleWhileRevalidate|stale-while-revalidate/);
  assert.match(swBody, /\/catalog\.json/);
  assert.match(swBody, /network-only|isApi/);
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
  assert.ok(sandbox.trimsFor("Ford", "Focus", "Petrol", "2.0").includes("ST"));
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
  sandbox.askLoadCatalog({
    Ford: { Focus: { Petrol: ["1.0", "1.6"] } },
    Mercedes: { "A-Class": { Petrol: ["1.3"] } },
    Vauxhall: { Corsa: { Diesel: ["1.6"] } },
  });
  assert.equal(sandbox.formatRegInput("ab12cde"), "AB12 CDE");
  assert.equal(sandbox.formatRegInput("AB12 CDE"), "AB12 CDE");
  assert.equal(sandbox.formatRegInput("A1BCD"), "A1BCD");
  assert.equal(sandbox.ccToLitres("1598cc"), "1.6");
  assert.equal(sandbox.ccToLitres("999cc"), "1.0");
  assert.equal(sandbox.ccToLitres("1968cc"), "2.0");
  assert.equal(sandbox.matchEngineSize(["1.0", "1.6", "2.0"], "1.6"), "1.6");
  assert.equal(sandbox.matchEngineSize(["1.0", "2.0"], "1.6"), "");
  const listed = sandbox.platePrefill({ make: "FORD", year: 2018, fuel: "PETROL", engineSize: "1598cc" });
  assert.equal(listed.fuelListed, "PETROL");
  assert.equal(listed.engineListed, "1598cc");
  assert.equal(sandbox.daResolveMake("ford"), "Ford");
  assert.equal(sandbox.daResolveMake("MERCEDES-BENZ"), "Mercedes");
  assert.equal(sandbox.daResolveMake("Not A Real Make"), null);
  const plan = sandbox.platePrefill({ make: "FORD", year: 2018, fuel: "PETROL", engineSize: "999cc" });
  assert.equal(plan.matched, true);
  assert.equal(plan.make, "Ford");
  assert.equal(plan.year, "2018");
  assert.equal(plan.fuel, "Petrol");
  assert.equal(plan.litres, "1.0");
  const heavy = sandbox.platePrefill({ make: "VAUXHALL", year: 2016, fuel: "HEAVY OIL", engineSize: "1598cc" });
  assert.equal(heavy.fuel, "Diesel");
  assert.equal(heavy.litres, "1.6");
  const missed = sandbox.platePrefill({ make: "NOTAMAKER", year: 2014, fuel: "PETROL", engineSize: "1400cc" });
  assert.equal(missed.matched, false);
  assert.equal(missed.make, "");
  assert.equal(sandbox.daSourceNote(["Original Ask Toby vehicleFaults data (pre-existing entry, carried over unchanged)"]), "");
  assert.equal(sandbox.daSourceNote(["Original DA PERFORMANCE vehicleFaults data (pre-existing entry, carried over unchanged)"]), "");
  assert.equal(sandbox.daSourceNote(["Volvo TSB RTJ-17498"]), "Based on published UK reports");
  assert.match(appSource(), /Common: /);
  assert.doesNotMatch(appSource(), /percent match/);
  assert.doesNotMatch(appSource(), /free server/);
});

function appSource() {
  return fs.readFileSync(path.join(root, "public/app.js"), "utf8");
}

function trimNameProblem(name) {
  if (typeof name !== "string") return "not a string";
  const trimmed = name.trim();
  if (!trimmed) return "empty";
  if (trimmed.length > 30) return "over 30 characters";
  if (/[.!?;:]/.test(trimmed)) return "sentence fragment";
  const words = trimmed.split(/\s+/);
  if (words.length >= 4 && /\b(was|were|which|available|featuring|includes|the|this|that|from|with)\b/i.test(trimmed)) {
    return "sentence fragment";
  }
  // A digits-only code is a word made only of digits (51, 1234), not a single Kia grade digit and not a mixed name such as ST-2 or 128ti.
  if (words.some((token) => /^\d{2,}$/.test(token))) return "digits-only code";
  // Registration-code fragments are uppercase plate shapes. Mixed trim names keep a lowercase letter or a hyphen.
  const compact = trimmed.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  const plateFragment = /^[A-Z]{2}\d{2}[A-Z]{3}$/.test(compact) || /^[A-Z]{2}\d{2,3}$/.test(compact);
  if (plateFragment && !/[a-z]/.test(trimmed) && !/-/.test(trimmed)) return "digits-only code";
  return null;
}

test("trim names are real labels, not codes or sentence scraps", () => {
  assert.equal(trimNameProblem("Titanium"), null);
  assert.equal(trimNameProblem("ST-Line X"), null);
  assert.equal(trimNameProblem("ST-2"), null);
  assert.equal(trimNameProblem("128ti"), null);
  assert.equal(trimNameProblem("M135i"), null);
  assert.equal(trimNameProblem("2"), null);
  assert.equal(trimNameProblem("YES"), null);
  assert.ok(trimNameProblem("1234"));
  assert.ok(trimNameProblem("51"));
  assert.ok(trimNameProblem("AB12 CDE"));
  assert.ok(trimNameProblem("BD51"));
  assert.ok(trimNameProblem("BD51SMR"));
  assert.ok(trimNameProblem("the engine was sold with this trim in the UK"));
  assert.ok(trimNameProblem("X".repeat(31)));

  const body = JSON.parse(fs.readFileSync(path.join(root, "public/trims.json"), "utf8"));
  const bad = [];
  function walk(node) {
    if (Array.isArray(node)) {
      node.forEach((name) => {
        const problem = trimNameProblem(name);
        if (problem) bad.push(name + " (" + problem + ")");
      });
      return;
    }
    if (node && typeof node === "object") Object.values(node).forEach(walk);
  }
  walk(body.trims);
  assert.deepEqual(bad, []);

  const app = fs.readFileSync(path.join(root, "public/app.js"), "utf8");
  const prefix = crypto.createHash("sha256").update(fs.readFileSync(path.join(root, "public/trims.json"))).digest("hex").slice(0, 12);
  assert.match(app, new RegExp("trims\\.json\\?v=" + prefix));
  assert.ok(body.trims.Vauxhall.Corsa.Petrol["1.2"].includes("Design"));
  assert.ok(body.trims.Nissan.Qashqai.Petrol["1.3"].includes("Tekna"));
  assert.ok(body.trims.Kia.Sportage.Petrol["1.6"].includes("GT-Line"));
  assert.ok(body.trims.Ford.Puma.Petrol["1.0"].includes("Titanium"));
  assert.deepEqual(body.trims.Ford.Puma.Petrol["1.5"], ["ST"]);
});

function searchControl(className) {
  const classes = new Set(String(className || "").split(/\s+/).filter(Boolean));
  const node = {
    value: "",
    hidden: classes.has("hidden"),
    textContent: "",
    className: className || "",
    options: [],
    attributes: {},
    focused: false,
    scrolled: null,
    appendChild(child) { node.options.push(child); },
    setAttribute(name, value) { node.attributes[name] = value; },
    removeAttribute(name) { delete node.attributes[name]; },
    focus() { node.focused = true; },
    scrollIntoView(opts) { node.scrolled = opts; },
    addEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  node.classList = {
    add(...names) {
      names.forEach((name) => classes.add(name));
      node.className = Array.from(classes).join(" ");
      if (classes.has("hidden")) node.hidden = true;
    },
    remove(...names) {
      names.forEach((name) => classes.delete(name));
      node.className = Array.from(classes).join(" ");
      if (!classes.has("hidden")) node.hidden = false;
    },
    toggle(name, on) {
      const next = on == null ? !classes.has(name) : !!on;
      if (next) classes.add(name);
      else classes.delete(name);
      node.className = Array.from(classes).join(" ");
      node.hidden = classes.has("hidden");
      return next;
    },
    contains(name) { return classes.has(name); },
  };
  let html = "";
  Object.defineProperty(node, "innerHTML", {
    get() { return html; },
    set(value) {
      html = String(value);
      node.options = [];
    },
  });
  Object.defineProperty(node, "selectedIndex", {
    get() {
      const index = node.options.findIndex((option) => option.value === node.value);
      return index < 0 ? 0 : index;
    },
    set(index) {
      if (node.options[index]) node.value = node.options[index].value;
    },
  });
  return node;
}

test("new search resets the form and earlier choices clear what follows", () => {
  const ids = ["year", "make", "model", "fuel", "engine", "trim", "trim-pick", "reg", "problem", "new-search", "vehicle-name", "vehicle-extra", "vehicle-section", "output", "intro", "lookup-status", "result-status", "garage-history", "mode-plate", "mode-manual", "mode-obd", "obd-code"];
  const els = {};
  ids.forEach((id) => { els[id] = searchControl(id === "new-search" || id === "trim-pick" || id === "output" || id === "vehicle-section" ? "hidden" : ""); });
  els["mode-manual"].hidden = true;
  els["mode-manual"].classList.add("hidden");
  els["mode-obd"].hidden = true;
  els["mode-obd"].classList.add("hidden");
  const finder = searchControl("finder");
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
      createElement() { return { value: "", textContent: "" }; },
      getElementById(id) { return els[id] || null; },
      querySelector(sel) {
        if (sel === ".finder") return finder;
        if (sel === ".modes") return { addEventListener() {}, querySelectorAll() { return []; } };
        return null;
      },
      body: { children: [] },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "public/app.js"), "utf8"), sandbox, { filename: "app.js" });
  sandbox.askLoadCatalog({
    Ford: {
      Focus: { Petrol: ["1.0", "1.5"], Diesel: ["1.5"] },
      Fiesta: { Petrol: ["1.0"] },
    },
    Vauxhall: { Corsa: { Petrol: ["1.2"] } },
  }, {
    trims: { Ford: { Focus: { Petrol: { "1.0": ["Titanium", "Zetec"], "1.5": ["ST"] } } } },
    engines: {},
  });

  function values() {
    return {
      year: els.year.value,
      make: els.make.value,
      model: els.model.value,
      fuel: els.fuel.value,
      engine: els.engine.value,
      trim: els.trim.value,
    };
  }
  function showFault() {
    els.output.classList.remove("hidden");
    els.output.innerHTML = "<p>Worn pad</p>";
    els["vehicle-section"].classList.remove("hidden");
    els["vehicle-name"].textContent = "Ford Focus 2019";
    els.intro.classList.add("hidden");
    sandbox.window.daVehicle = { make: "Ford", model: "Focus", fuel: "Petrol", source: "manual" };
  }

  assert.equal(els["new-search"].hidden, true);

  els.year.value = "2019";
  els.make.value = "Ford";
  sandbox.onMakeChange();
  assert.equal(els.year.value, "2019", "Year is the first field and survives a Make change");
  assert.equal(els.model.value, "");
  assert.equal(els.engine.value, "");
  assert.equal(els.trim.value, "");
  assert.equal(els["trim-pick"].hidden, true);
  assert.equal(els["new-search"].hidden, false);
  assert.ok(els.model.options.some((option) => option.value === "Focus"));
  assert.equal(sandbox.window.daVehicle, null);

  els.model.value = "Focus";
  els.year.value = "2019";
  sandbox.onModelChange();
  assert.equal(els.year.value, "2019", "Year survives a Model change");
  assert.equal(els.fuel.value, "");
  assert.equal(els.engine.value, "");
  assert.equal(els.make.value, "Ford");
  assert.equal(els.model.value, "Focus");

  els.year.value = "2019";
  els.fuel.value = "Petrol";
  sandbox.onFuelChange();
  assert.equal(els.engine.value, "");
  assert.deepEqual(els.engine.options.map((option) => option.value).filter(Boolean), ["1.0", "1.5"]);
  assert.equal(els.year.value, "2019");

  els.engine.value = "1.0";
  sandbox.onEngineChange();
  assert.equal(els.trim.value, "");
  assert.equal(els["trim-pick"].hidden, false);
  assert.ok(els.trim.options.some((option) => option.value === "Titanium"));

  els.trim.value = "Titanium";
  showFault();
  sandbox.onTrimChange();
  assert.deepEqual(values(), { year: "2019", make: "Ford", model: "Focus", fuel: "Petrol", engine: "1.0", trim: "Titanium" });
  // Trim only refines the car: the car and its results stay, with the new detail shown
  assert.equal(els.output.classList.contains("hidden"), false);
  assert.equal(els.output.innerHTML, "<p>Worn pad</p>");
  assert.equal(els["vehicle-name"].textContent, "Ford Focus 2019");
  assert.equal(els["vehicle-extra"].textContent, "Petrol · 1.0L · Titanium");
  assert.equal(els.intro.classList.contains("hidden"), true);
  assert.equal(sandbox.window.daVehicle.make, "Ford");
  assert.equal(sandbox.window.daVehicle.model, "Focus");
  assert.equal(sandbox.window.daVehicle.fuel, "Petrol");
  assert.equal(sandbox.window.daVehicle.source, "manual");

  showFault();
  const engineSizes = els.engine.options.map((option) => option.value);
  els.year.value = "2018";
  sandbox.onYearChange();
  assert.equal(els.year.value, "2018");
  assert.equal(els["vehicle-name"].textContent, "Ford Focus 2018");
  assert.equal(els["vehicle-section"].classList.contains("hidden"), false);
  assert.equal(els.output.classList.contains("hidden"), false);
  assert.equal(els.engine.value, "");
  assert.deepEqual(els.engine.options.map((option) => option.value), engineSizes);
  assert.equal(els.fuel.value, "Petrol");
  assert.equal(els.make.value, "Ford");
  assert.equal(els.model.value, "Focus");
  assert.equal(els["trim-pick"].hidden, true);

  els.engine.value = "1.0";
  els.trim.value = "Titanium";
  showFault();
  els.engine.value = "1.5";
  sandbox.onEngineChange();
  assert.equal(els.trim.value, "");
  assert.ok(els.trim.options.some((option) => option.value === "ST"));
  assert.equal(els.output.classList.contains("hidden"), false);
  assert.equal(els["vehicle-extra"].textContent, "Petrol · 1.5L");

  // With a problem typed and results showing, changing fuel / engine / trim / year re-runs the search quietly
  const reruns = [];
  sandbox.diagnose = (opts) => { reruns.push(opts); };
  els.problem.value = "knocking over bumps";
  els.engine.value = "1.0";
  sandbox.onEngineChange();
  els.trim.value = "Titanium";
  sandbox.onTrimChange();
  els.year.value = "2017";
  sandbox.onYearChange();
  els.fuel.value = "Petrol";
  sandbox.onFuelChange();
  assert.equal(reruns.length, 4);
  assert.ok(reruns.every((opts) => opts && opts.refresh === true));
  // ...but not when the results are hidden, or when no problem has been typed
  reruns.length = 0;
  els.output.classList.add("hidden");
  sandbox.onTrimChange();
  els.output.classList.remove("hidden");
  els.problem.value = "";
  sandbox.onTrimChange();
  assert.equal(reruns.length, 0);
  // A car that came from a plate lookup is still cleared as before
  sandbox.window.daVehicle = { make: "Ford", model: "Focus", fuel: "Petrol", source: "plate" };
  els.problem.value = "knocking";
  sandbox.onTrimChange();
  assert.equal(sandbox.window.daVehicle, null);
  assert.equal(els.output.hidden, true);
  els.problem.value = "";
  els.year.value = "2018";

  els.engine.value = "1.0";
  els.fuel.value = "Petrol";
  sandbox.onFuelChange();
  assert.equal(els.engine.value, "");
  assert.equal(els.year.value, "2018");

  showFault();
  els.model.value = "Fiesta";
  sandbox.onModelChange();
  assert.equal(els.year.value, "2018");
  assert.equal(els.make.value, "Ford");
  assert.equal(els.model.value, "Fiesta");
  assert.equal(els.fuel.value, "Petrol");
  assert.equal(els.engine.value, "1.0");
  assert.equal(els["trim-pick"].hidden, true);
  assert.equal(sandbox.window.daVehicle, null);

  els.year.value = "2020";
  els.trim.value = "Design";
  showFault();
  els.make.value = "Vauxhall";
  sandbox.onMakeChange();
  assert.deepEqual(values(), { year: "2020", make: "Vauxhall", model: "", fuel: "", engine: "", trim: "" });
  assert.equal(els.output.hidden, true);
  assert.ok(els.model.options.some((option) => option.value === "Corsa"));
  assert.equal(els.model.options.some((option) => option.value === "Focus"), false);

  els.model.value = "Corsa";
  els.year.value = "2020";
  els.fuel.value = "Petrol";
  els.engine.value = "1.2";
  els.reg.value = "AB12 CDE";
  els.reg.attributes["aria-invalid"] = "true";
  els.problem.value = "Knocking";
  els["garage-history"].classList.remove("hidden");
  els["garage-history"].innerHTML = "<p>old</p>";
  showFault();
  sandbox.newSearch();
  assert.deepEqual(values(), { year: "", make: "", model: "", fuel: "", engine: "", trim: "" });
  assert.equal(els.reg.value, "");
  assert.equal(els.reg.attributes["aria-invalid"], undefined);
  assert.equal(els.problem.value, "");
  assert.equal(els["vehicle-name"].textContent, "");
  assert.equal(els.output.innerHTML, "");
  assert.equal(els["garage-history"].hidden, true);
  assert.equal(els["new-search"].hidden, true);
  assert.equal(finder.scrolled.block, "start");
  assert.equal(els.reg.focused, true);

  els["mode-plate"].hidden = true;
  els["mode-plate"].classList.add("hidden");
  els["mode-manual"].hidden = false;
  els["mode-manual"].classList.remove("hidden");
  els.make.value = "Ford";
  sandbox.newSearch();
  assert.equal(els.make.value, "");
  assert.equal(els.year.focused, true);
});

test("plate lookup explains a DVLA fuel or engine that is not in the list", () => {
  const ids = ["year", "make", "model", "fuel", "engine", "lookup-status"];
  const els = {};
  ids.forEach((id) => { els[id] = searchControl(""); });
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
      createElement() { return { value: "", textContent: "" }; },
      getElementById(id) { return els[id] || null; },
      querySelector(sel) {
        if (sel === ".modes") return { addEventListener() {}, querySelectorAll() { return []; } };
        return null;
      },
      body: { children: [] },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "public/app.js"), "utf8"), sandbox, { filename: "app.js" });
  sandbox.askLoadCatalog({
    Ford: { Focus: { Petrol: ["1.0", "1.6"], Diesel: ["1.5"] } },
    Tesla: { "Model 3": { Electric: ["Electric"] } },
  });
  vm.runInContext('plateHint = platePrefill({ make: "FORD", year: 2018, fuel: "PETROL", engineSize: "1999cc" })', sandbox);
  els.make.value = "Ford";
  els.model.value = "Focus";
  els.fuel.value = "Petrol";
  els.engine.value = "";
  const engineMsg = sandbox.plateMismatchMessage();
  assert.equal(engineMsg, "");
  assert.ok(sandbox.enginesFor("Ford", "Focus", "Petrol").includes("2.0"));
  assert.equal(sandbox.matchEngineSize(sandbox.enginesFor("Ford", "Focus", "Petrol"), "2.0"), "2.0");
  vm.runInContext('plateHint = platePrefill({ make: "TESLA", year: 2020, fuel: "PETROL", engineSize: "" })', sandbox);
  els.make.value = "Tesla";
  els.model.value = "Model 3";
  els.fuel.value = "";
  const fuelMsg = sandbox.plateMismatchMessage();
  assert.equal(fuelMsg, "");
  assert.ok(sandbox.fuelsFor("Tesla", "Model 3").includes("Petrol"));
  vm.runInContext('plateHint = platePrefill({ make: "FORD", year: 2018, fuel: "PETROL", engineSize: "999cc" })', sandbox);
  els.make.value = "Ford";
  els.model.value = "Focus";
  els.fuel.value = "Petrol";
  assert.equal(sandbox.plateMismatchMessage(), "");
  assert.match(fs.readFileSync(path.join(root, "public/app.js"), "utf8"), /gov\.uk\/check-vehicle-recall/);
  assert.doesNotMatch(fs.readFileSync(path.join(root, "public/app.js"), "utf8"), /await ensureTrims\(\)/);
});

test("fault cards are ordered by commonness, then relevance", async () => {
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

  const titlesOf = (rows) => rows.map((row) => row.title).join("|");
  const tied = sandbox.daOrderByCommon([
    { title: "First tie", like: 40 },
    { title: "Highest", like: 90 },
    { title: "Second tie", like: 40.2 },
  ]);
  assert.equal(titlesOf(tied), "Highest|First tie|Second tie");
  assert.equal(tied.map((row) => sandbox.daShownLike(row)).join(","), "90,40,40");

  const problem = "knocking over bumps";
  const ranked = sandbox.daRank([
    { title: "Rare but specific", like: 15, kw: ["knock", "knock", "knock"], category: "knocking", type: "model-specific" },
    { title: "Everyday knock", like: 70, kw: ["knock"], category: "knocking", type: "general" },
    { title: "Also everyday", like: 70, kw: ["bump"], category: "knocking", type: "general" },
  ], problem, sandbox.daCategories(problem));
  assert.equal(titlesOf(ranked), "Also everyday|Everyday knock|Rare but specific");
  const likes = ranked.map((row) => sandbox.daShownLike(row));
  assert.equal(likes.join(","), "70,70,15");
  for (let i = 1; i < likes.length; i++) assert.ok(likes[i] <= likes[i - 1]);

  const focus = await request("GET", "/faults/ford/focus");
  const shown = [...focus.body.toString("utf8").matchAll(/Common: (\d+)%/g)].map((match) => Number(match[1]));
  assert.ok(shown.length >= 2);
  for (let i = 1; i < shown.length; i++) {
    assert.ok(shown[i] <= shown[i - 1], "SEO percentages should descend: " + shown.join(", "));
  }
});

test("health check", async () => {
  const res = await request("GET", "/health");
  assert.deepEqual(JSON.parse(res.body.toString("utf8")), { ok: true });
});

test("favicon, branded 404, fault pages and the private 404 log", async () => {
  const ico = await request("GET", "/favicon.ico");
  assert.equal(ico.status, 200);
  assert.equal(ico.body.readUInt16LE(0), 0);
  assert.equal(ico.body.readUInt16LE(2), 1);
  assert.ok(ico.body.length > 32);

  const badge = fs.readFileSync(path.join(root, "public/asktoby-badge-header.png"));
  assert.equal(badge.readUInt32BE(16), 126);
  assert.equal(badge.readUInt32BE(20), 126);
  assert.ok(badge.length < 50000, "header badge should be shrunk for 42px display");
  const favicon = fs.readFileSync(path.join(root, "public/favicon.svg"));
  assert.ok(favicon.length < 80000, "favicon.svg should not embed the full 256px PNG");
  assert.equal(favicon.equals(fs.readFileSync(path.join(root, "public/logo.svg"))), true);
  assert.equal(badge.equals(fs.readFileSync(path.join(root, "mobile/www/asktoby-badge-header.png"))), true);

  const missing = await request("GET", "/no-such-page");
  assert.equal(missing.status, 404);
  const missingHtml = missing.body.toString("utf8");
  assert.match(missing.headers["content-type"], /text\/html/);
  assert.match(missingHtml, /That page isn’t here/);
  assert.match(missingHtml, /href="\/"/);
  assert.match(missingHtml, /Ask Toby/);
  assert.doesNotMatch(missingHtml, /Cannot GET/);

  const apiMissing = await request("GET", "/api/no-such");
  assert.equal(apiMissing.status, 404);
  assert.deepEqual(JSON.parse(apiMissing.body.toString("utf8")), { error: "Not found" });
  assert.match(apiMissing.headers["content-type"], /json/);

  const dataMissing = await request("GET", "/data/does-not-exist.json");
  assert.equal(dataMissing.status, 404);
  assert.equal(dataMissing.headers["cache-control"], "no-store");
  assert.deepEqual(JSON.parse(dataMissing.body.toString("utf8")), { error: "Not found" });

  const denied = await request("GET", "/api/not-found");
  assert.equal(denied.status, 401);
  const allowed = await request("GET", "/api/not-found", {
    headers: { Authorization: "Bearer test-log-token" },
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers["cache-control"], "no-store");
  const log = JSON.parse(allowed.body.toString("utf8"));
  assert.equal(log.store, "memory");
  assert.ok(log.entries.some((entry) => entry.path === "/no-such-page" && entry.timestamp && entry.userAgent !== undefined));
  assert.ok(log.entries.every((entry) => !("ip" in entry)));

  const make = await request("GET", "/faults/ford");
  assert.equal(make.status, 200);
  const makeHtml = make.body.toString("utf8");
  assert.match(makeHtml, /<title>Ford common faults — Ask Toby<\/title>/);
  assert.match(makeHtml, /name="description" content="[^"]+Ford/);
  assert.match(makeHtml, /rel="canonical" href="https:\/\/asktoby\.co\.uk\/faults\/ford"/);
  assert.match(makeHtml, /property="og:title"/);
  assert.match(makeHtml, /name="twitter:card"/);
  assert.match(makeHtml, /application\/ld\+json/);
  const makeDesc = (makeHtml.match(/name="description" content="([^"]*)"/) || [])[1] || "";
  assert.ok(makeDesc.length <= 160, "make description should stay within ~160 chars");
  assert.doesNotMatch(makeDesc, /\s[A-Za-z]$/);
  assert.match(makeHtml, /Common: /);
  assert.match(makeHtml, /href="\/faults\/ford\/focus"/);
  assert.match(makeHtml, /href="\/\?make=Ford"/);
  assert.doesNotMatch(makeHtml, /vehicleFaults|carried over|pre-existing entry/);
  assert.ok(makeHtml.length < 80000, "fault page should stay light");

  const model = await request("GET", "/faults/Ford/Focus");
  assert.equal(model.status, 301);
  assert.equal(model.headers.location, "/faults/ford/focus");
  const focus = await request("GET", "/faults/ford/focus");
  assert.equal(focus.status, 200);
  const focusHtml = focus.body.toString("utf8");
  assert.match(focusHtml, /<title>Ford Focus common faults — Ask Toby<\/title>/);
  assert.match(focusHtml, /rel="canonical" href="https:\/\/asktoby\.co\.uk\/faults\/ford\/focus"/);
  assert.match(focusHtml, /property="og:url" content="https:\/\/asktoby\.co\.uk\/faults\/ford\/focus"/);
  assert.match(focusHtml, /"@type":"BreadcrumbList"/);
  assert.match(focusHtml, /"@type":"ItemList"/);
  const focusDesc = (focusHtml.match(/name="description" content="([^"]*)"/) || [])[1] || "";
  assert.ok(focusDesc.length <= 160, "model description should stay within ~160 chars");
  assert.match(focusHtml, /href="\/\?make=Ford&amp;model=Focus"/);
  assert.match(focusHtml, /Common: /);
  assert.doesNotMatch(focusHtml, /vehicleFaults|carried over/);

  const unknownMake = await request("GET", "/faults/not-a-make");
  assert.equal(unknownMake.status, 404);
  assert.match(unknownMake.body.toString("utf8"), /That page isn’t here/);
});
