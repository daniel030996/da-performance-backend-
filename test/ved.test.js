const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { make, parse, ROOT } = require("./support/app-harness");

function page() {
  return make();
}

test("UK VED annual rates follow the GOV.UK 2026/27 tables", () => {
  const ved = page().run("askVedAnnual");

  assert.equal(ved({
    monthOfFirstRegistration: "2018-06",
    yearOfManufacture: 2018,
    fuelType: "PETROL",
    co2Emissions: 140,
  }), 200);
  assert.equal(ved({
    yearOfManufacture: 2019,
    fuelType: "ELECTRICITY",
  }), 200);
  assert.equal(ved({
    monthOfFirstRegistration: "2017-04",
    yearOfManufacture: 2017,
    fuelType: "DIESEL",
  }), 200);

  const bands = [
    [100, 20],
    [110, 20],
    [120, 35],
    [127, 170],
    [140, 200],
    [150, 225],
    [165, 275],
    [175, 325],
    [185, 360],
    [200, 410],
    [225, 445],
    [240, 760],
    [256, 790],
  ];
  for (const [co2, rate] of bands) {
    assert.equal(ved({
      monthOfFirstRegistration: "2014-06",
      yearOfManufacture: 2014,
      co2Emissions: co2,
      fuelType: "DIESEL",
    }), rate, "Band rate for " + co2 + " g/km");
  }

  assert.equal(ved({
    monthOfFirstRegistration: "2005-10",
    yearOfManufacture: 2005,
    co2Emissions: 260,
  }), 445);
  assert.equal(ved({
    yearOfManufacture: 2005,
    co2Emissions: 260,
  }), 445);
  assert.equal(ved({
    monthOfFirstRegistration: "2006-04",
    yearOfManufacture: 2006,
    co2Emissions: 260,
  }), 790);

  assert.equal(ved({
    monthOfFirstRegistration: "1999-08",
    yearOfManufacture: 1999,
    engineCapacity: 1400,
  }), 230);
  assert.equal(ved({
    year: 1998,
    engineSize: "1796cc",
  }), 375);

  assert.equal(ved({
    typeApproval: "N1",
    monthOfFirstRegistration: "2012-05",
    revenueWeight: 2800,
    co2Emissions: 180,
  }), 360);
  assert.equal(ved({
    typeApproval: "n1",
    yearOfManufacture: 2015,
  }), 360);

  assert.equal(ved({ fuelType: "PETROL" }), null);
  assert.equal(ved({
    monthOfFirstRegistration: "2014-06",
    yearOfManufacture: 2014,
  }), null);
  assert.equal(ved({
    yearOfManufacture: 1998,
  }), null);
  assert.equal(ved({
    yearOfManufacture: 1984,
    engineCapacity: 1600,
    monthOfFirstRegistration: "1984-03",
  }), null);
});

test("THE CAR card shows the VED price with CO2 and omits it when fields are missing", () => {
  const htmlFor = page().run("askMotStatusHtml");
  const astra = htmlFor({
    motStatus: "Valid",
    motExpiryDate: "2027-01-27",
    taxStatus: "Untaxed",
    co2Emissions: 127,
    monthOfFirstRegistration: "2014-06",
    yearOfManufacture: 2014,
    fuelType: "DIESEL",
  });
  assert.match(astra, /CO2 127 g\/km · £170\/yr tax/);
  assert.match(astra, /Tax Untaxed/);

  const manual = htmlFor({ co2Emissions: 127 });
  assert.match(manual, /CO2 127 g\/km/);
  assert.doesNotMatch(manual, /\/yr tax/);
});

test("View common faults stays hidden until make and model are known", () => {
  const H = page();
  const btn = H.document.getElementById("common-faults-btn");
  const section = H.document.getElementById("vehicle-section");
  btn.hidden = true;
  btn.classList.add("hidden");
  section.classList.add("hidden");

  H.run("askUpdateCommonFaultsBtn()");
  assert.equal(btn.hidden, true);

  section.classList.remove("hidden");
  H.ctx.window.daVehicle = { make: "Vauxhall", model: "", fuel: "Diesel", source: "plate" };
  H.run("askUpdateCommonFaultsBtn()");
  assert.equal(btn.hidden, true);

  H.ctx.window.daVehicle = { make: "Vauxhall", model: "Astra", fuel: "Diesel", source: "plate" };
  H.run("askUpdateCommonFaultsBtn()");
  assert.equal(btn.hidden, false);
  assert.equal(btn.classList.contains("hidden"), false);

  H.ctx.window.daVehicle = null;
  section.classList.add("hidden");
  H.run("askUpdateCommonFaultsBtn()");
  assert.equal(btn.hidden, true);
});

test("View common faults lists the selected car without a symptom and keeps Ask Toby gated", async () => {
  const H = page();
  await H.run("ensureCatalog()");
  await H.run("ensureFaults()");
  await H.run("ensureSafety()");

  const section = H.document.getElementById("vehicle-section");
  section.classList.remove("hidden");
  H.document.getElementById("vehicle-name").textContent = "Vauxhall Astra 2014";
  H.document.getElementById("year").value = "2014";
  H.document.getElementById("fuel").value = "Diesel";
  H.document.getElementById("problem").value = "";
  H.ctx.window.daVehicle = H.run("lookupVehicle")("Vauxhall", "Astra", "Diesel");
  H.run("askUpdateCommonFaultsBtn()");
  assert.equal(H.document.getElementById("common-faults-btn").hidden, false);

  let gated = 0;
  H.ctx.window.daCreditGate = async () => { gated += 1; return true; };
  await H.run("showCommonFaults()");
  const html = H.document.getElementById("output").innerHTML;
  const cards = parse(html);
  assert.ok(cards.length >= 3, "common faults should render cards");
  assert.match(html, /Common faults/);
  assert.match(html, /Vauxhall Astra/);
  assert.equal(gated, 0, "viewing common faults must not use a search credit");
  assert.equal(H.document.getElementById("problem").value, "");

  const safetyFirst = cards.findIndex((card) => /is-safety/.test(card.flag));
  if (safetyFirst >= 0) {
    const laterSafety = cards.slice(safetyFirst).findIndex((card, i) => i > 0 && /is-safety/.test(card.flag) === false);
    const firstPlain = cards.findIndex((card) => !/is-safety/.test(card.flag));
    if (firstPlain >= 0) {
      assert.ok(cards.slice(0, firstPlain).every((card) => /is-safety/.test(card.flag)));
    }
    void laterSafety;
  }
  const plain = cards.filter((card) => !/is-safety/.test(card.flag));
  for (let i = 1; i < plain.length; i++) assert.ok(plain[i].pct <= plain[i - 1].pct);

  await H.run("diagnose()");
  assert.match(H.document.getElementById("result-status").textContent, /Tell me what the car is doing/);
  assert.equal(gated, 0);

  H.document.getElementById("problem").value = "knocking over bumps";
  await H.run("diagnose()");
  assert.equal(gated, 1);
  assert.ok(parse(H.document.getElementById("output").innerHTML).length >= 1);
});

test("common faults button markup sits between THE CAR card and the symptom box", () => {
  const web = fs.readFileSync(path.join(ROOT, "public/index.html"), "utf8");
  const app = fs.readFileSync(path.join(ROOT, "mobile/www/index.html"), "utf8");
  for (const html of [web, app]) {
    const car = html.indexOf('id="vehicle-section"');
    const btn = html.indexOf('id="common-faults-btn"');
    const symptom = html.indexOf('id="problem"');
    assert.ok(car >= 0 && btn > car && symptom > btn);
    assert.match(html, /View common faults/);
  }
  assert.equal(
    fs.readFileSync(path.join(ROOT, "public/app.js"), "utf8"),
    fs.readFileSync(path.join(ROOT, "mobile/www/app.js"), "utf8")
  );
});
