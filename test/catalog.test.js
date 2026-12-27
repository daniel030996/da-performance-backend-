const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { make, ROOT } = require("./support/app-harness");

function loadCatalog() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, "public/catalog.json"), "utf8"));
}

function numericSizes(sizes) {
  return sizes.filter((size) => size !== "Electric").map((size) => Number(size));
}

test("catalog.json lists Corsa 1.6 Petrol and keeps natural numeric engine order", () => {
  const catalog = loadCatalog();
  const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
  const makes = Object.keys(catalog.vehicleData);
  assert.deepEqual(makes, [...makes].sort(collator.compare));
  for (const [make, models] of Object.entries(catalog.vehicleData)) {
    const names = Object.keys(models);
    assert.equal(names.length, new Set(names).size, make);
    assert.deepEqual([...names].sort(collator.compare), [...names].sort(collator.compare), make);
    for (const [model, fuels] of Object.entries(models)) {
      for (const [fuel, sizes] of Object.entries(fuels)) {
        assert.ok(Array.isArray(sizes) && sizes.length, make + " " + model + " " + fuel);
        const nums = numericSizes(sizes);
        assert.deepEqual(nums, [...nums].sort((a, b) => a - b), make + " " + model + " " + fuel);
        if (fuel === "Electric") assert.deepEqual(sizes, ["Electric"]);
      }
    }
  }
  assert.ok(catalog.vehicleData.Vauxhall.Corsa.Petrol.includes("1.6"));
  assert.deepEqual(catalog.vehicleData.BMW["3 Series"].Hybrid, ["2.0"]);
  assert.deepEqual(catalog.vehicleData.Volkswagen.Golf.Hybrid, ["1.4"]);
  assert.deepEqual(catalog.vehicleData.Mercedes["E-Class"].Hybrid, ["2.0"]);
  assert.ok(catalog.vehicleData.Ford.Fiesta.Petrol.includes("1.6"));
  assert.ok(catalog.vehicleData.Ford.Focus.Petrol.includes("2.0"));
  assert.ok(catalog.vehicleData.Ford.Focus.Petrol.includes("2.3"));
  assert.ok(catalog.vehicleData.Volkswagen.Polo.Petrol.includes("2.0"));
  assert.ok(catalog.vehicleData.Honda.Civic.Petrol.includes("2.0"));
  assert.equal(catalog.vehicleData.Audi.TTS.Diesel, undefined);
  assert.deepEqual(
    fs.readFileSync(path.join(ROOT, "public/catalog.json")),
    fs.readFileSync(path.join(ROOT, "mobile/www/catalog.json"))
  );
});

test("DVLA engineCapacity maps to the exact litre size and never a nearby option", async () => {
  const H = make();
  await H.run("ensureCatalog()");
  await H.run("ensureTrims()");
  assert.equal(H.run("ccToLitres")("1598cc"), "1.6");
  assert.equal(H.run("ccToLitres")("1364cc"), "1.4");
  assert.equal(H.run("ccToLitres")("1998cc"), "2.0");
  assert.equal(H.run("ccToLitres")("1968cc"), "2.0");
  assert.equal(H.run("ccToLitres")("999cc"), "1.0");
  assert.equal(H.run("matchEngineSize")(["1.0", "1.4", "1.6"], "1.6"), "1.6");
  assert.equal(H.run("matchEngineSize")(["1.0", "1.5"], "1.6"), "");
  assert.equal(H.run("daFuel")("PETROL"), "Petrol");
  assert.equal(H.run("daFuel")("DIESEL"), "Diesel");
  assert.equal(H.run("daFuel")("HEAVY OIL"), "Diesel");
  assert.equal(H.run("daFuel")("HYBRID ELECTRIC"), "Hybrid");
  assert.equal(H.run("daFuel")("PETROL/ELECTRIC"), "Hybrid");
  assert.equal(H.run("daFuel")("ELECTRICITY"), "Electric");

  const corsaPetrol = H.run("enginesFor")("Vauxhall", "Corsa", "Petrol");
  assert.ok(corsaPetrol.includes("1.6"));
  assert.equal(H.run("matchEngineSize")(corsaPetrol, H.run("ccToLitres")("1598cc")), "1.6");

  H.run("plateHint = { make: 'Vauxhall', fuel: 'Petrol', litres: '1.7' }");
  const withFallback = H.run("enginesFor")("Vauxhall", "Corsa", "Petrol");
  assert.ok(withFallback.includes("1.7"));
  assert.equal(H.run("matchEngineSize")(withFallback, "1.7"), "1.7");
  assert.equal(H.run("matchEngineSize")(["1.6", "1.8"], "1.7"), "");

  H.run("plateHint = { make: 'Vauxhall', fuel: 'Hybrid', litres: '1.2' }");
  assert.ok(H.run("fuelsFor")("Vauxhall", "Corsa").includes("Hybrid"));
});

test("trims.json has no make/model/fuel orphans against catalog.json", () => {
  const catalog = loadCatalog().vehicleData;
  const body = JSON.parse(fs.readFileSync(path.join(ROOT, "public/trims.json"), "utf8"));
  const orphans = [];
  function walk(src, label) {
    for (const [make, models] of Object.entries(src || {})) {
      if (!catalog[make]) { orphans.push(label + " missing make " + make); continue; }
      for (const [model, fuels] of Object.entries(models || {})) {
        if (!catalog[make][model]) { orphans.push(label + " missing model " + make + " " + model); continue; }
        for (const fuel of Object.keys(fuels || {})) {
          if (!catalog[make][model][fuel]) orphans.push(label + " missing fuel " + make + " " + model + " " + fuel);
        }
      }
    }
  }
  walk(body.trims, "trims");
  walk(body.engines, "engines");
  assert.deepEqual(orphans, []);
  assert.deepEqual(
    fs.readFileSync(path.join(ROOT, "public/trims.json")),
    fs.readFileSync(path.join(ROOT, "mobile/www/trims.json"))
  );
});
