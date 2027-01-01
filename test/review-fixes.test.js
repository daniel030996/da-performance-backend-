const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { make, ask, ROOT } = require("./support/app-harness");

test("month-qualified year cues hide a 2022 Focus wet belt and keep a 2018 car", async () => {
  const H = make();
  const cues = H.run("daFaultYearCues")("1.0 EcoBoost wet timing belt degradation (pre-Dec 2019) 1.0 EcoBoost petrol built before December 2019");
  assert.ok(cues.some((cue) => cue.end === 2019 && cue.endMonth === 11));
  const fits = H.run("daFaultFitsVehicle");
  const fault = {
    title: "1.0 EcoBoost wet timing belt degradation (pre-Dec 2019)",
    applies: "1.0 EcoBoost petrol built before December 2019 (later engines use a chain)",
    fix: "Replace the belt.",
  };
  assert.equal(fits(fault, { fuel: "Petrol", engine: "1.0", year: "2022", model: "Focus" }), false);
  assert.equal(fits(fault, { fuel: "Petrol", engine: "1.0", year: "2018", model: "Focus" }), true);
  assert.equal(fits(fault, { fuel: "Petrol", engine: "1.0", year: "2019", month: 11, model: "Focus" }), true);
  assert.equal(fits(fault, { fuel: "Petrol", engine: "1.0", year: "2019", month: 12, model: "Focus" }), false);
  assert.equal(fits({ title: "Later coil pack", applies: "from Mar 2018" }, { year: "2017" }), false);
  assert.equal(fits({ title: "Later coil pack", applies: "from Mar 2018" }, { year: "2018" }), true);

  await H.run("ensureCatalog()");
  await H.run("ensureFaults()");
  const load = H.run("daLoadVehicleData");
  const cands = H.run("daCandidates");
  const d = await load("Ford", "Focus");
  const year2022 = cands(d, { make: "Ford", model: "Focus", fuel: "Petrol", year: "2022", engine: "1.0" }).map((row) => row.title);
  const year2018 = cands(d, { make: "Ford", model: "Focus", fuel: "Petrol", year: "2018", engine: "1.0" }).map((row) => row.title);
  assert.equal(year2022.some((title) => /wet timing belt/i.test(title)), false);
  assert.ok(year2018.some((title) => /wet timing belt/i.test(title)));
});

test("year and engine matching ignore fix notes and charger decimals", () => {
  const H = make();
  const fits = H.run("daFaultFitsVehicle");
  const sizes = H.run("daFaultEngineSizes");
  assert.equal(sizes("verify AC charging at 3.7/7.4 kW").join(","), "");
  assert.equal(sizes("1.2/1.4 petrol timing chain").join(","), "1.2,1.4");
  const charger = {
    title: "Plug-in Hybrid (PHEV) onboard charger failure and EV-mode lockout",
    applies: "Citroen C5 Aircross Plug-in Hybrid 225 (2020–present)",
    fix: "Check 12V auxiliary battery and verify AC charging at 3.7/7.4 kW.",
  };
  assert.equal(fits(charger, { fuel: "Hybrid", year: "2022", engine: "1.6", model: "C5 Aircross" }), true);
  const titleEngine = {
    title: "2.0 CDTi injector seal leak",
    applies: "",
    fix: "Also inspect a 1.6 diesel if the same seal is used.",
  };
  assert.equal(fits(titleEngine, { fuel: "Diesel", engine: "1.6", year: "2016" }), false);
  assert.equal(fits(titleEngine, { fuel: "Diesel", engine: "2.0", year: "2016" }), true);
});

test("generation years cover BMW 3 Series, Qashqai, Mini Hatch, A3, 208 and Clio", () => {
  const H = make();
  const fits = H.run("daFaultFitsVehicle");
  assert.equal(fits({ title: "Electric water pump", applies: "E90/F30 N52 petrol models" }, { model: "3 Series", year: "2018" }), true);
  assert.equal(fits({ title: "Electric water pump", applies: "E90/F30 N52 petrol models" }, { model: "3 Series", year: "2022" }), false);
  assert.equal(fits({ title: "Thermostat housing", applies: "Nissan Qashqai J11 facelift (2018–2021)" }, { model: "Qashqai", year: "2019" }), true);
  assert.equal(fits({ title: "Thermostat housing", applies: "Nissan Qashqai J11 facelift (2018–2021)" }, { model: "Qashqai", year: "2010" }), false);
  assert.equal(fits({ title: "R56 carbon coking", applies: "Mini Hatch R56 1.6 petrol (2006–2013)" }, { model: "Hatch", year: "2010" }), true);
  assert.equal(fits({ title: "R56 carbon coking", applies: "Mini Hatch R56 1.6 petrol (2006–2013)" }, { model: "Hatch", year: "2018" }), false);
  assert.equal(fits({ title: "Heater matrix", applies: "Audi A3 8V (2013–2020)" }, { model: "A3", year: "2016" }), true);
  assert.equal(fits({ title: "Heater matrix", applies: "Audi A3 8V (2013–2020)" }, { model: "A3", year: "2008" }), false);
  assert.equal(fits({ title: "Jerky ETG robotised gearbox (Mk1)", applies: "Mk1 with ETG automated manual" }, { model: "208", year: "2015" }), true);
  assert.equal(fits({ title: "Jerky ETG robotised gearbox (Mk1)", applies: "Mk1 with ETG automated manual" }, { model: "208", year: "2022" }), false);
  assert.equal(fits({ title: "Mk4 keycard glitches", applies: "Mk4" }, { model: "Clio", year: "2016" }), true);
  assert.equal(fits({ title: "Mk4 keycard glitches", applies: "Mk4" }, { model: "Clio", year: "2022" }), false);
});

test("empty symptom submit shows an accessible warning", async () => {
  const H = make();
  H.document.getElementById("problem").value = "";
  await H.run("diagnose()");
  assert.equal(H.document.getElementById("problem")._attrs["aria-invalid"], "true");
  const warn = H.document.getElementById("symptom-warning");
  assert.match(String(warn.textContent || ""), /Tell me what the car is doing/);
});

test("several OBD codes can be parsed and looked up together", async () => {
  const H = make();
  await H.run("ensureSafety()");
  assert.equal(H.run("askParseObdCodes")("p0420, P0300 P0171").join(","), "P0420,P0300,P0171");
  H.document.getElementById("obd-code").value = "P0420, P0300";
  await H.run("lookupOBD()");
  const html = H.document.getElementById("obd-result").innerHTML;
  assert.match(html, /P0420/);
  assert.match(html, /P0300/);
  assert.match(html, /Print \/ Save PDF/);
  assert.match(html, /Workshop details/);
  const report = H.run("askPrintReportHtml()");
  assert.match(report, /Vehicle OBD Code Report/);
  assert.match(report, /P0420/);
  assert.match(report, /P0300/);
});

test("share links carry make, model, year and symptom", async () => {
  const H = make();
  await H.run("ensureCatalog()");
  await H.run("ensureFaults()");
  await H.run("ensureSafety()");
  H.document.getElementById("year").value = "2013";
  H.document.getElementById("make").value = "Vauxhall";
  H.document.getElementById("model").value = "Corsa";
  H.document.getElementById("fuel").value = "Petrol";
  await ask(H, { make: "Vauxhall", model: "Corsa", fuel: "Petrol", problem: "brakes feel spongy", name: "Vauxhall Corsa 2013" });
  const url = H.run("askSharePageUrl()");
  assert.match(url, /make=Vauxhall/);
  assert.match(url, /model=Corsa/);
  assert.match(url, /year=2013/);
  assert.match(url, /q=brakes/);
});

test("fuel-specific symptom chips and unused static sitemap stay out of the shell hash", () => {
  const H = make();
  const chips = H.run("window.askSymptomChips");
  assert.ok(chips("Diesel").some((chip) => /DPF/i.test(chip.label)));
  assert.ok(chips("Diesel").some((chip) => /AdBlue/i.test(chip.label)));
  assert.ok(chips("Petrol").some((chip) => /Misfire/i.test(chip.label)));
  assert.ok(chips("Electric").some((chip) => /Charging/i.test(chip.label)));
  assert.ok(chips("Hybrid").some((chip) => /12V/i.test(chip.label)));
  assert.equal(fs.existsSync(path.join(ROOT, "public/sitemap.xml")), false);
  const server = fs.readFileSync(path.join(ROOT, "server.js"), "utf8");
  assert.doesNotMatch(server, /public\/sitemap\.xml/);
  assert.match(fs.readFileSync(path.join(ROOT, "mobile/www/pocket.js"), "utf8"), /askWorkshopFormHtml/);
  assert.match(fs.readFileSync(path.join(ROOT, "public/pocket-web.js"), "utf8"), /data-garage-remove/);
  assert.match(fs.readFileSync(path.join(ROOT, "mobile/www/pocket.js"), "utf8"), /data-garage-remove/);
});
