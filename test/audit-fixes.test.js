const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const seo = require("../seo");
const mot = require("../mot");
const { make, ROOT } = require("./support/app-harness");

const root = path.join(__dirname, "..");

function page() {
  return make();
}

test("blank recall buildEnd uses the launch year as the upper bound", async () => {
  const H = page();
  await H.run("ensureCatalog()");
  await H.run("ensureFaults()");
  const fits = H.run("daRecallFitsYear");
  const load = H.run("daLoadVehicleData");
  const cands = H.run("daCandidates");
  const recall = {
    title: "Recall: Front airbag control unit concern",
    recall: { buildStart: "01/01/2001", buildEnd: "", launch: "30/04/2001", number: "R/2001/037" },
  };
  assert.equal(fits(recall, "2001"), true);
  assert.equal(fits(recall, "2013"), false);
  assert.equal(fits(recall, "2025"), false);
  assert.equal(fits({ recall: { buildStart: "", buildEnd: "", launch: "11/03/2004" }, title: "Recall: Steering" }, "2013"), false);
  assert.equal(fits({ recall: { buildStart: "", buildEnd: "", launch: "11/03/2004" }, title: "Recall: Steering" }, "2004"), true);

  const d = await load("Vauxhall", "Corsa");
  const titles = (year) => cands(d, { make: "Vauxhall", model: "Corsa", fuel: "Petrol", year }).map((row) => row.title);
  assert.equal(titles("2013").some((title) => /Front airbag control unit concern/i.test(title)), false);
  assert.equal(titles("2025").some((title) => /Front airbag control unit concern/i.test(title)), false);
  assert.ok(titles("2001").some((title) => /Front airbag control unit concern/i.test(title)));
});

test("model-specific faults hide incompatible EV, engine and generation cues", async () => {
  const H = page();
  await H.run("ensureCatalog()");
  await H.run("ensureFaults()");
  const fits = H.run("daFaultFitsVehicle");
  const load = H.run("daLoadVehicleData");
  const cands = H.run("daCandidates");

  assert.equal(fits({ title: "Electric power steering column failure (Corsa D)" }, { fuel: "Petrol", year: "2013", model: "Corsa" }), true);
  assert.equal(fits({ title: "Corsa F Electric (Corsa-e) onboard charger failure" }, { fuel: "Petrol", year: "2013", model: "Corsa", engine: "1.6" }), false);
  assert.equal(fits({ title: "HV battery cooling fault" }, { fuel: "Diesel" }), false);
  assert.equal(fits({ title: "Traction battery software" }, { fuel: "Electric" }), true);
  assert.equal(fits({ title: "Corsa F 1.2 Turbo (PureTech) wet timing belt degradation" }, { fuel: "Petrol", engine: "1.6", year: "2013", model: "Corsa" }), false);
  assert.equal(fits({ title: "Corsa F 1.2 Turbo (PureTech) wet timing belt degradation" }, { fuel: "Petrol", engine: "1.2", year: "2021", model: "Corsa" }), true);
  assert.equal(fits({ title: "2.0 CDTi injector seal leak" }, { fuel: "Diesel", engine: "1.6" }), false);
  assert.equal(fits({ title: "Front strut top mounts and coil springs (Corsa D)" }, { year: "2013", model: "Corsa" }), true);
  assert.equal(fits({ title: "Corsa F rear axle" }, { year: "2013", model: "Corsa" }), false);
  assert.equal(fits({ title: "Worn pads" }, { fuel: "Petrol", year: "2013", engine: "1.6", model: "Corsa" }), true);
  assert.equal(fits({ title: "Corsa F Electric (Corsa-e) onboard charger" }, { fuel: "", year: "", engine: "" }), true);

  const d = await load("Vauxhall", "Corsa");
  const petrol2013 = cands(d, { make: "Vauxhall", model: "Corsa", fuel: "Petrol", year: "2013", engine: "1.6" }).map((row) => row.title);
  assert.equal(petrol2013.some((title) => /Corsa-e|onboard charger/i.test(title)), false);
  assert.equal(petrol2013.some((title) => /1\.2 Turbo \(PureTech\)/i.test(title)), false);
  assert.equal(petrol2013.some((title) => /Corsa F/i.test(title) && !/Corsa D/i.test(title)), false);
  assert.ok(petrol2013.some((title) => /Corsa D/i.test(title)));
  assert.ok(petrol2013.some((title) => /Electric power steering/i.test(title)));
});

test("modern DVLA exempt tax is not labelled historic and hides the VED pill", () => {
  const H = page();
  const htmlFor = H.run("askMotStatusHtml");
  const historic = htmlFor({ yearOfManufacture: 1984, monthOfFirstRegistration: "1984-03", engineCapacity: 1600 });
  assert.match(historic, /Tax Exempt \(Historic\)/);
  assert.doesNotMatch(historic, /\/yr tax/);

  const disabled = htmlFor({
    taxStatus: "Exempt",
    yearOfManufacture: 2018,
    monthOfFirstRegistration: "2018-06",
    fuelType: "PETROL",
    typeApproval: "M1",
    co2Emissions: 120,
  });
  assert.match(disabled, /Tax Exempt/);
  assert.doesNotMatch(disabled, /Tax Exempt \(Historic\)/);
  assert.doesNotMatch(disabled, /\/yr tax/);
  assert.equal(H.run("askVedAnnual")({
    taxStatus: "Exempt",
    yearOfManufacture: 2018,
    monthOfFirstRegistration: "2018-06",
    fuelType: "PETROL",
    typeApproval: "M1",
  }), null);
});

test("plate lookup year is stored and daCurrentVehicle falls back to it", () => {
  const H = page();
  const plan = H.run("platePrefill")({
    make: "VAUXHALL",
    yearOfManufacture: 2013,
    monthOfFirstRegistration: "2013-03",
    fuel: "PETROL",
    engineSize: "1598cc",
  });
  assert.equal(plan.year, "2013");
  H.ctx.window.daVehicle = { make: "Vauxhall", model: "Corsa", fuel: "Petrol", year: "2013", engine: "1.6", source: "plate" };
  H.document.getElementById("year").value = "";
  H.document.getElementById("vehicle-name").textContent = "Vauxhall Corsa 2013";
  const veh = H.run("daCurrentVehicle()");
  assert.equal(veh.year, "2013");
  assert.equal(veh.engine, "1.6");
  H.document.getElementById("year").value = "2014";
  assert.equal(H.run("daCurrentVehicle()").year, "2014");
});

test("print report merges urgent safety into one table and can add workshop details", async () => {
  const H = page();
  const store = {};
  H.ctx.localStorage = {
    getItem(key) { return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null; },
    setItem(key, value) { store[key] = String(value); },
  };
  await H.run("ensureCatalog()");
  await H.run("ensureFaults()");
  await H.run("ensureSafety()");
  H.document.getElementById("year").value = "2013";
  H.document.getElementById("fuel").value = "Petrol";
  H.document.getElementById("engine").value = "1.6";
  H.document.getElementById("problem").value = "brake pedal goes to the floor";
  H.ctx.window.daVehicle = H.run("lookupVehicle")("Vauxhall", "Corsa", "Petrol");
  await H.run("diagnose()");
  let html = H.run("askPrintReportHtml()");
  const urgentBars = html.match(/Urgent Safety Warnings/g) || [];
  assert.equal(urgentBars.length, 1);
  assert.doesNotMatch(html, /print-workshop/);
  assert.match(html, /Technician Name: <span class="print-line"><\/span>/);
  assert.match(H.document.getElementById("output").innerHTML, /Workshop details/);

  H.run("askWorkshopSave")({ shopName: "Toby Motors", telephone: "01234 567890", technician: "Sam", notes: "Courtesy car" });
  html = H.run("askPrintReportHtml()");
  assert.match(html, /print-workshop/);
  assert.match(html, /Shop Name:<\/span> Toby Motors/);
  assert.match(html, /Telephone:<\/span> 01234 567890/);
  assert.match(html, /Technician Name:<\/span> Sam/);
  assert.match(html, /Notes:<\/span> Courtesy car/);
  assert.match(html, /Technician Name: <span class="print-line">Sam<\/span>/);
  assert.equal(store["asktoby-workshop"].includes("Toby Motors"), true);
});

test("print waits for the logo and share prefers Capacitor Share", async () => {
  const H = page();
  let printed = 0;
  H.ctx.window.print = () => { printed += 1; };
  H.ctx.document.querySelector = () => ({
    complete: true,
    naturalWidth: 96,
    decode: async () => {},
    addEventListener() {},
  });
  await H.run("askPrintResults()");
  assert.equal(printed, 1);

  let native = null;
  H.ctx.window.Capacitor = { Plugins: { Share: { share: async (payload) => { native = payload; } } } };
  H.ctx.window.daLastReport = { causes: [{ title: "Worn pads", like: 40, fix: "Replace pads", cost: "£80" }], common: true, generatedAt: new Date().toISOString() };
  await H.run("shareResults()");
  assert.equal(native.title, "Ask Toby");
  assert.match(native.text, /Ask Toby/);

  const sw = fs.readFileSync(path.join(ROOT, "public/sw.js"), "utf8");
  assert.match(sw, /asktoby-shell-v5/);
  assert.match(sw, /\/obd\//);
  assert.match(sw, /ignoreSearch:\s*true/);
  assert.match(sw, /fetchAndStore\(cache, request\)\.catch/);
  assert.match(fs.readFileSync(path.join(ROOT, "mobile/package.json"), "utf8"), /@capacitor\/share/);
  assert.match(fs.readFileSync(path.join(ROOT, "mobile/www/pocket.js"), "utf8"), /Capacitor\.Plugins\.Share|Plugins\.Share/);
  assert.equal(
    fs.readFileSync(path.join(ROOT, "public/app.js"), "utf8"),
    fs.readFileSync(path.join(ROOT, "mobile/www/app.js"), "utf8")
  );
});

test("SEO meta clipping stops on a word boundary and sitemap lastmod stays stable", () => {
  seo.init(path.join(root, "public/data/index.json"));
  const clipped = seo.clipMeta("Common Ford Focus faults, including a very long first fault title that keeps going and a second long fault title that would otherwise be sliced mid-word. Guidance only.");
  assert.ok(clipped.length <= 160);
  assert.match(clipped, /…$/);
  assert.doesNotMatch(clipped, /Ask Toby\. G/);
  assert.doesNotMatch(clipped, /\s[A-Za-z]…$/);
  const first = seo.sitemapXml();
  const second = seo.sitemapXml();
  assert.equal(first, second);
  const lastmod = fs.statSync(path.join(root, "public/data/index.json")).mtime.toISOString().slice(0, 10);
  assert.match(first, new RegExp("<lastmod>" + lastmod + "</lastmod>"));
  const make = seo.renderMake("ford", "/styles.css");
  assert.match(make.html, /property="og:image"/);
  assert.match(make.html, /name="twitter:image"/);
  const model = seo.renderModel("ford", "focus", "/styles.css");
  assert.match(model.html, /BreadcrumbList/);
  assert.match(model.html, /ItemList/);
});

test("MOT memory cache evicts the oldest entries after 500", async () => {
  assert.equal(mot.MOT_MEM_MAX, 500);
  let hits = 0;
  const service = mot.createMotService({
    memMax: 3,
    getRedis: () => null,
    env: { DVSA_API_KEY: "key", DVSA_CLIENT_ID: "id", DVSA_CLIENT_SECRET: "secret" },
    fetch: async (url) => {
      hits += 1;
      if (String(url).includes("login.microsoftonline.com")) {
        return { ok: true, status: 200, json: async () => ({ access_token: "tok", expires_in: 3600 }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          registration: "AB12CDE",
          make: "FORD",
          model: "FOCUS",
          motTests: [{ completedDate: "2024-05-14", testResult: "PASSED", defects: [] }],
        }),
      };
    },
  });
  await service.lookup("AA11AAA");
  await service.lookup("BB22BBB");
  await service.lookup("CC33CCC");
  assert.equal(service.memSize(), 3);
  await service.lookup("DD44DDD");
  assert.equal(service.memSize(), 3);
  const before = hits;
  await service.lookup("AA11AAA");
  assert.equal(hits, before + 1, "oldest registration should have been evicted");
});

test("server caches hot HTML routes and times out stalled DVLA fetches", () => {
  const source = fs.readFileSync(path.join(root, "server.js"), "utf8");
  assert.match(source, /const HOME_HTML = fs\.readFileSync/);
  assert.match(source, /const SW_JS = fs\.readFileSync/);
  assert.match(source, /const PRIVACY_HTML = fs\.readFileSync/);
  assert.match(source, /sendPage\(res, HOME_HTML\)/);
  assert.match(source, /send\(SW_JS\)/);
  assert.match(source, /sendPage\(res, PRIVACY_HTML\)/);
  assert.match(source, /AbortSignal\.timeout/);
  assert.match(source, /Vehicle lookup timed out/);
  assert.match(fs.readFileSync(path.join(root, "mot.js"), "utf8"), /AbortSignal\.timeout/);
});

test("OBD lookup resolves a 7-character suffix to the 5-character code", async () => {
  const H = page();
  const codes = { P2463: { title: "DPF soot", advice: "Check the filter." }, P246309: { title: "Exact suffix code", advice: "Exact." } };
  assert.equal(H.run("askResolveObdCode")(" p2463-09 ", { P2463: codes.P2463 }), "P2463");
  assert.equal(H.run("askResolveObdCode")("P246309", codes), "P246309");
  assert.equal(H.run("askResolveObdCode")("P2463", { P2463: codes.P2463 }), "P2463");
  assert.equal(H.run("askResolveObdCode")("P9999ZZ", { P2463: codes.P2463 }), "");

  H.document.getElementById("obd-code").value = " p246309 ";
  await H.run("lookupOBD()");
  const html = H.document.getElementById("obd-result").innerHTML;
  assert.match(html, /P2463/);
  assert.match(html, /Diesel Particulate Filter|DPF/i);
  assert.doesNotMatch(html, /don’t have P246309/);

  H.document.getElementById("obd-code").value = "P9999ZZ";
  await H.run("lookupOBD()");
  assert.match(H.document.getElementById("obd-result").innerHTML, /don’t have P9999ZZ/);
});

test("share falls back through Capacitor, Web Share, clipboard, copy, and a prompt", async () => {
  const H = page();
  H.ctx.window.daLastReport = { causes: [{ title: "Worn pads", like: 40, fix: "Replace pads", cost: "£80" }], common: true, generatedAt: new Date().toISOString() };
  H.ctx.location.href = "https://asktoby.co.uk/";

  let native = null;
  H.ctx.window.Capacitor = { Plugins: { Share: { share: async (payload) => { native = payload; } } } };
  await H.run("shareResults()");
  assert.equal(native.title, "Ask Toby");
  assert.match(native.text, /Worn pads/);
  assert.equal(native.url, "https://asktoby.co.uk/");

  H.ctx.window.Capacitor = { Plugins: { Share: { share: async () => { throw new Error("plugin failed"); } } } };
  let shared = null;
  H.ctx.navigator = { share: async (payload) => { shared = payload; } };
  await H.run("shareResults()");
  assert.equal(shared.title, "Ask Toby");

  H.ctx.navigator = { share: async () => { const err = new Error("cancelled"); err.name = "AbortError"; throw err; } };
  let clipboardCalls = 0;
  H.ctx.window.isSecureContext = true;
  H.ctx.navigator.clipboard = { writeText: async () => { clipboardCalls += 1; } };
  await H.run("shareResults()");
  assert.equal(clipboardCalls, 0);

  H.ctx.navigator = { share: async () => { throw new Error("share unavailable"); } };
  let copied = "";
  H.ctx.navigator.clipboard = { writeText: async (text) => { copied = text; } };
  await H.run("shareResults()");
  assert.match(copied, /Worn pads/);
  const toast = H.document.getElementById("share-toast");
  assert.equal(toast.hidden, false);
  assert.equal(toast.style.zIndex, "10000");

  H.ctx.window.isSecureContext = false;
  H.ctx.navigator = {};
  let execCopied = false;
  H.ctx.document.execCommand = (cmd) => { execCopied = cmd === "copy"; return true; };
  H.ctx.document.createElement = () => ({
    value: "",
    style: {},
    setAttribute() {},
    focus() {},
    select() {},
    parentNode: null,
  });
  H.ctx.document.body.appendChild = function (node) { this.children.push(node); node.parentNode = this; };
  H.ctx.document.body.removeChild = function (node) { this.children = this.children.filter((n) => n !== node); };
  await H.run("shareResults()");
  assert.equal(execCopied, true);

  H.ctx.document.execCommand = () => false;
  let prompted = "";
  H.ctx.window.prompt = (_label, text) => { prompted = text; };
  H.ctx.document.body.appendChild = undefined;
  await H.run("shareResults()");
  assert.match(prompted, /Worn pads/);
});
