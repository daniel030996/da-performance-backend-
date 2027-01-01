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

  assert.equal(ved({
    typeApproval: "L3",
    monthOfFirstRegistration: "2019-06",
    yearOfManufacture: 2019,
    fuelType: "PETROL",
  }), null);
  assert.equal(ved({
    typeApproval: "N2",
    monthOfFirstRegistration: "2020-01",
    yearOfManufacture: 2020,
    revenueWeight: 7500,
  }), null);
  assert.equal(ved({
    typeApproval: "M2",
    monthOfFirstRegistration: "2018-05",
    yearOfManufacture: 2018,
  }), null);
  assert.equal(ved({
    monthOfFirstRegistration: "2019-03",
    yearOfManufacture: 2019,
    revenueWeight: 4200,
  }), null);
  assert.equal(ved({
    typeApproval: "M1",
    monthOfFirstRegistration: "2018-06",
    yearOfManufacture: 2018,
    fuelType: "PETROL",
  }), 200);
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

  const historic = htmlFor({
    yearOfManufacture: 1984,
    monthOfFirstRegistration: "1984-03",
    engineCapacity: 1600,
  });
  assert.match(historic, /Tax Exempt \(Historic\)/);
  assert.doesNotMatch(historic, /\/yr tax/);

  const exemptStatus = htmlFor({ taxStatus: "Exempt", yearOfManufacture: 2018, monthOfFirstRegistration: "2018-06", fuelType: "PETROL", typeApproval: "M1" });
  assert.match(exemptStatus, /Tax Exempt/);
  assert.doesNotMatch(exemptStatus, /Tax Exempt \(Historic\)/);
  assert.doesNotMatch(exemptStatus, /\/yr tax/);

  const newer = htmlFor({
    monthOfFirstRegistration: "2018-06",
    yearOfManufacture: 2018,
    fuelType: "PETROL",
    typeApproval: "M1",
    co2Emissions: 140,
  });
  assert.match(newer, /£200\/yr tax/);
  assert.match(newer, /\+£440\/yr if list price &gt;£40k \(£50k EV\) for yrs 2–6; Yr 1 varies by CO2/);

  const bike = htmlFor({
    typeApproval: "L3",
    monthOfFirstRegistration: "2019-06",
    yearOfManufacture: 2019,
  });
  assert.doesNotMatch(bike, /£200\/yr tax/);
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
  await H.run("showCommonFaults()");
  let html = H.document.getElementById("output").innerHTML;
  let cards = parse(html);
  assert.ok(cards.length >= 3, "common faults should render cards");
  assert.match(html, /Common faults/);
  assert.match(html, /Vauxhall Astra/);
  assert.match(html, /common faults for this car/);
  assert.match(html, /id="share-results"/);
  assert.match(html, /id="print-results"/);
  assert.equal(gated, 0, "website stays unlimited while the credit gate is off");
  assert.equal(H.document.getElementById("problem").value, "");

  H.ctx.window.daCreditGate = async () => { gated += 1; return true; };
  await H.run("showCommonFaults()");
  html = H.document.getElementById("output").innerHTML;
  cards = parse(html);
  assert.equal(gated, 1, "viewing common faults uses a credit when the gate is enabled");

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
  assert.match(String(H.document.getElementById("symptom-warning").textContent || H.document.getElementById("result-status").textContent), /Tell me what the car is doing/);
  assert.equal(H.document.getElementById("problem")._attrs["aria-invalid"], "true");
  assert.equal(gated, 1, "an empty symptom still does not use a credit");

  H.document.getElementById("problem").value = "knocking over bumps";
  await H.run("diagnose()");
  assert.equal(gated, 2);
  assert.ok(parse(H.document.getElementById("output").innerHTML).length >= 1);
});

test("unresearched models label the fallback list as general common faults", async () => {
  const H = page();
  await H.run("ensureCatalog()");
  await H.run("ensureFaults()");
  await H.run("ensureSafety()");
  H.document.getElementById("vehicle-section").classList.remove("hidden");
  H.document.getElementById("vehicle-name").textContent = "Ferrari Amalfi 2025";
  H.document.getElementById("year").value = "2025";
  H.document.getElementById("fuel").value = "Petrol";
  H.ctx.window.daVehicle = H.run("lookupVehicle")("Ferrari", "Amalfi", "Petrol");
  await H.run("showCommonFaults()");
  const html = H.document.getElementById("output").innerHTML;
  assert.match(html, /General common faults \(model-specific research not yet available for this car\)/);
  assert.doesNotMatch(html, /· common faults for this car/);
});

test("a manual saved car can be restored into the pickers and THE CAR card", async () => {
  const H = page();
  await H.run("ensureCatalog()");
  H.document.getElementById("vehicle-section").classList.add("hidden");
  const ok = await H.run("restoreSavedCar")({
    name: "Vauxhall Astra 2014",
    extra: "Diesel · 1.6L",
    reg: "",
    make: "Vauxhall",
    model: "Astra",
    year: "2014",
    fuel: "Diesel",
    engine: "1.6",
  });
  assert.equal(ok, true);
  assert.equal(H.document.getElementById("make").value, "Vauxhall");
  assert.equal(H.document.getElementById("model").value, "Astra");
  assert.equal(H.document.getElementById("year").value, "2014");
  assert.equal(H.document.getElementById("fuel").value, "Diesel");
  assert.equal(H.document.getElementById("engine").value, "1.6");
  assert.match(H.document.getElementById("vehicle-name").textContent, /Vauxhall Astra 2014/);
  assert.equal(H.document.getElementById("vehicle-section").classList.contains("hidden"), false);
  assert.equal(H.document.getElementById("common-faults-btn").hidden, false);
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
