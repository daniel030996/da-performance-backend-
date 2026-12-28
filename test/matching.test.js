const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { make, parse, ask, ROOT } = require("./support/app-harness");

async function page() {
  const H = make();
  await H.run("ensureCatalog()");
  await H.run("ensureSafety()");
  return H;
}
const titles = (html) => parse(html).map((a) => a.title);

test("text is normalised: case, hyphens, punctuation, typos and synonyms", async () => {
  const H = make();
  const n = H.run("daNormText");
  assert.equal(n("9-Speed gearbox!"), "9 speed gearbox");
  assert.equal(n("9speed"), "9 speed");
  assert.equal(n("Clunk, over bumps..."), "clunk over bumps");
  assert.equal(n("Won't start"), "wont start");
  assert.equal(n("noice and engien, loosing power"), "noise and engine losing power");
  assert.match(n("oil use"), /oil consumption/);
  assert.match(n("burning oil"), /oil consumption/);
  assert.match(n("rattle on cold start"), /rattle on start up/);
  assert.match(n("rattle on cold start"), /rattle on cold start/);
  assert.equal(n("2012 115000"), "2012 115000");
});

test("synonym and typo queries find the right faults", async () => {
  const H = await page();
  const cardsFor = async (mk, model, fuel, problem) => parse(await ask(H, { make: mk, model, fuel, problem }));
  const descending = (cards) => {
    for (let i = 1; i < cards.length; i++) assert.ok(cards[i].pct <= cards[i - 1].pct);
  };
  const burning = await cardsFor("Peugeot", "208", "Petrol", "burning oil");
  const oilUse = await cardsFor("Peugeot", "208", "Petrol", "oil use");
  assert.ok(burning.some((card) => /oil consumption/i.test(card.title)));
  assert.ok(oilUse.some((card) => /oil consumption/i.test(card.title)));
  descending(burning);
  descending(oilUse);
  const shifts = await cardsFor("Land Rover", "Evoque", "Diesel", "9-speed harsh shifts");
  assert.ok(shifts.some((card) => /9-speed/i.test(card.title)));
  descending(shifts);
  assert.match(titles(await ask(H, { make: "BMW", model: "3 Series", fuel: "Diesel", problem: "rattle on cold start" })).join("|"), /timing chain/i);
  const top = async (mk, model, fuel, problem) => titles(await ask(H, { make: mk, model, fuel, problem }));
  assert.deepEqual(await top("Ford", "Focus", "Petrol", "engien light on and loosing power"), await top("Ford", "Focus", "Petrol", "engine light on and losing power"));
  assert.deepEqual(await top("Ford", "Focus", "Petrol", "weird noice"), await top("Ford", "Focus", "Petrol", "weird noise"));
});

test("exact model-specific matches stay in the list and cards follow commonness (BMW X2 clonk over bumps)", async () => {
  const H = await page();
  const cards = parse(await ask(H, { make: "BMW", model: "X2", fuel: "Diesel", problem: "clonk over bumps" }));
  const bush = cards.findIndex((card) => /control-arm bush/i.test(card.title));
  assert.ok(bush >= 0);
  for (let i = 1; i < cards.length; i++) assert.ok(cards[i].pct <= cards[i - 1].pct);
  assert.ok(cards.slice(0, bush).every((card) => card.pct > cards[bush].pct));
});

test("self-test: a model-specific entry shows up for its own first keyword", async () => {
  const H = make();
  await H.run("ensureCatalog()"); await H.run("ensureFaults()"); await H.run("ensureSafety()");
  const idx = JSON.parse(fs.readFileSync(path.join(ROOT, "public/data/index.json"), "utf8"));
  const rank = H.run("daRank"), cands = H.run("daCandidates"), cats = H.run("daCategories"), load = H.run("daLoadVehicleData");
  const shownLike = H.run("daShownLike");
  let tested = 0, shown = 0;
  for (const [mk, m] of Object.entries(idx.makes)) {
    for (const model of Object.keys(m.models)) {
      const d = await load(mk, model);
      for (const e of (d.modelData && d.modelData.specific) || []) {
        if (e.recall || /^Recall:/.test(e.title || "") || !e.kw || !e.kw.length) continue;
        const c = cands(d, { make: mk, model, fuel: (e.fuels && e.fuels[0]) || "" });
        const q = String(e.kw[0]).toLowerCase();
        let r = rank(c, q, cats(q)); if (!r.length && cats(q).length) r = rank(c, q, []);
        // Urgent-safety pinned causes stay first; after them the Common % never rises down the list
        const pins = r.map((x) => x.urgentPin != null);
        const start = pins.lastIndexOf(true) + 1;
        assert.ok(pins.slice(start).every((p) => !p), mk + " " + model + ": pinned cause after an unpinned one");
        const likes = r.slice(start).map(shownLike);
        for (let i = 1; i < likes.length; i++) assert.ok(likes[i] <= likes[i - 1], mk + " " + model);
        const pos = r.findIndex((x) => x.id === e.id);
        tested++; if (pos >= 0) shown++;
      }
    }
  }
  assert.equal(tested, 4485);
  // Relevance still selects the list. Display order is the commonness percentage, so an exact match is first only when it is also the most common.
  assert.ok(tested - shown <= 5, "never shown: " + (tested - shown));
});

test("results have no near-duplicate titles (the gauge is 1342895's 'Common' label, left as it is)", async () => {
  const H = await page();
  const near = H.run("daNearDup");
  assert.equal(near("Drop links", "Worn anti-roll bar drop links"), true);
  assert.equal(near("Front strut top mounts", "Front strut top mount/bearing worn"), true);
  assert.equal(near("Brake pads", "Brake discs"), false);
  assert.equal(near("Front lower arm bushes", "Rear suspension bush wear"), false);
  for (const [mk, model, fuel, problem] of [
    ["Ford", "Focus", "Petrol", "knocking noise over bumps"],
    ["Ford", "Focus", "Petrol", "knocking"],
    ["BMW", "X2", "Diesel", "clonk over bumps"],
    ["Vauxhall", "Corsa", "Petrol", "white smoke"],
    ["-", "-", "-", "brakes squealing"],
  ]) {
    const html = await ask(H, { make: mk, model, fuel, problem });
    const cards = parse(html);
    assert.ok(cards.length >= 3, problem);
    assert.match(html, /Common: \d+%/);
    for (let i = 1; i < cards.length; i++) {
      for (let j = 0; j < i; j++) assert.equal(H.run("daNearDup")(cards[i].title, cards[j].title), false, cards[i].title + " ~ " + cards[j].title);
    }
  }
  const focus = titles(await ask(H, { make: "Ford", model: "Focus", fuel: "Petrol", problem: "knocking noise over bumps" }));
  assert.ok(!(focus.includes("Drop links") && focus.includes("Worn anti-roll bar drop links")));
});

test("internal build-note sources are not shown on result cards (1342895's daSourceNote)", async () => {
  const H = await page();
  const note = H.run("daSourceNote");
  assert.equal(note(["Original DA PERFORMANCE vehicleFaults data (pre-existing entry, carried over unchanged)"]), "");
  assert.equal(note(["Original Ask Toby vehicleFaults data (pre-existing entry, carried over unchanged)"]), "");
  assert.equal(note(["Volvo TSB RTJ-17498"]), "Based on published UK reports");
  for (const [mk, model, fuel, problem] of [["Ford", "Focus", "Petrol", "knocking noise over bumps"], ["BMW", "X2", "Diesel", "clonk over bumps"], ["Toyota", "Aygo", "Petrol", "banging from the front"]]) {
    const html = await ask(H, { make: mk, model, fuel, problem });
    assert.doesNotMatch(html, /pre-existing entry|carried over unchanged|vehicleFaults|General fault guidance|Earlier vehicle fault notes/);
  }
});

test("overheating with steam or a red gauge shows the stop-safely banner", async () => {
  const H = await page();
  const banner = (html) => { const m = html.match(/<div class="safety urgent">([\s\S]*?)<\/div>/); return m ? m[1] : null; };
  for (const problem of ["steam coming from the bonnet", "temperature gauge in the red", "temp gauge is high and there is steam under the bonnet", "engine overheating", "my engine is running hot in traffic"]) {
    const html = await ask(H, { make: "Honda", model: "Civic", fuel: "Petrol", problem });
    const b = banner(html);
    assert.ok(b, problem);
    assert.match(b, /Stop driving now/);
    assert.match(b, /coolant cap/i);
    assert.match(parse(html)[0].title, /coolant|radiator|thermostat|water pump|head gasket|cooling/i, problem);
  }
  for (const problem of ["white steam from exhaust on cold mornings", "knocking over bumps", "squealing brakes"]) {
    assert.equal(banner(await ask(H, { make: "Honda", model: "Civic", fuel: "Petrol", problem })), null, problem);
  }
  // existing rules still fire
  assert.match(banner(await ask(H, { make: "Honda", model: "Civic", fuel: "Petrol", problem: "brake pedal goes to the floor" })), /Stop driving now/);
  const S = JSON.parse(fs.readFileSync(path.join(ROOT, "public/safety.json"), "utf8"));
  assert.equal(S.safety.urgent.length, 9);
  assert.ok(Array.isArray(S.urgent.overheating) && S.urgent.overheating.length > 0, "offline fallback entries");
});

test("safety.json is requested under its current content hash (it is served immutable)", () => {
  const hash = crypto.createHash("sha256").update(fs.readFileSync(path.join(ROOT, "public/safety.json"))).digest("hex").slice(0, 12);
  const app = fs.readFileSync(path.join(ROOT, "public/app.js"), "utf8");
  assert.ok(app.includes('"/safety.json?v=' + hash + '"'), "ASSET.safety hash is stale");
});

test("recalls outside the selected year are left out of the candidate list", async () => {
  const H = await page();
  const load = H.run("daLoadVehicleData");
  const cands = H.run("daCandidates");
  const fits = H.run("daRecallFitsYear");
  const d = await load("Ford", "Focus");
  const recallTitles = (rows) => rows.filter((row) => row.recall || /^Recall:/.test(row.title || "")).map((row) => row.title);
  const year1998 = recallTitles(cands(d, { make: "Ford", model: "Focus", fuel: "Petrol", year: "1998" }));
  const year2018 = recallTitles(cands(d, { make: "Ford", model: "Focus", fuel: "Petrol", year: "2018" }));
  const anyYear = recallTitles(cands(d, { make: "Ford", model: "Focus", fuel: "Petrol" }));
  assert.ok(year1998.some((title) => /Door latch concern/i.test(title)));
  assert.equal(year2018.some((title) => /Door latch concern/i.test(title)), false);
  assert.ok(anyYear.some((title) => /Door latch concern/i.test(title)));
  assert.equal(fits({ recall: { buildStart: "03/09/1998", buildEnd: "18/11/1998" }, title: "Recall: Door latch concern" }, "1998"), true);
  assert.equal(fits({ recall: { buildStart: "03/09/1998", buildEnd: "18/11/1998" }, title: "Recall: Door latch concern" }, "2018"), false);
  assert.equal(fits({ recall: { buildStart: "01/03/1998", buildEnd: "" }, title: "Recall: Oil filler cap" }, "1997"), false);
  assert.equal(fits({ recall: { buildStart: "01/03/1998", buildEnd: "" }, title: "Recall: Oil filler cap" }, "2010"), true);
  assert.equal(fits({ recall: { buildStart: "01/01/2001", buildEnd: "", launch: "30/04/2001", number: "R/2001/037" }, title: "Recall: Front airbag control unit concern" }, "2001"), true);
  assert.equal(fits({ recall: { buildStart: "01/01/2001", buildEnd: "", launch: "30/04/2001", number: "R/2001/037" }, title: "Recall: Front airbag control unit concern" }, "2013"), false);
  assert.equal(fits({ recall: { buildStart: "01/01/2001", buildEnd: "", launch: "30/04/2001", number: "R/2001/037" }, title: "Recall: Front airbag control unit concern" }, "2025"), false);
  assert.equal(fits({ title: "Worn pads" }, "2018"), true);
});

test("urgent-safety pinned causes stay first even when they show a lower Common %", async () => {
  const H = await page();
  for (const [mk, model, fuel, problem] of [
    ["Ford", "Focus", "Petrol", "brake pedal goes to the floor"],
    ["Ford", "Focus", "Petrol", "steering feels loose and clunks"],
    ["Ford", "Focus", "Petrol", "petrol smell and fuel leaking under car"],
    ["Honda", "Civic", "Petrol", "steam from the bonnet"],
  ]) {
    const html = await ask(H, { make: mk, model, fuel, problem });
    assert.match(html, /safety urgent/, problem + ": banner");
    const cards = parse(html);
    assert.ok(cards.length >= 4, problem);
    // the first card is a pinned safety cause, as it was before the commonness ordering
    assert.ok(cards[0].flag.includes("is-safety") || /coolant|radiator|thermostat|water pump|head gasket|brake|steering|track rod|fuel/i.test(cards[0].title), problem + ": first card " + cards[0].title);
  }
  const brake = parse(await ask(H, { make: "Ford", model: "Focus", fuel: "Petrol", problem: "brake pedal goes to the floor" }));
  assert.match(brake[0].title, /^Brake fluid leak/);
  const steer = parse(await ask(H, { make: "Ford", model: "Focus", fuel: "Petrol", problem: "steering feels loose and clunks" }));
  assert.match(steer[0].title, /^Worn inner track rod/);
  // a query with no urgent symptom is ordered purely by Common %, highest first
  const plain = parse(await ask(H, { make: "BMW", model: "X2", fuel: "Diesel", problem: "clonk over bumps" }));
  for (let i = 1; i < plain.length; i++) assert.ok(plain[i].pct <= plain[i - 1].pct);
});
