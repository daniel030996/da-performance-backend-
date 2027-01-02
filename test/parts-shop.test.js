const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("child_process");
const http = require("http");
const fs = require("fs");
const path = require("path");
const parts = require("../public/parts-shop");
const { make, ask, ROOT } = require("./support/app-harness");

const vehicle = { make: "Ford", model: "Focus", year: "2018", engine: "1.0" };

test("keyword map matches confident replaceable parts and skips vague or excluded text", () => {
  assert.equal(parts.matchPart({ title: "Worn brake pads", fix: "Replace pads on both sides of the axle." }), "brake pads");
  assert.equal(parts.matchPart({ title: "Worn or scored brake discs", fix: "Replace discs and pads together." }), "brake discs");
  assert.equal(parts.matchPart({ title: "Timing belt due or worn", fix: "Replace belt, tensioner, idlers and usually the water pump." }), "timing belt");
  assert.equal(parts.matchPart({ title: "1.0 EcoBoost wet timing belt degradation (pre-Dec 2019)", fix: "Replace the belt." }), "timing belt");
  assert.equal(parts.matchPart({ title: "Water pump failure", fix: "Replace the pump." }), "water pump");
  assert.equal(parts.matchPart({ title: "Thermostat stuck closed or open", fix: "Replace thermostat and gasket." }), "thermostat");
  assert.equal(parts.matchPart({ title: "Failed ignition coil", fix: "Replace." }), "coil pack");
  assert.equal(parts.matchPart({ title: "Worn spark plugs", fix: "Replace with the correct gap and grade." }), "spark plugs");
  assert.equal(parts.matchPart({ title: "Glow plug failure", fix: "Test resistance and replace carefully." }), "glow plugs");
  assert.equal(parts.matchPart({ title: "DPF blocked", fix: "Drive at steady motorway speed or replace if ash-loaded." }), "DPF");
  assert.equal(parts.matchPart({ title: "EGR valve sticking or clogged", fix: "Clean or replace the valve." }), "EGR valve");
  assert.equal(parts.matchPart({ title: "Oxygen (lambda) sensor failure", fix: "Check live data and replace." }), "lambda sensor");
  assert.equal(parts.matchPart({ title: "Dirty or failing MAF sensor", fix: "Clean with MAF cleaner, replace if still out of range." }), "MAF sensor");
  assert.equal(parts.matchPart({ title: "Weak or failed 12V battery", fix: "Load test, charge or replace." }), "battery");
  assert.equal(parts.matchPart({ title: "Battery", fix: "Battery weak or flat. Load test and replace if needed." }), "battery");
  assert.equal(parts.matchPart({ title: "Alternator not charging", fix: "Replace alternator." }), "alternator");
  assert.equal(parts.matchPart({ title: "Starter motor failure", fix: "Replace starter." }), "starter motor");
  assert.equal(parts.matchPart({ title: "Worn clutch", fix: "Replace the clutch kit (and DMF if worn)." }), "clutch kit");
  assert.equal(parts.matchPart({ title: "Dual mass flywheel (DMF) failure", fix: "Replace the DMF." }), "dual mass flywheel");
  assert.equal(parts.matchPart({ title: "Worn wheel bearing", fix: "Replace the bearing or hub." }), "wheel bearing");
  assert.equal(parts.matchPart({ title: "Worn outer CV joint", fix: "Replace the joint or driveshaft." }), "CV joint");
  assert.equal(parts.matchPart({ title: "Worn anti-roll bar drop links", fix: "Replace the drop links." }), "drop link");
  assert.equal(parts.matchPart({ title: "Broken coil spring", fix: "Replace springs in axle pairs." }), "coil spring");
  assert.equal(parts.matchPart({ title: "Worn shock absorbers", fix: "Replace in axle pairs." }), "shock absorber");
  assert.equal(parts.matchPart({ title: "Blown bulb or failed LED unit", fix: "Replace bulb." }), "bulbs");
  assert.equal(parts.matchPart({ title: "Blocked cabin (pollen) filter", fix: "Replace the filter." }), "cabin filter");

  assert.equal(parts.matchPart({ title: "Key fob battery flat", fix: "Replace the coin cell." }), "");
  assert.equal(parts.matchPart({ title: "TPMS sensor battery or fault", fix: "Replace the sensor." }), "");
  assert.equal(parts.matchPart({ title: "High-voltage battery cell or module fault", fix: "Repair or replace modules." }), "");
  assert.equal(parts.matchPart({ title: "PowerShift dual-clutch judder and hesitation", fix: "Specialist diagnosis: clutch pack, seals or TCM." }), "");
  assert.equal(parts.matchPart({ title: "Wiper motor or linkage failure", fix: "Replace the motor or linkage." }), "");
  assert.equal(parts.matchPart({ title: "Scan for codes", fix: "Read fault codes with scanner." }), "");
  assert.equal(parts.matchPart({ title: "Recall: Door latch concern", fix: "Fit quality assured replacement door latches.", recall: { number: "R/1" } }), "");
  assert.equal(parts.matchPart({ title: "SYNC infotainment freezes", fix: "Reset SYNC and apply software updates." }), "");
});

test("search query uses part plus make, model, year and engine size", () => {
  assert.equal(parts.searchQuery("brake pads", vehicle), "brake pads Ford Focus 2018 1.0");
  assert.equal(parts.searchQuery("timing belt", { make: "Ford", model: "Focus", year: "2018", engine: "1.0L" }), "timing belt Ford Focus 2018 1.0");
  assert.equal(parts.searchQuery("water pump", { make: "Ford", model: "Focus" }), "water pump Ford Focus");
});

test("retailer links stay plain when affiliate IDs are unset", () => {
  const cfg = parts.publicConfig({});
  assert.equal(cfg.affiliates.amazonTag, "");
  assert.equal(cfg.affiliates.ebayCampid, "");
  assert.equal(cfg.affiliates.awinId, "");
  assert.equal(cfg.affiliates.awinMids.eurocarparts, "3997");
  assert.equal(cfg.affiliates.awinMids.gsf, "12707");
  const links = parts.retailerLinks("brake pads", vehicle, cfg);
  assert.deepEqual(links.map((row) => row.name), ["Euro Car Parts", "GSF Car Parts", "eBay UK", "Amazon UK"]);
  assert.equal(links[0].url, "https://www.eurocarparts.com/search/brake%20pads%20Ford%20Focus%202018%201.0");
  assert.equal(links[1].url, "https://www.gsfcarparts.com/search?query=brake%20pads%20Ford%20Focus%202018%201.0");
  assert.equal(links[2].url, "https://www.ebay.co.uk/sch/i.html?_nkw=brake%20pads%20Ford%20Focus%202018%201.0");
  assert.equal(links[3].url, "https://www.amazon.co.uk/s?k=brake%20pads%20Ford%20Focus%202018%201.0");
  for (const link of links) {
    assert.doesNotMatch(link.url, /tag=|campid=|awin1\.com|awinaffid=/);
  }
});

test("retailer links add Amazon, eBay and Awin IDs when they are set", () => {
  const cfg = parts.publicConfig({
    AFFILIATE_AMAZON_TAG: "asktoby-21",
    AFFILIATE_EBAY_CAMPID: "5338123456",
    AFFILIATE_AWIN_ID: "123456",
  });
  const links = parts.retailerLinks("timing belt", vehicle, cfg);
  assert.deepEqual(links.map((row) => row.name), ["Euro Car Parts", "GSF Car Parts", "eBay UK", "Amazon UK"]);
  assert.match(links[3].url, /[?&]tag=asktoby-21$/);
  assert.match(links[2].url, /campid=5338123456/);
  assert.match(links[2].url, /mkcid=1/);
  assert.match(links[2].url, /mkrid=710-53481-19255-0/);
  assert.match(links[2].url, /siteid=3/);
  const ecp = new URL(links[0].url);
  assert.equal(ecp.origin + ecp.pathname, "https://www.awin1.com/cread.php");
  assert.equal(ecp.searchParams.get("awinmid"), "3997");
  assert.equal(ecp.searchParams.get("awinaffid"), "123456");
  assert.equal(ecp.searchParams.get("ued"), "https://www.eurocarparts.com/search/timing%20belt%20Ford%20Focus%202018%201.0");
  const gsf = new URL(links[1].url);
  assert.equal(gsf.searchParams.get("awinmid"), "12707");
  assert.equal(gsf.searchParams.get("awinaffid"), "123456");
  assert.equal(gsf.searchParams.get("ued"), "https://www.gsfcarparts.com/search?query=timing%20belt%20Ford%20Focus%202018%201.0");
});

test("Awin merchant ids can be overridden from config", () => {
  const cfg = parts.publicConfig({
    AFFILIATE_AWIN_ID: "123456",
    AFFILIATE_AWIN_ECP_MID: "4001",
    AFFILIATE_AWIN_GSF_MID: "12708",
  });
  const links = parts.retailerLinks("water pump", vehicle, cfg);
  assert.equal(new URL(links[0].url).searchParams.get("awinmid"), "4001");
  assert.equal(new URL(links[1].url).searchParams.get("awinmid"), "12708");
});

test("invalid affiliate IDs are ignored", () => {
  const cfg = parts.publicConfig({
    AFFILIATE_AMAZON_TAG: "bad tag!",
    AFFILIATE_EBAY_CAMPID: "<script>",
    AFFILIATE_AWIN_ID: "abc",
    AFFILIATE_AWIN_ECP_MID: "12.5",
    AFFILIATE_AWIN_GSF_MID: "nope",
  });
  const links = parts.retailerLinks("battery", vehicle, cfg);
  assert.doesNotMatch(links.map((row) => row.url).join(" "), /tag=|campid=|awin1/);
  assert.equal(cfg.affiliates.awinMids.eurocarparts, "3997");
  assert.equal(cfg.affiliates.awinMids.gsf, "12707");
});

test("retailer list is config-driven so another shop can be added", () => {
  const cfg = parts.publicConfig({});
  cfg.retailers.push({
    id: "example",
    name: "Example Parts",
    kind: "plain",
    searchUrl: "https://parts.example/search?q={query}",
  });
  const links = parts.retailerLinks("spark plugs", vehicle, cfg);
  assert.equal(links.length, 5);
  assert.equal(links[4].name, "Example Parts");
  assert.equal(links[4].url, "https://parts.example/search?q=spark%20plugs%20Ford%20Focus%202018%201.0");
});

test("diagnosis results show a Find this part row for worn brake pads", async () => {
  const H = make();
  await H.run("ensureCatalog()");
  await H.run("ensureFaults()");
  await H.run("ensureSafety()");
  H.document.getElementById("year").value = "2018";
  H.document.getElementById("fuel").value = "Petrol";
  H.document.getElementById("engine").value = "1.0";
  H.document.getElementById("make").value = "Ford";
  H.document.getElementById("model").value = "Focus";
  const html = await ask(H, { make: "Ford", model: "Focus", fuel: "Petrol", problem: "squealing brakes", name: "Ford Focus 2018" });
  assert.match(html, /class="parts-heading">Find this part · Ad</);
  assert.doesNotMatch(html, /parts-toggle|parts-chevron|aria-expanded="false"/);
  assert.match(html, /Euro Car Parts/);
  assert.match(html, /GSF Car Parts/);
  assert.match(html, /eBay UK/);
  assert.match(html, /Amazon UK/);
  assert.match(html, /rel="sponsored noopener"/);
  assert.match(html, /target="_blank"/);
  assert.match(html, /Ad: these are paid links\. Ask Toby may earn a small commission if you buy, at no extra cost to you\./);
  assert.match(html, /brake(?:%20|\s)pads(?:%20|\s)Ford(?:%20|\s)Focus(?:%20|\s)2018(?:%20|\s)1\.0/i);
  const ecpAt = html.indexOf("Euro Car Parts");
  const gsfAt = html.indexOf("GSF Car Parts");
  const ebayAt = html.indexOf("eBay UK");
  const amazonAt = html.indexOf("Amazon UK");
  assert.ok(ecpAt < gsfAt && gsfAt < ebayAt && ebayAt < amazonAt);
  const printHtml = H.run("askPrintReportHtml()");
  assert.doesNotMatch(printHtml, /Find this part|amazon\.co\.uk|ebay\.co\.uk|eurocarparts|gsfcarparts|paid links/i);
});

test("privacy page mentions paid retailer links", () => {
  const html = fs.readFileSync(path.join(ROOT, "public/privacy.html"), "utf8");
  assert.match(html, /Advertising and paid links/);
  assert.match(html, /GSF Car Parts/);
  assert.match(html, /Ask Toby may earn a small commission at no extra cost to you/);
});

test("mobile app shell loads the same parts helper", () => {
  assert.equal(
    fs.readFileSync(path.join(ROOT, "public/parts-shop.js"), "utf8"),
    fs.readFileSync(path.join(ROOT, "mobile/www/parts-shop.js"), "utf8")
  );
  assert.match(fs.readFileSync(path.join(ROOT, "mobile/www/index.html"), "utf8"), /parts-shop\.js/);
  assert.match(fs.readFileSync(path.join(ROOT, "mobile/www/pocket.js"), "utf8"), /askPartsRowHtml/);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, "public/app.js"), "utf8"), /parts-toggle|askToggleParts|parts-chevron/);
  assert.match(fs.readFileSync(path.join(ROOT, "public/styles.css"), "utf8"), /\.parts-heading/);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, "public/styles.css"), "utf8"), /\.parts-btn \{[^}]*#FFB340/);
});

const port = 3788;
let child;
function request(method, urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, method, path: urlPath }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end();
  });
}

before(async () => {
  child = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: {
      ...process.env,
      PORT: String(port),
      DVLA_API_KEY: "test-key",
      REDIS_URL: "",
      AFFILIATE_AMAZON_TAG: "asktoby-21",
      AFFILIATE_EBAY_CAMPID: "5338123456",
      AFFILIATE_AWIN_ID: "123456",
    },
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

test("GET /api/config-public exposes only public affiliate tags and retailer templates", async () => {
  const res = await request("GET", "/api/config-public");
  assert.equal(res.status, 200);
  assert.equal(res.headers["cache-control"], "no-store");
  const body = JSON.parse(res.body);
  assert.equal(body.affiliates.amazonTag, "asktoby-21");
  assert.equal(body.affiliates.ebayCampid, "5338123456");
  assert.equal(body.affiliates.awinId, "123456");
  assert.equal(body.affiliates.awinMids.eurocarparts, "3997");
  assert.equal(body.affiliates.awinMids.gsf, "12707");
  assert.deepEqual(body.retailers.map((row) => row.name), ["Euro Car Parts", "GSF Car Parts", "eBay UK", "Amazon UK"]);
  assert.equal(body.disclosure, "Ad: these are paid links. Ask Toby may earn a small commission if you buy, at no extra cost to you.");
  assert.doesNotMatch(res.body, /DVLA_API_KEY|OWNER_PASSWORD|LOG_READ_TOKEN/);
});
