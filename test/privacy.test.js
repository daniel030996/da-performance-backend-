const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("child_process");
const http = require("http");
const path = require("path");
const fs = require("fs");
const vm = require("vm");
const { scrub } = require("../scrub");

// Obviously fake plates, postcodes and numbers only.
test("scrub strips plates in every spacing and the older formats", () => {
  for (const plate of ["AB12CDE", "AB12 CDE", "AB 12 CDE", "AB-12-CDE", "ab12 cde", "A123 BCD", "ABC 123D"]) {
    assert.equal(scrub("knocking from " + plate + " when cold", 500), "knocking from [reg] when cold", plate);
  }
  assert.equal(scrub("XY99 ZZZ and AB12CDE", 500), "[reg] and [reg]");
});

test("scrub strips NI numbers, postcodes, VINs, emails and phone numbers", () => {
  assert.equal(scrub("my NI is ZZ 12 34 56 C ok", 500), "my NI is [ni] ok");
  assert.equal(scrub("zz123456c", 500), "[ni]");
  assert.equal(scrub("garage at AB1 2CD", 500), "garage at [postcode]");
  assert.equal(scrub("AB12 3CD and M1 1AA and SW1A 1AA", 500), "[postcode] and [postcode] and [postcode]");
  assert.equal(scrub("VIN WAUZZZ8V0JA123456 on the door", 500), "VIN [vin] on the door");
  assert.equal(scrub("mail me a@b.example please", 500), "mail me [email] please");
  assert.equal(scrub("call 07700 900123 now", 500), "call [number] now");
  assert.equal(scrub("call +44 7700 900123 now", 500), "call [number] now");
  assert.equal(scrub("call 020 7946 0000", 500), "call [number]");
  assert.equal(scrub("card 4111111111111111", 500), "card [number]");
});

test("scrub leaves harmless text alone", () => {
  for (const ok of [
    "2012 115000",
    "2012 Golf with 115000 miles",
    "year 2019 mileage 85000",
    "knocks at 70 mph over bumps",
    "judder at 30 mph",
    "shakes up 60 mph",
    "Mercedes E350 CDI rattles",
    "Audi A4 TDI clonk",
    "P0420 catalyst efficiency",
    "BMW 320d 2.0 N47 timing chain",
    "9 speed gearbox 1.6 TDCi",
    "0 to 60 takes ages",
  ]) assert.equal(scrub(ok, 500), ok, ok);
});

test("scrub keeps its old contract: null for empty, trimmed, length-capped", () => {
  assert.equal(scrub(undefined, 10), null);
  assert.equal(scrub(null, 10), null);
  assert.equal(scrub("   ", 10), null);
  assert.equal(scrub("a\u0000b\n c", 50), "a b c");
  assert.equal(scrub("abcdefghij", 4), "abcd");
});

// ---- log.js: what the page sends ----
function logSandbox(outputHtml, problem) {
  const sent = [];
  const els = {
    problem: { value: problem, textContent: "" },
    "vehicle-name": { textContent: "Ford Focus 2019" },
    reg: { value: "" },
    output: {
      classList: { contains: () => false },
      querySelector(sel) {
        const m = sel === ".fault-title h3" ? outputHtml.match(/<div class="fault-title"><h3>([\s\S]*?)<\/h3>/) : null;
        return m ? { textContent: m[1], firstChild: { nodeType: 3, nodeValue: m[1] } } : null;
      },
      querySelectorAll(sel) { return sel === "article.fault" ? outputHtml.match(/<article class="fault/g) || [] : []; },
    },
    "obd-code": { value: "P0420" },
    "obd-result": {
      innerHTML: "",
      classList: { contains: () => false },
      querySelector(sel) {
        const m = (sel === ".obd-card h3" || sel === "h3") ? this.innerHTML.match(/<h3>([\s\S]*?)<\/h3>/) : null;
        return m ? { textContent: m[1] } : null;
      },
    },
  };
  const sandbox = {
    console,
    location: { hostname: "asktoby.co.uk" },
    document: { getElementById: (id) => els[id] || null },
    fetch: (url, opts) => { sent.push(JSON.parse(opts.body)); return Promise.resolve({}); },
    diagnose: () => {},
    lookupOBD: () => {},
    plateLookup: () => {},
    vehicleData: { Ford: {} },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "public/log.js"), "utf8"), sandbox, { filename: "log.js" });
  return { sandbox, sent, els };
}

const CARDS =
  '<div class="summary"></div><article class="fault is-top"><div class="fault-top"><span class="rank">1</span><div class="fault-title"><h3>Drop links</h3><p class="fine">Most likely</p></div></div></article>' +
  '<article class="fault"><div class="fault-title"><h3>Engine mounts</h3></div></article>';

test("log.js logs the first result title and the result count", () => {
  const { sandbox, sent } = logSandbox(CARDS, "knocking over bumps");
  sandbox.diagnose();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, "diagnosis");
  assert.equal(sent[0].matchedFault, "Drop links");
  assert.equal(sent[0].count, 2);
  assert.equal(sent[0].query, "knocking over bumps");
});

test("log.js strips plates from the typed text before sending", () => {
  for (const [typed, expected] of [
    ["AB12CDE knocking", "[reg] knocking"],
    ["AB12 CDE knocking", "[reg] knocking"],
    ["AB 12 CDE knocking", "[reg] knocking"],
    ["knocking AB-12-CDE when cold", "knocking [reg] when cold"],
    ["A123 BCD knocking", "[reg] knocking"],
    ["knocks at 70 mph", "knocks at 70 mph"],
    ["2012 115000", "2012 115000"],
  ]) {
    const { sandbox, sent } = logSandbox(CARDS, typed);
    sandbox.diagnose();
    assert.equal(sent[0].query, expected, typed);
    assert.ok(!/AB ?-?12 ?-?CDE|A123 BCD/i.test(sent[0].query));
  }
});

test("log.js does not log the automatic re-run after the car details change", () => {
  const { sandbox, sent } = logSandbox(CARDS, "knocking");
  sandbox.diagnose({ refresh: true });
  assert.equal(sent.length, 0);
});

test("log.js sends no count when no result cards are showing, and reads the OBD title", () => {
  const { sandbox, sent, els } = logSandbox('<div class="empty"><p class="empty-title">Nothing</p></div>', "zzz");
  sandbox.diagnose();
  assert.equal(sent[0].count, undefined);
  assert.equal(sent[0].matchedFault, null);
  els["obd-result"].innerHTML = '<div class="obd-card"><p class="kicker">P0420</p><h3>Catalyst efficiency below threshold</h3><p>x</p></div>';
  sandbox.lookupOBD();
  assert.equal(sent[1].type, "obd");
  assert.equal(sent[1].matchedFault, "Catalyst efficiency below threshold");
  assert.equal(sent[1].query, "P0420");
});

// ---- server: /api/log accepts count and scrubs ----
const port = 3766;
const TOKEN = "test-token-not-a-secret";
let child;
function request(method, urlPath, { body, headers } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, method, path: urlPath, headers: headers || {} }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}
before(async () => {
  child = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(port), DVLA_API_KEY: "test-key", REDIS_URL: "", LOG_READ_TOKEN: TOKEN },
    stdio: "ignore",
  });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try { if ((await request("GET", "/health")).status === 200) return; } catch (_) {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not start");
});
after(() => { if (child && !child.killed) child.kill("SIGTERM"); });

test("POST /api/log keeps a whole-number count and scrubs plates, NI numbers and postcodes", async () => {
  const post = (o) => request("POST", "/api/log", { body: JSON.stringify(o), headers: { "Content-Type": "text/plain;charset=UTF-8" } });
  assert.equal((await post({ type: "diagnosis", make: "Ford", model: "Focus", query: "AB 12 CDE knocking, NI ZZ123456C, post AB1 2CD, 2012 115000", matchedFault: "Drop links", count: 8 })).status, 201);
  assert.equal((await post({ type: "diagnosis", make: "Ford", query: "bad count one", count: "8" })).status, 201);
  assert.equal((await post({ type: "diagnosis", make: "Ford", query: "bad count two", count: 9999 })).status, 201);
  assert.equal((await post({ type: "diagnosis", make: "Ford", query: "bad count three", count: 2.5 })).status, 201);
  const res = await request("GET", "/api/log?limit=50", { headers: { Authorization: "Bearer " + TOKEN } });
  assert.equal(res.status, 200);
  const entries = JSON.parse(res.body).entries;
  const first = entries.find((e) => /knocking/.test(e.query));
  assert.equal(first.query, "[reg] knocking, NI [ni], post [postcode], 2012 115000");
  assert.equal(first.matchedFault, "Drop links");
  assert.equal(first.count, 8);
  await post({ type: "obd", make: "Ford", query: "p17bf", matchedFault: "Example code" });
  const again = JSON.parse((await request("GET", "/api/log?limit=50", { headers: { Authorization: "Bearer " + TOKEN } })).body).entries;
  assert.equal(again.find((e) => e.type === "obd").query, "P17BF");
  for (const q of ["bad count one", "bad count two", "bad count three"]) {
    assert.equal(entries.find((e) => e.query === q).count, undefined, q);
  }
});
