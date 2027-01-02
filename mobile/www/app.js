/* Ask Toby. Catalog, legacy notes, safety rules and OBD codes load separately so the first paint does not wait on the code list. */
let vehicleData = {};
let specificTrims = {};
let vehicleFaults = { default: { knock_accel: [] } };
let DA_SAFETY = null;
let DA_URGENT_FALLBACK = null;
const DA_DISCLAIMER_KEY = 'da-disclaimer-ack-v1';
const ASSET = {
  catalog: "/catalog.json?v=40c1d53ff7f7",
  faults: "/legacy-faults.json?v=2bf6839cea7d",
  safety: "/safety.json?v=26deedd42534",
  trims: "/trims.json?v=dbaf7cedb73e",
  obd: '/obd/'
};
const OBD_V = "f5e28e1b774f";
const OBD_ASSET = {};
const UK_PLATE_PATTERNS = [
  /^[A-Z]{2}[0-9]{2}[A-Z]{3}$/,
  /^[A-Z][0-9]{1,3}[A-Z]{3}$/,
  /^[A-Z]{3}[0-9]{1,3}[A-Z]$/,
  /^[A-Z]{1,3}[0-9]{1,4}$/,
  /^[0-9]{1,4}[A-Z]{1,3}$/,
  /^[0-9]{3}[DX][0-9]{3}$/,
  /^[A-Z]{2}[0-9]{2}[A-Z]{2}$/
];
function normalisePlate(raw) {
  return String(raw || '').replace(/\s+/g, '').toUpperCase();
}
function isValidUkPlate(registration) {
  if (!/^[A-Z0-9]{2,7}$/.test(registration)) return false;
  return UK_PLATE_PATTERNS.some(function (re) { return re.test(registration); });
}
function formatRegInput(value) {
  const compact = normalisePlate(value).replace(/[^A-Z0-9]/g, '').slice(0, 7);
  if (/^[A-Z]{2}\d{2}[A-Z]{0,3}$/.test(compact) && compact.length > 4) {
    return compact.slice(0, 4) + ' ' + compact.slice(4);
  }
  return compact;
}
function ccToLitres(engineSize) {
  const match = String(engineSize || '').replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
  if (!match) return '';
  const n = Number(match[1]);
  if (!Number.isFinite(n) || n <= 0) return '';
  const litres = n >= 50 ? n / 1000 : n;
  const rounded = Math.round(litres * 10) / 10;
  if (!Number.isFinite(rounded) || rounded <= 0 || rounded > 12) return '';
  return rounded.toFixed(1);
}
function matchEngineSize(options, litres) {
  const target = Number(litres);
  if (!Number.isFinite(target)) return '';
  const want = (Math.round(target * 10) / 10).toFixed(1);
  let found = '';
  (options || []).forEach(function (opt) {
    if (found || /electric/i.test(String(opt))) return;
    const n = parseFloat(opt);
    if (!Number.isFinite(n)) return;
    if ((Math.round(n * 10) / 10).toFixed(1) === want) found = String(opt);
  });
  return found;
}
function plateMakeMatches(make) {
  return !plateHint || !plateHint.make || !make || plateHint.make === make;
}
function platePrefill(data) {
  const rawMake = data && data.make ? String(data.make) : '';
  const make = daResolveMake(rawMake) || '';
  const newest = new Date().getFullYear() + 1;
  const yearFrom = function (raw) {
    const yearNum = Number(raw);
    return Number.isInteger(yearNum) && yearNum >= 1980 && yearNum <= newest ? String(yearNum) : '';
  };
  const monthYear = String((data && data.monthOfFirstRegistration) || '').trim().match(/^(\d{4})/);
  const year = yearFrom(data && data.year) || yearFrom(data && data.yearOfManufacture) || (monthYear ? yearFrom(monthYear[1]) : '');
  let fuelRaw = String(data && data.fuel || '');
  if (/HEAVY\s*OIL/i.test(fuelRaw)) fuelRaw = 'Diesel';
  return {
    make: make,
    rawMake: rawMake,
    year: year,
    fuel: daFuel(fuelRaw),
    litres: ccToLitres(data && data.engineSize),
    matched: !!make,
    fuelListed: String(data && data.fuel || ''),
    engineListed: String(data && data.engineSize || '')
  };
}
function loadJson(url) {
  return fetch(askAsset(url)).then(function (r) {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  });
}
let catalogPromise = null;
function ensureCatalog() {
  if (!catalogPromise) {
    catalogPromise = loadJson(ASSET.catalog).then(function (d) {
      vehicleData = d.vehicleData || {};
      specificTrims = d.specificTrims || {};
    }).catch(function (e) { catalogPromise = null; throw e; });
  }
  return catalogPromise;
}
let faultsPromise = null;
function ensureFaults() {
  if (!faultsPromise) {
    faultsPromise = loadJson(ASSET.faults).then(function (d) {
      vehicleFaults = d || vehicleFaults;
    }).catch(function (e) { faultsPromise = null; throw e; });
  }
  return faultsPromise;
}
let safetyPromise = null;
function ensureSafety() {
  if (DA_SAFETY && DA_URGENT_FALLBACK) return Promise.resolve();
  if (!safetyPromise) {
    safetyPromise = loadJson(ASSET.safety).then(function (d) {
      DA_SAFETY = d.safety || null;
      DA_URGENT_FALLBACK = d.urgent || null;
      daSafetyRules = null;
    }).catch(function (e) { safetyPromise = null; throw e; });
  }
  return safetyPromise;
}
let trimCatalog = null;
let trimsPromise = null;
function ensureTrims() {
  if (trimCatalog) return Promise.resolve(trimCatalog);
  if (!trimsPromise) {
    trimsPromise = loadJson(ASSET.trims).then(function (d) {
      trimCatalog = d || {};
      return trimCatalog;
    }).catch(function (e) { trimsPromise = null; throw e; });
  }
  return trimsPromise;
}
function askCmp(a, b) {
  return new Intl.Collator('en', { numeric: true, sensitivity: 'base' }).compare(String(a == null ? '' : a), String(b == null ? '' : b));
}
function askSort(list, mode) {
  const arr = Array.from(list || []);
  if (mode === 'engine') {
    return arr.sort(function (a, b) {
      const as = String(a), bs = String(b);
      const an = parseFloat(as), bn = parseFloat(bs);
      const aNum = /[0-9]/.test(as) && Number.isFinite(an);
      const bNum = /[0-9]/.test(bs) && Number.isFinite(bn);
      if (aNum && bNum && an !== bn) return an - bn;
      if (aNum !== bNum) return aNum ? -1 : 1;
      return askCmp(as, bs);
    });
  }
  return arr.sort(askCmp);
}
function askUnique(list) {
  const seen = Object.create(null);
  const out = [];
  (list || []).forEach(function (item) {
    const key = String(item == null ? '' : item).trim();
    if (!key || seen[key]) return;
    seen[key] = true;
    out.push(key);
  });
  return out;
}
function modelsFor(make) {
  const base = vehicleData[make] ? Object.keys(vehicleData[make]) : [];
  return askSort(askUnique(base));
}
function fuelsFor(make, model) {
  const base = vehicleData[make] && vehicleData[make][model] ? Object.keys(vehicleData[make][model]) : [];
  const extraEng = trimCatalog && trimCatalog.engines && trimCatalog.engines[make] && trimCatalog.engines[make][model]
    ? Object.keys(trimCatalog.engines[make][model]) : [];
  const extraTrim = trimCatalog && trimCatalog.trims && trimCatalog.trims[make] && trimCatalog.trims[make][model]
    ? Object.keys(trimCatalog.trims[make][model]) : [];
  const list = askSort(askUnique(base.concat(extraEng, extraTrim)));
  if (plateHint && plateHint.fuel && plateMakeMatches(make) && list.indexOf(plateHint.fuel) < 0) {
    return askSort(askUnique(list.concat([plateHint.fuel])));
  }
  return list;
}
function enginesFor(make, model, fuel) {
  const fromCat = vehicleData[make] && vehicleData[make][model] && vehicleData[make][model][fuel]
    ? vehicleData[make][model][fuel] : [];
  const extra = trimCatalog && trimCatalog.engines && trimCatalog.engines[make] && trimCatalog.engines[make][model] && trimCatalog.engines[make][model][fuel]
    ? trimCatalog.engines[make][model][fuel] : [];
  let list = askSort(askUnique([].concat(fromCat, extra).filter(function (size) { return size && String(size).trim(); })), 'engine');
  if (plateHint && plateHint.litres && plateHint.fuel !== 'Electric' && fuel && fuel !== 'Electric'
      && plateMakeMatches(make) && (!plateHint.fuel || plateHint.fuel === fuel)
      && !matchEngineSize(list, plateHint.litres)) {
    list = askSort(askUnique(list.concat([plateHint.litres])), 'engine');
  }
  return list;
}
function trimsFor(make, model, fuel, engine) {
  const node = trimCatalog && trimCatalog.trims && trimCatalog.trims[make] && trimCatalog.trims[make][model];
  const byFuel = node && node[fuel];
  const list = byFuel && engine && byFuel[engine] ? byFuel[engine] : [];
  return askSort(askUnique(list));
}
function engineLabel(size) {
  const s = String(size == null ? '' : size).trim();
  if (/electric/i.test(s)) return 'Electric';
  const n = Number(s);
  if (!Number.isFinite(n)) return s;
  return (Number.isInteger(n) ? n.toFixed(1) : String(n)) + 'L';
}
function lookupVehicle(make, model, fuel) {
  const yearEl = typeof document !== 'undefined' ? document.getElementById('year') : null;
  const engineEl = typeof document !== 'undefined' ? document.getElementById('engine') : null;
  return {
    make: make || '',
    model: model || '',
    fuel: fuel || '',
    year: yearEl && yearEl.value ? String(yearEl.value) : '',
    engine: engineEl && engineEl.value ? String(engineEl.value) : '',
    source: 'manual'
  };
}
function askLoadCatalog(data, trims) {
  if (data) vehicleData = data;
  if (trims) trimCatalog = trims;
}
const obdCache = Object.create(null);
function ensureObdShard(prefix) {
  if (!obdCache[prefix]) {
    const shardUrl = (OBD_ASSET && OBD_ASSET[prefix]) ? OBD_ASSET[prefix] : (ASSET.obd + prefix + '.json?v=' + OBD_V);
    obdCache[prefix] = fetch(askAsset(shardUrl)).then(function (r) {
      if (r.status === 404) return {};
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).catch(function (e) { delete obdCache[prefix]; throw e; });
  }
  return obdCache[prefix];
}
function warmAssets() {
  ensureCatalog().then(function () {
    const sel = document.getElementById('make');
    if (sel && sel.options.length < 2) populateMakes();
  }).catch(function () {});
  const rest = function () {
    ensureFaults().catch(function () {});
    ensureSafety().catch(function () {});
    ensureTrims().catch(function () {});
    ensurePartsConfig().catch(function () {});
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(rest, { timeout: 1500 });
  else setTimeout(rest, 400);
}

function setMode(mode) {
  ['plate','manual','obd'].forEach(m => {
    const on = m === mode;
    const panel = document.getElementById('mode-'+m);
    panel.classList.toggle('hidden', !on);
    panel.hidden = !on;
    const tab = document.getElementById('tab-'+m);
    tab.classList.toggle('is-on', on);
    tab.setAttribute('aria-selected', on ? 'true' : 'false');
    tab.tabIndex = on ? 0 : -1;
  });
  const veh = document.getElementById('vehicle-section');
  if (mode === 'obd') veh.classList.add('hidden');
  else if ((document.getElementById('vehicle-name').textContent || '').trim()) veh.classList.remove('hidden');
  if (typeof askUpdateCommonFaultsBtn === 'function') askUpdateCommonFaultsBtn();
  if (mode === 'manual') {
    const sel = document.getElementById('make');
    if (sel && sel.options.length < 2 && sel.options[0]) sel.options[0].textContent = 'Loading…';
    ensureCatalog().then(function () {
      if (sel && sel.options.length < 2) populateMakes();
      if (sel && sel.options[0] && sel.options[0].value === '') sel.options[0].textContent = 'Select';
    }).catch(function () {
      if (sel && sel.options[0] && sel.options[0].value === '') sel.options[0].textContent = 'Select';
      askStatus('error', 'The make and model list didn’t load. Check your connection and try again.');
    });
    ensureTrims().catch(function () {});
  }
  if (mode === 'obd') {
    const typed = (document.getElementById('obd-code').value || '').trim().toUpperCase();
    if (/^[PCBU][0-9A-F]{3}/.test(typed)) ensureObdShard(typed.slice(0, 3)).catch(function () {});
  }
}
function fillSelect(sel, items, blankLabel) {
  if (!sel) return;
  const previous = sel.value;
  sel.innerHTML = '';
  const blank = document.createElement('option');
  blank.value = '';
  blank.textContent = blankLabel || 'Select';
  sel.appendChild(blank);
  items.forEach(function (item) {
    const o = document.createElement('option');
    o.value = item.value != null ? item.value : item;
    o.textContent = item.label != null ? item.label : item;
    sel.appendChild(o);
  });
  if (previous && Array.from(sel.options).some(function (o) { return o.value === previous; })) sel.value = previous;
}
function setTrimOptions(names) {
  const pick = document.getElementById('trim-pick');
  const sel = document.getElementById('trim');
  const list = askSort(names || []);
  if (!list.length) {
    if (pick) { pick.classList.add('hidden'); pick.hidden = true; }
    if (sel) fillSelect(sel, []);
    return;
  }
  if (pick) { pick.classList.remove('hidden'); pick.hidden = false; }
  fillSelect(sel, list);
}
function refreshTrims() {
  const make = document.getElementById('make').value;
  const model = document.getElementById('model').value;
  const fuel = document.getElementById('fuel').value;
  const engine = document.getElementById('engine').value;
  const apply = function () {
    if (document.getElementById('make').value !== make || document.getElementById('model').value !== model || document.getElementById('fuel').value !== fuel || document.getElementById('engine').value !== engine) return;
    setTrimOptions(engine ? trimsFor(make, model, fuel, engine) : []);
  };
  if (trimCatalog || !engine) apply();
  else ensureTrims().then(apply).catch(function () { setTrimOptions([]); });
}
function populateYears() {
  const sel = document.getElementById('year');
  // Newest year first: a year list is numeric, and the recent cars are the ones people look up.
  for (let i = new Date().getFullYear(); i >= 1980; i--) { const o=document.createElement('option'); o.textContent=i; sel.appendChild(o); }
}
function onYearChange() {
  const engine = document.getElementById('engine');
  if (engine) engine.value = '';
  setTrimOptions([]);
  refreshShownCar();
  updateNewSearch();
}
function populateMakes() {
  const sel = document.getElementById('make');
  const names = askSort(Object.keys(vehicleData));
  names.forEach(function (name) {
    const o = document.createElement('option');
    o.value = name;
    o.textContent = name;
    sel.appendChild(o);
  });
}
function clearField(id) {
  const sel = document.getElementById(id);
  if (!sel) return;
  if (id === 'year' || id === 'make') { sel.value = ''; return; }
  if (id === 'model') fillSelect(sel, []);
  else if (id === 'fuel') fillSelect(sel, []);
  else if (id === 'engine') fillSelect(sel, []);
  else if (id === 'trim') setTrimOptions([]);
  sel.value = '';
}
function clearSearchResults() {
  window.daVehicle = null;
  const name = document.getElementById('vehicle-name');
  const extra = document.getElementById('vehicle-extra');
  const section = document.getElementById('vehicle-section');
  const output = document.getElementById('output');
  const intro = document.getElementById('intro');
  if (name) name.textContent = '';
  if (extra) { extra.textContent = ''; extra.innerHTML = ''; }
  if (section && section.classList) section.classList.add('hidden');
  if (output && output.classList) { output.classList.add('hidden'); output.innerHTML = ''; }
  if (intro && intro.classList) intro.classList.remove('hidden');
  window.daCommonFaults = false;
  window.daLastReport = null;
  if (typeof askUpdateCommonFaultsBtn === 'function') askUpdateCommonFaultsBtn();
  askStatus('', '');
  askStatus('', '', 'result-status');
}
function searchDirty() {
  const ids = ['year', 'make', 'model', 'fuel', 'engine', 'trim', 'reg'];
  for (let i = 0; i < ids.length; i++) {
    const el = document.getElementById(ids[i]);
    if (el && String(el.value || '').trim()) return true;
  }
  const name = document.getElementById('vehicle-name');
  if (name && String(name.textContent || '').trim()) return true;
  const output = document.getElementById('output');
  if (output && output.classList && !output.classList.contains('hidden')) return true;
  const section = document.getElementById('vehicle-section');
  if (section && section.classList && !section.classList.contains('hidden')) return true;
  return false;
}
function updateNewSearch() {
  const btn = document.getElementById('new-search');
  if (!btn || !btn.classList) return;
  const show = searchDirty();
  btn.classList.toggle('hidden', !show);
  btn.hidden = !show;
  if (typeof askUpdateCommonFaultsBtn === 'function') askUpdateCommonFaultsBtn();
}
function newSearch() {
  plateHint = null;
  clearField('year');
  clearField('make');
  clearField('model');
  clearField('fuel');
  clearField('engine');
  clearField('trim');
  const reg = document.getElementById('reg');
  if (reg) { reg.value = ''; reg.removeAttribute('aria-invalid'); }
  const problem = document.getElementById('problem');
  if (problem) { problem.value = ''; problem.removeAttribute('aria-invalid'); }
  const history = document.getElementById('garage-history');
  if (history && history.classList) { history.classList.add('hidden'); history.innerHTML = ''; }
  clearSearchResults();
  window.daDvla = null;
  if (typeof askClearMot === 'function') askClearMot();
  if (typeof askResetDynamicFolds === 'function') askResetDynamicFolds();
  updateNewSearch();
  const finder = document.querySelector('.finder');
  if (finder && finder.scrollIntoView) finder.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const plate = document.getElementById('mode-plate');
  const manual = document.getElementById('mode-manual');
  const obd = document.getElementById('mode-obd');
  const open = function (panel) { return panel && !panel.hidden && !(panel.classList && panel.classList.contains('hidden')); };
  const focusEl = open(plate) ? document.getElementById('reg') : open(manual) ? document.getElementById('year') : open(obd) ? document.getElementById('obd-code') : null;
  if (focusEl && focusEl.focus) focusEl.focus();
}
function onMakeChange() {
  const make = document.getElementById('make').value;
  const model = document.getElementById('model');
  fillSelect(model, modelsFor(make));
  if (model) model.value = '';
  clearField('fuel');
  clearField('engine');
  clearField('trim');
  clearSearchResults();
  if (!plateHint || (make && plateHint.make && make !== plateHint.make)) {
    if (typeof askClearMot === 'function') askClearMot();
  }
  if (plateHint && plateHint.make && make === plateHint.make) setHintYear();
  updateNewSearch();
}
function hintedFuel() {
  if (!plateHint || !plateHint.fuel) return '';
  const make = document.getElementById('make').value;
  if (plateHint.make && make && make !== plateHint.make) return '';
  return plateHint.fuel;
}
function onFuelChange() {
  const make = document.getElementById('make').value;
  const model = document.getElementById('model').value;
  const fuel = document.getElementById('fuel').value;
  const sizes = enginesFor(make, model, fuel);
  const engSel = document.getElementById('engine');
  fillSelect(engSel, sizes.map(function (size) { return { value: size, label: engineLabel(size) }; }), sizes.length ? 'Select' : 'Not listed');
  let picked = false;
  if (fuel === 'Electric') {
    const elec = sizes.find(function (size) { return /electric/i.test(String(size)); });
    if (elec && engSel) { engSel.value = elec; picked = true; }
  }
  if (!picked && plateHint && plateHint.litres && (!plateHint.make || plateHint.make === make)) {
    const match = matchEngineSize(sizes, plateHint.litres);
    if (match && engSel) { engSel.value = match; picked = true; }
  }
  if (!picked && engSel && engSel.options.length === 2) {
    const only = engSel.options[1] && engSel.options[1].value;
    const dvlaMiss = plateHint && plateHint.litres && plateHint.fuel !== 'Electric' && only && !matchEngineSize([only], plateHint.litres);
    if (!dvlaMiss) { engSel.selectedIndex = 1; picked = true; }
    else engSel.value = '';
  } else if (!picked && engSel) engSel.value = '';
  const trim = document.getElementById('trim');
  if (trim) trim.value = '';
  refreshTrims();
  refreshShownCar();
  reportPlateMismatch();
  updateNewSearch();
}
function onEngineChange() {
  const trim = document.getElementById('trim');
  if (trim) trim.value = '';
  refreshTrims();
  refreshShownCar();
  updateNewSearch();
}
function onTrimChange() {
  refreshShownCar();
  updateNewSearch();
}
function onModelChange() {
  const make = document.getElementById('make').value;
  const model = document.getElementById('model').value;
  const fuelSel = document.getElementById('fuel');
  fillSelect(fuelSel, fuelsFor(make, model));
  fillSelect(document.getElementById('engine'), []);
  setTrimOptions([]);
  clearSearchResults();
  if (plateHint && plateHint.make && make === plateHint.make) setHintYear();
  const prefer = hintedFuel();
  if (prefer && fuelSel && Array.from(fuelSel.options).some(function (o) { return o.value === prefer; })) {
    fuelSel.value = prefer;
    onFuelChange();
  } else if (fuelSel && fuelSel.options.length === 2 && !(plateHint && plateHint.fuel)) { fuelSel.selectedIndex = 1; onFuelChange(); }
  else {
    if (fuelSel) fuelSel.value = '';
    updateNewSearch();
  }
  reportPlateMismatch();
}


function showVehicle(name, extra) {
  document.getElementById('vehicle-name').textContent = name;
  document.getElementById('vehicle-extra').textContent = extra || '';
  document.getElementById('vehicle-section').classList.remove('hidden');
  document.getElementById('output').classList.add('hidden');
  window.daCommonFaults = false;
  if (typeof askExpandFold === 'function') askExpandFold('vehicle');
  if (typeof window.askRefreshSymptomChips === 'function') window.askRefreshSymptomChips();
  updateNewSearch();
}
function askNativeHost() {
  return (typeof window !== 'undefined' && window.ASK_TOBY_API_HOST) ? String(window.ASK_TOBY_API_HOST).replace(/\/$/, '') : '';
}
function askAsset(url) {
  const raw = String(url || '');
  // Native apps bundle catalog, safety, trims and OBD shards so Codes still work offline.
  if (typeof window !== 'undefined' && window.ASK_TOBY_BUNDLE && raw.charAt(0) === '/' && raw.indexOf('/data/') !== 0 && raw.indexOf('/api/') !== 0) {
    return raw;
  }
  const host = askNativeHost();
  if (host && raw.charAt(0) === '/') return host + raw;
  return raw;
}
function askApi(path) {
  const native = askNativeHost();
  if (native) return native + path;
  const host = location.hostname;
  // Relative on this site and on a local run. The live hostname stays so a copy of the
  // page on another domain can still reach the deployed lookup. Do not rename that host.
  if (!host || host === 'localhost' || host === '127.0.0.1' || host === 'da-performance-dvla-api.onrender.com' || host === 'asktoby.co.uk' || host === 'www.asktoby.co.uk') return path;
  return 'https://da-performance-dvla-api.onrender.com' + path;
}
async function askCreditGate(kind) {
  const gate = typeof window !== 'undefined' ? window.daCreditGate : null;
  if (typeof gate === 'function' && gate !== askCreditGate) {
    return gate(kind);
  }
  return true;
}
function askEsc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
let plateHint = null;
let motSeq = 0;
let plateBusy = false;
let diagnoseBusy = false;
let commonFaultsBusy = false;
let obdBusy = false;
window.daDvla = window.daDvla || null;
window.daCommonFaults = window.daCommonFaults || false;
function focusEl(id) {
  const el = document.getElementById(id);
  if (!el || typeof el.focus !== 'function') return false;
  if (el.closest && el.closest('[hidden]')) return false;
  el.focus();
  return true;
}
function focusNextOpen() {
  const fuel = document.getElementById('fuel');
  const engine = document.getElementById('engine');
  const trimPick = document.getElementById('trim-pick');
  const trim = document.getElementById('trim');
  if (fuel && !fuel.value) return focusEl('fuel');
  if (engine && !engine.value && engine.options && engine.options.length > 1) return focusEl('engine');
  if (trimPick && !trimPick.hidden && trim && !trim.value) return focusEl('trim');
  return false;
}
function scrollToEl(el) {
  if (!el || typeof el.scrollIntoView !== 'function') return;
  let reduce = false;
  try { reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
  el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'nearest' });
}
function askListen(id, type, fn) {
  const el = document.getElementById(id);
  if (!el || typeof el.addEventListener !== 'function') return;
  el.addEventListener(type, fn);
}
function prefillSummary(plan) {
  const who = [plan.year, plan.make || plan.rawMake].filter(Boolean).join(' ');
  const extra = [];
  if (plan.fuel) extra.push(plan.fuel.toLowerCase());
  if (plan.litres && plan.fuel !== 'Electric') extra.push('about ' + plan.litres + 'L');
  const detail = extra.length ? ' (' + extra.join(', ') + ')' : '';
  if (!plan.matched) {
    return 'DVLA found ' + (who || 'that car') + detail + '. That make isn’t in the list, so choose the closest make and model.';
  }
  return 'Found ' + (who || 'the car') + detail + '. Choose the model, then describe the fault.';
}
function plateMismatchMessage() {
  if (!plateHint) return '';
  const makeEl = document.getElementById('make');
  const modelEl = document.getElementById('model');
  const fuelEl = document.getElementById('fuel');
  const make = makeEl ? makeEl.value : '';
  const model = modelEl ? modelEl.value : '';
  if (!make || !model) return '';
  const notes = [];
  if (plateHint.fuel) {
    const fuels = fuelsFor(make, model);
    if (fuels.length && fuels.indexOf(plateHint.fuel) < 0) {
      const listed = plateHint.fuelListed || plateHint.fuel;
      notes.push('DVLA listed fuel as ' + listed + '. That fuel isn’t offered for this model, so pick the closest option.');
    }
  }
  const fuel = fuelEl ? fuelEl.value : '';
  if (plateHint.litres && fuel && plateHint.fuel !== 'Electric') {
    const sizes = enginesFor(make, model, fuel);
    if (sizes.length && !matchEngineSize(sizes, plateHint.litres)) {
      const listed = plateHint.engineListed || (plateHint.litres + 'L');
      notes.push('DVLA listed engine size ' + listed + '. That size isn’t in the list for this model, so pick the closest option.');
    }
  }
  return notes.join(' ');
}
function reportPlateMismatch() {
  const mismatch = plateMismatchMessage();
  if (mismatch) askStatus('ok', mismatch);
}
function ensureMakesListed() {
  const sel = document.getElementById('make');
  if (sel && sel.options.length < 2 && Object.keys(vehicleData).length) populateMakes();
}
function setHintYear() {
  const yearSel = document.getElementById('year');
  if (!yearSel || !plateHint || !plateHint.year) return;
  const match = Array.from(yearSel.options).some(function (o) {
    return o.value === plateHint.year || String(o.textContent) === plateHint.year;
  });
  if (match) yearSel.value = plateHint.year;
}
function applyPlateHint() {
  if (!plateHint) return;
  ensureMakesListed();
  const makeSel = document.getElementById('make');
  const modelSel = document.getElementById('model');
  if (plateHint.make && makeSel) {
    makeSel.value = plateHint.make;
    onMakeChange();
    if (modelSel && modelSel.options.length === 2) {
      modelSel.selectedIndex = 1;
      onModelChange();
      if (!focusNextOpen()) focusEl('manual-submit');
    } else {
      focusEl('model');
      scrollToEl(modelSel);
    }
  } else {
    setHintYear();
    focusEl('make');
    scrollToEl(makeSel);
  }
}
function askSharePageUrl() {
  const params = new URLSearchParams();
  const obdCodes = window.daLastObdCodes;
  if (Array.isArray(obdCodes) && obdCodes.length) {
    params.set('obd', obdCodes.join(','));
  } else {
    const veh = typeof daCurrentVehicle === 'function' ? daCurrentVehicle() : {};
    if (veh && veh.make) params.set('make', veh.make);
    if (veh && veh.model) params.set('model', veh.model);
    if (veh && veh.year) params.set('year', veh.year);
    const problem = document.getElementById('problem');
    const q = problem ? String(problem.value || '').trim() : '';
    if (q) params.set('q', q);
  }
  const query = params.toString();
  const origin = (typeof location !== 'undefined' && location.origin && location.origin !== 'null')
    ? location.origin
    : 'https://asktoby.co.uk';
  return origin.replace(/\/$/, '') + '/' + (query ? '?' + query : '');
}
function askUpdateShareUrl() {
  if (typeof history === 'undefined' || typeof history.replaceState !== 'function') return;
  if (typeof location === 'undefined') return;
  try {
    const next = askSharePageUrl();
    const path = next.replace(/^https?:\/\/[^/]+/, '') || '/';
    history.replaceState(null, '', path);
  } catch (e) {}
}
function applySearchLink() {
  let params;
  try { params = new URLSearchParams(location.search || ''); } catch (e) { return; }
  const obdQ = String(params.get('obd') || '').trim();
  if (obdQ) {
    setMode('obd');
    const input = document.getElementById('obd-code');
    if (input) input.value = obdQ;
    if (typeof lookupOBD === 'function') lookupOBD();
    return;
  }
  const makeQ = params.get('make');
  const yearQ = String(params.get('year') || '').trim();
  const queryQ = String(params.get('q') || '').trim();
  if (!makeQ && !queryQ) return;
  const runQuery = function () {
    if (!queryQ) return;
    const problem = document.getElementById('problem');
    if (problem) problem.value = queryQ;
    const home = document.getElementById('problem-home');
    if (home) home.value = queryQ;
    if (typeof diagnose === 'function') diagnose();
  };
  if (!makeQ) {
    runQuery();
    return;
  }
  ensureCatalog().then(function () {
    ensureMakesListed();
    const make = daResolveMake(makeQ);
    if (!make) {
      setMode('manual');
      askStatus('error', 'That make isn’t in the list. Choose the closest one.');
      focusEl('make');
      return;
    }
    setMode('manual');
    const makeSel = document.getElementById('make');
    if (makeSel) makeSel.value = make;
    onMakeChange();
    const yearSel = document.getElementById('year');
    if (yearSel && yearQ) yearSel.value = yearQ;
    const modelQ = params.get('model');
    const model = modelQ ? daResolveModel(make, modelQ) : '';
    const modelSel = document.getElementById('model');
    if (model && modelSel) {
      modelSel.value = model;
      onModelChange();
      if (yearQ && model) {
        confirmManual();
        runQuery();
        return;
      }
      askStatus('ok', 'Make and model filled in. Add the year if you know it, then describe the fault.');
      if (queryQ) {
        const problem = document.getElementById('problem');
        if (problem) problem.value = queryQ;
      }
      if (!focusNextOpen()) focusEl('manual-submit');
    } else {
      askStatus('ok', make + ' is selected. Choose the model, then describe the fault.');
      focusEl('model');
    }
  }).catch(function () {});
}
function askStatus(kind, message, target) {
  const el = document.getElementById(target || 'lookup-status');
  if (!el) return;
  el.classList.remove('status-error', 'status-wait', 'status-ok');
  if (!message) { el.hidden = true; el.textContent = ''; return; }
  if (kind) el.classList.add('status-' + kind);
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  el.hidden = false;
  el.textContent = message;
}
function askSafety(c) {
  const title = String((c && c.title) || '').toLowerCase();
  const cat = String((c && c.category) || '').toLowerCase();
  const advice = String((c && (c.advice || c.fix)) || '').toLowerCase();
  if (/fuel leak/.test(title) || /^fuel leak/.test(advice)) return 'fuel';
  if (/airbag|\bsrs\b|seatbelt|seat belt|pretensioner|occupant classification|inflatable seat|deployment control/.test(title)) return 'restraint';
  if (/airbag \(srs\)|airbag may not deploy|frontal airbag/.test(advice)) return 'restraint';
  if (cat === 'brakes' || /\bbrakes?\b|\babs\b|caliper|brake pad|brake disc|brake fluid|brake hose/.test(title)) return 'brakes';
  if (cat === 'steering' || /\bsteering\b|track rod|steering rack/.test(title)) return 'steering';
  return '';
}
function askSafetyHtml(kind) {
  const copy = {
    fuel: 'Fuel leak. Don’t drive it, and don’t try to patch it yourself.',
    restraint: 'Airbag or seatbelt. Don’t probe the wiring or try this yourself — an airbag can go off.',
    brakes: 'Brakes. Garage only — don’t DIY this.',
    steering: 'Steering. Garage only — don’t DIY this.'
  };
  return '<p class="safety"><strong>See a professional.</strong> ' + (copy[kind] || 'This needs a garage.') + '</p>';
}
const ASK_MOT_TOPICS = [
  { id: 'brakes', re: /brake\s*pads?|brake\s*dis[ck]s?|brake\s*caliper|parking\s*brake|\bbrakes?\b/i },
  { id: 'suspension', re: /suspension|\bwishbone\b|suspension\s*arm|\bbush(?:es)?\b|ball\s*joint|shock\s*absorber|anti-?roll|coil\s*spring|\bstrut\b/i },
  { id: 'exhaust', re: /exhaust|emission|\bdpf\b|particulate|catalytic|catalyst|\blambda\b/i },
  { id: 'tyre', re: /\btyres?\b|\btires?\b|\btread\b/i },
  { id: 'battery', re: /\bbattery\b|charging\s*system/i },
  { id: 'oil', re: /oil\s*leak|rocker\s*cover|\bsump\b|oil\s*seep/i }
];
function askMotTopics(text) {
  const source = String(text || '');
  return ASK_MOT_TOPICS.filter(function (topic) { return topic.re.test(source); }).map(function (topic) { return topic.id; });
}
function askCauseMotText(cause) {
  if (!cause) return '';
  const keywords = Array.isArray(cause.kw) ? cause.kw.join(' ') : '';
  return [cause.title, cause.fix, keywords].filter(Boolean).join(' ');
}
function askApplyMotFlags(causes, history) {
  const notes = [].concat((history && history.advisories) || []).concat((history && history.defects) || []).filter(function (item) { return item && item.text; });
  const causeTopics = function (cause) { return askMotTopics(askCauseMotText(cause)); };
  return (causes || []).map(function (cause) {
    let hit = null;
    const topics = causeTopics(cause);
    for (let i = 0; i < notes.length; i++) {
      const advisoryTopics = askMotTopics(notes[i].text);
      if (advisoryTopics.some(function (id) { return topics.indexOf(id) >= 0; })) { hit = notes[i]; break; }
    }
    if (!hit) return cause;
    return Object.assign({}, cause, { motFlag: true, motNote: hit.text });
  });
}
function askFormatDate(value) {
  const match = String(value || '').trim().match(/^(\d{4})[-.](\d{2})[-.](\d{2})/);
  if (!match) return '';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const month = months[Number(match[2]) - 1];
  if (!month) return '';
  return Number(match[3]) + ' ' + month + ' ' + match[1];
}
function askFormatMiles(test) {
  if (!test) return '';
  if (test.odometerResultType && test.odometerResultType !== 'READ') return 'mileage not read';
  if (test.odometerValue == null || test.odometerValue === '') return '';
  const n = String(test.odometerValue).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return String(test.odometerUnit || 'MI').toUpperCase() === 'KM' ? n + ' km' : n + ' miles';
}
function askMotPill(data) {
  const status = String((data && data.motStatus) || '').trim();
  if (!status) return null;
  const when = data.motExpiryDate ? askFormatDate(data.motExpiryDate) : '';
  if (/^valid$/i.test(status)) return { kind: 'ok', text: when ? 'MOT valid until ' + when : 'MOT valid' };
  if (/not valid/i.test(status)) return { kind: 'bad', text: when ? 'MOT expired ' + when : 'MOT expired' };
  return { kind: 'warn', text: 'MOT ' + status };
}
function askVedStatusExempt(data) {
  const status = String((data && data.taxStatus) || '').trim();
  return /exempt/i.test(status);
}
function askVedHistoricExempt(data) {
  return askVedHistoric(data);
}
function askVedTaxExempt(data) {
  return askVedHistoric(data) || askVedStatusExempt(data);
}
function askTaxPill(data) {
  if (askVedHistoric(data)) return { kind: 'ok', text: 'Tax Exempt (Historic)' };
  if (askVedStatusExempt(data)) return { kind: 'ok', text: 'Tax Exempt' };
  const status = String((data && data.taxStatus) || '').trim();
  if (!status) return null;
  const when = data.taxDueDate ? askFormatDate(data.taxDueDate) : '';
  if (/^taxed$/i.test(status)) return { kind: 'ok', text: when ? 'Taxed until ' + when : 'Taxed' };
  if (/untaxed|not taxed|sorn/i.test(status)) return { kind: 'bad', text: 'Tax ' + status };
  return { kind: 'warn', text: 'Tax ' + status };
}
function askVedMonth(data) {
  const raw = String((data && data.monthOfFirstRegistration) || '').trim();
  const match = raw.match(/^(\d{4})-(\d{2})/);
  if (!match) return '';
  const month = Number(match[2]);
  if (month < 1 || month > 12) return '';
  return match[1] + '-' + match[2];
}
function askVedYear(data) {
  const year = Number((data && (data.yearOfManufacture != null && data.yearOfManufacture !== '' ? data.yearOfManufacture : data.year)) || 0);
  return Number.isInteger(year) && year >= 1900 ? year : 0;
}
function askVedEngineCc(data) {
  if (!data) return 0;
  const direct = Number(data.engineCapacity);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const match = String(data.engineSize || '').replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
  if (!match) return 0;
  const n = Number(match[1]);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n >= 50 ? n : Math.round(n * 1000);
}
function askVedCo2(data) {
  if (!data || data.co2Emissions == null || data.co2Emissions === '') return null;
  const n = Number(data.co2Emissions);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
// true / false / null when the registration month is unknown for that cutoff.
function askVedOnOrAfter(data, cutoff) {
  const month = askVedMonth(data);
  if (month) return month >= cutoff;
  const year = askVedYear(data);
  if (!year) return null;
  const cutYear = Number(cutoff.slice(0, 4));
  const cutMonth = Number(cutoff.slice(5, 7));
  if (year > cutYear) return true;
  if (year < cutYear) return false;
  if (cutMonth <= 1) return true;
  return null;
}
function askVedHistoricCutoffYear() {
  return new Date().getFullYear() - 40;
}
function askVedHistoric(data) {
  const year = askVedYear(data);
  const cutoffYear = new Date().getFullYear() - 41;
  if (year && year <= cutoffYear) return true;
  const month = askVedMonth(data);
  const cut = String(askVedHistoricCutoffYear()) + '-01';
  return !!(month && month < cut);
}
function askVedWeight(data) {
  if (!data || data.revenueWeight == null || data.revenueWeight === '') return null;
  const n = Number(data.revenueWeight);
  return Number.isFinite(n) ? n : null;
}
function askVedPassengerCar(data) {
  const approval = String((data && data.typeApproval) || '').trim().toUpperCase();
  if (approval === 'M1') return true;
  if (approval) return false;
  const weight = askVedWeight(data);
  if (weight != null && weight > 3500) return false;
  return true;
}
function askVedExpensiveNote(data) {
  if (!askVedPassengerCar(data)) return '';
  if (askVedOnOrAfter(data, '2017-04') !== true) return '';
  if (askVedAnnual(data) !== 200) return '';
  return '+£440/yr if list price >£40k (£50k EV) for yrs 2–6; Yr 1 varies by CO2';
}
function askVedCo2BandRate(co2, before23Mar2006) {
  if (co2 <= 100) return 20;
  if (co2 <= 110) return 20;
  if (co2 <= 120) return 35;
  if (co2 <= 130) return 170;
  if (co2 <= 140) return 200;
  if (co2 <= 150) return 225;
  if (co2 <= 165) return 275;
  if (co2 <= 175) return 325;
  if (co2 <= 185) return 360;
  if (co2 <= 200) return 410;
  if (co2 <= 225 || before23Mar2006) return 445;
  if (co2 <= 255) return 760;
  return 790;
}
// GOV.UK 2026/27 VED annual rates from 1 April 2026. Returns null when a required DVLA field is missing.
function askVedAnnual(data) {
  if (!data || typeof data !== 'object') return null;
  if (askVedTaxExempt(data)) return null;
  const approval = String(data.typeApproval || '').trim().toUpperCase();
  const afterMar2001 = askVedOnOrAfter(data, '2001-03');
  if (approval === 'N1') {
    const weight = askVedWeight(data);
    if (weight != null && weight > 3500) return null;
    if (afterMar2001 === true) return 360;
    if (afterMar2001 !== false) return null;
  }
  if (!askVedPassengerCar(data)) return null;
  const afterApr2017 = askVedOnOrAfter(data, '2017-04');
  if (afterApr2017 === true) return 200;
  if (afterMar2001 === true && afterApr2017 === false) {
    const co2 = askVedCo2(data);
    if (co2 == null) return null;
    const month = askVedMonth(data);
    const year = askVedYear(data);
    const before23Mar2006 = month ? month < '2006-03' : (year ? year < 2006 : false);
    return askVedCo2BandRate(co2, before23Mar2006);
  }
  if (afterMar2001 === false) {
    const cc = askVedEngineCc(data);
    if (!cc) return null;
    return cc <= 1549 ? 230 : 375;
  }
  return null;
}
function askVedLabel(data) {
  const rate = askVedAnnual(data);
  return rate == null ? '' : '£' + rate + '/yr tax';
}
function askMotStatusHtml(data) {
  if (!data || typeof data !== 'object') return '';
  const pills = [];
  const mot = askMotPill(data);
  const tax = askTaxPill(data);
  if (mot) pills.push(mot);
  if (tax) pills.push(tax);
  const ved = askVedLabel(data);
  if (data.co2Emissions != null && data.co2Emissions !== '') {
    pills.push({ kind: 'neutral', text: 'CO2 ' + data.co2Emissions + ' g/km' + (ved ? ' · ' + ved : '') });
  } else if (ved) {
    pills.push({ kind: 'neutral', text: ved });
  }
  if (data.euroStatus) pills.push({ kind: 'neutral', text: String(data.euroStatus) });
  const note = askVedExpensiveNote(data);
  return pills.map(function (pill) {
    const title = note && /\/yr tax/.test(pill.text) ? ' title="' + askEsc(note) + '"' : '';
    return '<span class="mot-pill mot-pill-' + pill.kind + '"' + title + '>' + askEsc(pill.text) + '</span>';
  }).join('') + (note ? '<p class="fine ved-note">' + askEsc(note) + '</p>' : '');
}
function askKnownMakeModel() {
  const stored = window.daVehicle || {};
  if (String(stored.make || '').trim() && String(stored.model || '').trim()) return true;
  const veh = typeof daCurrentVehicle === 'function' ? daCurrentVehicle() : stored;
  return !!(veh && String(veh.make || '').trim() && String(veh.model || '').trim());
}
function askUpdateCommonFaultsBtn() {
  const btn = document.getElementById('common-faults-btn');
  if (!btn) return;
  const section = document.getElementById('vehicle-section');
  const shown = !!(section && section.classList && !section.classList.contains('hidden'));
  const show = shown && askKnownMakeModel();
  btn.hidden = !show;
  if (btn.classList) btn.classList.toggle('hidden', !show);
}
function askClearMot() {
  motSeq += 1;
  window.daMotHistory = null;
  const status = document.getElementById('mot-status');
  const card = document.getElementById('mot-history');
  const body = document.getElementById('mot-history-body');
  if (status) {
    status.innerHTML = '';
    status.hidden = true;
    if (status.classList) status.classList.add('hidden');
  }
  if (card) {
    card.hidden = true;
    if (card.classList) card.classList.add('hidden');
    if ('open' in card) card.open = false;
  }
  if (body) body.innerHTML = '';
  const title = document.getElementById('mot-history-title');
  if (title) title.textContent = 'MOT History & Advisories';
}
function askShowMotStatus(data) {
  const status = document.getElementById('mot-status');
  if (!status) return;
  const html = askMotStatusHtml(data);
  status.innerHTML = html;
  const show = !!html;
  status.hidden = !show;
  if (status.classList) status.classList.toggle('hidden', !show);
}
function askRenderMotHistory(history) {
  const card = document.getElementById('mot-history');
  const body = document.getElementById('mot-history-body');
  const title = document.getElementById('mot-history-title');
  if (!card || !body || !history) return;
  const latest = history.latest;
  let html = '';
  if (history.make || history.model) {
    html += '<p class="fine">' + askEsc([history.make, history.model].filter(Boolean).join(' ')) + ' on the MOT record</p>';
  }
  if (latest) {
    html += '<p class="mot-latest"><strong>' + askEsc(latest.testResult || 'Test') + '</strong>'
      + (latest.completedDate ? ' · ' + askEsc(askFormatDate(latest.completedDate)) : '')
      + (latest.expiryDate ? ' · expires ' + askEsc(askFormatDate(latest.expiryDate)) : '')
      + (askFormatMiles(latest) ? ' · ' + askEsc(askFormatMiles(latest)) : '')
      + '</p>';
  } else if (history.motTestDueDate) {
    html += '<p>First MOT due ' + askEsc(askFormatDate(history.motTestDueDate)) + '.</p>';
  }
  const miles = (history.tests || []).slice(0, 6);
  if (miles.length) {
    html += '<p class="fine">Mileage</p><ul class="mot-miles">' + miles.map(function (test) {
      return '<li>' + askEsc(askFormatDate(test.completedDate) || 'Test') + ' · ' + askEsc(askFormatMiles(test) || '—') + (test.testResult ? ' · ' + askEsc(test.testResult) : '') + '</li>';
    }).join('') + '</ul>';
  }
  const advisories = history.advisories || [];
  if (advisories.length) {
    html += '<p class="fine">Recent advisories</p><ul>' + advisories.slice(0, 8).map(function (item) {
      return '<li>' + askEsc(item.text) + '</li>';
    }).join('') + '</ul>';
  }
  const defects = history.defects || [];
  if (defects.length) {
    html += '<p class="fine">Major or dangerous defects</p><ul>' + defects.slice(0, 8).map(function (item) {
      return '<li><strong>' + askEsc(item.type || 'Defect') + '.</strong> ' + askEsc(item.text) + '</li>';
    }).join('') + '</ul>';
  }
  if (history.hasOutstandingRecall === 'Yes') {
    html += '<p class="mot-recall">Outstanding manufacturer recall. Check with a dealer before you rely on the car.</p>';
  }
  if (!html) html = '<p>No MOT tests on file yet.</p>';
  body.innerHTML = html;
  if (title) {
    let extra = '';
    if (history.hasOutstandingRecall === 'Yes') extra = ' · Recall';
    else if (advisories.length) extra = ' · ' + advisories.length + (advisories.length === 1 ? ' advisory' : ' advisories');
    title.textContent = 'MOT History & Advisories' + extra;
  }
  card.hidden = false;
  if (card.classList) card.classList.remove('hidden');
  if ('open' in card) card.open = false;
  if (typeof askBindFolds === 'function') askBindFolds(card.parentNode || document);
}
function askRefreshMotFlags(tries) {
  const left = tries == null ? 8 : tries;
  if (left <= 0 || !window.daMotHistory) return;
  const out = document.getElementById('output');
  const problem = document.getElementById('problem');
  if (!out || !out.classList || out.classList.contains('hidden')) return;
  if (!problem || !String(problem.value || '').trim()) return;
  if (diagnoseBusy) {
    setTimeout(function () { askRefreshMotFlags(left - 1); }, 350);
    return;
  }
  diagnose({ refresh: true });
}
function askLoadMot(registration) {
  const seq = ++motSeq;
  const reg = normalisePlate(registration);
  const card = document.getElementById('mot-history');
  if (card) {
    card.hidden = true;
    if (card.classList) card.classList.add('hidden');
  }
  if (!reg) return;
  fetch(askApi('/api/mot'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ registration: reg })
  }).then(function (res) {
    return res && res.ok ? res.json() : null;
  }).then(function (payload) {
    if (seq !== motSeq || !payload || payload.available === false || !payload.motHistory) return;
    const history = payload.motHistory;
    if (history.registration && normalisePlate(history.registration) !== reg) return;
    window.daMotHistory = history;
    askRenderMotHistory(history);
    askRefreshMotFlags();
  }).catch(function () {});
}
async function plateLookup() {
  if (plateBusy) return;
  const box = document.getElementById('reg');
  const reg = box.value.trim().toUpperCase();
  const compact = normalisePlate(reg);
  if (!reg) {
    askStatus('error', 'Pop the registration in first, like AB12 CDE, then press Look up the car.');
    box.setAttribute('aria-invalid', 'true');
    box.focus();
    return;
  }
  if (!isValidUkPlate(compact)) {
    askStatus('error', 'That doesn’t look like a UK registration. Use letters and numbers only, like AB12 CDE, and try again.');
    box.setAttribute('aria-invalid', 'true');
    box.focus();
    return;
  }
  plateBusy = true;
  box.removeAttribute('aria-invalid');
  const btn = document.getElementById('plate-submit');
  const original = btn ? btn.textContent : 'Look up the car';
  if (btn) { btn.textContent = 'Asking the DVLA…'; btn.disabled = true; }
  askStatus('wait', 'Checking that registration with the DVLA…');
  const slow = setTimeout(() => {
    askStatus('wait', 'Still checking that registration. Give it a few more seconds.');
  }, 8000);
  const catalogReady = ensureCatalog().catch(function () {});
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 70000);
    const res = await fetch(askApi('/api/vehicle'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ registration: compact }),
      signal: controller.signal
    });
    clearTimeout(timeout);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      const msg = String(data.error || '');
      if (res.status === 429) {
        askStatus('error', data.limit === 'day'
          ? 'That’s the daily lookup limit. Try again tomorrow.'
          : 'That’s the limit of 10 lookups a minute. Wait a minute and try again.');
      } else if (res.status === 404 || /not found/i.test(msg)) {
        askStatus('error', 'DVLA doesn’t have that registration. Check the plate for a mistyped letter, then try again.');
      } else if (res.status === 400) {
        askStatus('error', 'That doesn’t look like a UK registration. Use letters and numbers only, like AB12 CDE, and try again.');
      } else if (res.status === 502 || res.status === 503 || res.status === 504) {
        askStatus('error', 'The DVLA lookup didn’t answer. Wait a moment and try the registration again.');
      } else {
        askStatus('error', 'The lookup didn’t go through. Wait a moment and try again.');
      }
      box.setAttribute('aria-invalid', 'true');
      return;
    }
    box.removeAttribute('aria-invalid');
    const previewName = [data.make, data.model, data.year].filter(Boolean).join(' ') || 'Unknown vehicle';
    const rows = [
      data.make && 'Make: ' + data.make,
      data.year && 'Year: ' + data.year,
      data.fuel && 'Fuel: ' + data.fuel,
      data.engineSize && 'Engine: ' + data.engineSize,
      data.colour && 'Colour: ' + data.colour,
      data.registration && 'Reg: ' + data.registration
    ].filter(Boolean);
    const sec = document.getElementById('vehicle-section');
    sec.classList.remove('hidden');
    document.getElementById('vehicle-name').textContent = previewName;
    document.getElementById('vehicle-extra').innerHTML = rows.map(r => '<p>' + askEsc(r) + '</p>').join('')
      + '<p class="honest">DVLA doesn’t send the model. Choose it in the list — the rest is filled in from the registration.</p>'
      + '<p class="honest"><a href="https://www.gov.uk/check-vehicle-recall" target="_blank" rel="noopener">Check this registration on the GOV.UK vehicle recall checker</a></p>';
    window.daDvla = data;
    if (typeof askExpandFold === 'function') askExpandFold('vehicle');
    askShowMotStatus(data);
    askLoadMot(data.registration || compact);
    window.daVehicle = { make: data.make || '', model: data.model || '', fuel: data.fuel || '', year: platePrefill(data).year, engine: ccToLitres(data.engineSize), source: 'plate' };
    askStatus('ok', 'DVLA found ' + previewName + '. Choose the model, then describe the fault.');
    try { await catalogReady; } catch (e) {}
    const plan = platePrefill(data);
    plateHint = plan;
    const name = [plan.make || data.make, data.model, data.year].filter(Boolean).join(' ') || previewName;
    setMode('manual');
    applyPlateHint();
    sec.classList.remove('hidden');
    document.getElementById('vehicle-name').textContent = name;
    document.getElementById('vehicle-extra').innerHTML = rows.map(r => '<p>' + askEsc(r) + '</p>').join('')
      + '<p class="honest">DVLA doesn’t send the model. Choose it in the list — the rest is filled in from the registration.</p>'
      + '<p class="honest"><a href="https://www.gov.uk/check-vehicle-recall" target="_blank" rel="noopener">Check this registration on the GOV.UK vehicle recall checker</a></p>';
    window.daVehicle = { make: plan.make || data.make || '', model: data.model || '', fuel: plan.fuel || data.fuel || '', year: plan.year || '', engine: plan.litres || '', source: 'plate' };
    askStatus('ok', plateMismatchMessage() || prefillSummary(plan));
  } catch (e) {
    if (e.name === 'AbortError') askStatus('error', 'That took too long. Wait a moment and try the registration once more.');
    else if (typeof navigator !== 'undefined' && navigator.onLine === false) askStatus('error', 'You look offline. Check the connection and try again.');
    else askStatus('error', 'Couldn’t reach the lookup. Check your connection and try again.');
    box.setAttribute('aria-invalid', 'true');
  } finally {
    clearTimeout(slow);
    plateBusy = false;
    if (btn) { btn.textContent = original; btn.disabled = false; }
    updateNewSearch();
  }
}
function confirmAndFocus() {
  const btn = event.target;
  const original = btn.textContent;
  btn.textContent = 'Loading...';
  btn.disabled = true;
  const problem = document.getElementById('problem');
  const section = document.getElementById('fault-section') || problem.closest('div');
  if (section) section.scrollIntoView({ behavior: 'smooth', block: 'center' });
  setTimeout(() => {
    problem.focus();
    btn.textContent = original;
    btn.disabled = false;
  }, 400);
}
function confirmVehicle() {
  if (!window.pendingVehicle) return;
  document.getElementById('problem').focus();
  alert('Vehicle confirmed. Describe the fault.');
}
// The car described by the manual pickers: {make, model, fuel, name, extra}
function manualVehicle() {
  const make = document.getElementById('make').value;
  const model = document.getElementById('model').value;
  const year = document.getElementById('year').value;
  const trimPick = document.getElementById('trim-pick');
  const trim = trimPick && !trimPick.hidden ? document.getElementById('trim').value : '';
  const fuel = document.getElementById('fuel').value;
  const engine = document.getElementById('engine').value;
  const extra = [fuel, engine ? engineLabel(engine) : '', trim].filter(Boolean).join(' · ');
  return { make, model, fuel, extra, name: (make + ' ' + model + ' ' + year).replace(/\s+/g, ' ').trim() };
}
// Year, fuel, engine and trim only refine the car that is already shown, so update it (and re-run the
// fault search if results are showing) instead of hiding everything. Make/model changes still clear.
function refreshShownCar() {
  const section = document.getElementById('vehicle-section');
  const shown = window.daVehicle && window.daVehicle.source === 'manual' && section && section.classList && !section.classList.contains('hidden');
  const v = shown ? manualVehicle() : null;
  if (!v || !v.make || !v.model) { clearSearchResults(); return; }
  window.daVehicle = lookupVehicle(v.make, v.model, v.fuel);
  document.getElementById('vehicle-name').textContent = v.name;
  document.getElementById('vehicle-extra').textContent = v.extra;
  const out = document.getElementById('output');
  const problem = document.getElementById('problem');
  if (out && out.classList && !out.classList.contains('hidden') && problem && String(problem.value || '').trim()) diagnose({ refresh: true });
  else if (window.daCommonFaults && typeof showCommonFaults === 'function') showCommonFaults({ refresh: true });
  if (typeof askUpdateCommonFaultsBtn === 'function') askUpdateCommonFaultsBtn();
}
function confirmManual() {
  const v = manualVehicle();
  if (!v.make || !v.model) { askStatus('error', 'Choose a make and a model, then press Use this car.'); focusEl(v.make ? 'model' : 'make'); return; }
  askStatus('', '');
  window.daVehicle = lookupVehicle(v.make, v.model, v.fuel);
  showVehicle(v.name, v.extra);
  const sec = document.getElementById('vehicle-section');
  scrollToEl(sec);
  setTimeout(() => focusEl('problem'), 200);
  updateNewSearch();
}
function askGarageFieldsFromSaved(car) {
  const extra = String((car && car.extra) || '');
  const parts = extra.split(/\s*·\s*/).map(function (part) { return part.trim(); }).filter(Boolean);
  let fuel = String((car && car.fuel) || '').trim();
  let engine = String((car && car.engine) || '').trim().replace(/L$/i, '');
  let trim = String((car && car.trim) || '').trim();
  if (!fuel && parts[0] && /^(Petrol|Diesel|Hybrid|Electric)$/i.test(parts[0])) fuel = parts[0].charAt(0).toUpperCase() + parts[0].slice(1).toLowerCase();
  if (fuel) fuel = fuel.charAt(0).toUpperCase() + fuel.slice(1).toLowerCase();
  if (!engine && parts[1]) engine = String(parts[1]).replace(/L$/i, '');
  if (!trim && parts[2]) trim = parts[2];
  let make = String((car && car.make) || '').trim();
  let model = String((car && car.model) || '').trim();
  let year = String((car && car.year) || '').trim();
  const name = String((car && car.name) || '').trim();
  if ((!make || !model || !year) && name) {
    const resolvedMake = daResolveMake(make || name);
    if (resolvedMake) {
      make = make || resolvedMake;
      const rest = name.replace(new RegExp('^' + resolvedMake.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), '').trim();
      const yearMatch = rest.match(/\b((?:19|20)\d{2})\b/);
      if (!year && yearMatch) year = yearMatch[1];
      const modelRaw = rest.replace(/\b(?:19|20)\d{2}\b/, '').trim();
      if (!model && modelRaw) model = daResolveModel(make, modelRaw) || modelRaw;
    }
  }
  if (make) make = daResolveMake(make) || make;
  if (make && model) model = daResolveModel(make, model) || model;
  return { make: make, model: model, year: year, fuel: fuel, engine: engine, trim: trim };
}
async function restoreSavedCar(car) {
  if (!car) return false;
  const reg = String(car.reg || '').trim();
  if (reg) {
    const box = document.getElementById('reg');
    if (box) box.value = formatRegInput(reg);
    if (typeof setMode === 'function') setMode('plate');
    await plateLookup();
    return true;
  }
  try { await ensureCatalog(); } catch (e) {}
  ensureTrims().catch(function () {});
  ensureMakesListed();
  const fields = askGarageFieldsFromSaved(car);
  if (!fields.make || !fields.model) {
    askStatus('error', 'That saved car is missing the make and model. Look it up again.');
    return false;
  }
  plateHint = null;
  if (typeof setMode === 'function') setMode('manual');
  const yearSel = document.getElementById('year');
  const makeSel = document.getElementById('make');
  const modelSel = document.getElementById('model');
  const fuelSel = document.getElementById('fuel');
  const engineSel = document.getElementById('engine');
  if (makeSel) makeSel.value = fields.make;
  onMakeChange();
  if (yearSel && fields.year) yearSel.value = fields.year;
  if (modelSel) modelSel.value = fields.model;
  onModelChange();
  if (fields.fuel && fuelSel) {
    fuelSel.value = fields.fuel;
    onFuelChange();
  }
  if (fields.engine && engineSel) {
    const sizes = Array.from(engineSel.options || []).map(function (opt) { return opt.value; }).filter(Boolean);
    const match = matchEngineSize(sizes, fields.engine) || (sizes.indexOf(fields.engine) >= 0 ? fields.engine : '') || fields.engine;
    engineSel.value = match;
    onEngineChange();
  }
  if (fields.trim) {
    const trimSel = document.getElementById('trim');
    const trimPick = document.getElementById('trim-pick');
    if (trimSel && trimPick && !trimPick.hidden) trimSel.value = fields.trim;
  }
  confirmManual();
  return true;
}
if (typeof window !== 'undefined') window.restoreSavedCar = restoreSavedCar;


// ===== Ask Toby fault engine (expand-200). Loads /data/index.json, /data/general.json and
// /data/faults/<make-slug>.json on demand; falls back to the embedded vehicleFaults + legacyCauses() if unavailable.
const DA_DATA_BASE = '/data/';
const daCache = { index: null, general: null, files: {} };
window.daVehicle = window.daVehicle || null;
function daSafeVehicleLabel(name) {
  const raw = String(name == null ? '' : name).trim();
  if (!raw) return '';
  const compact = raw.toUpperCase().replace(/[\s\-]+/g, '');
  const typed = ((document.getElementById('reg') && document.getElementById('reg').value) || '').toUpperCase().replace(/[\s\-]+/g, '');
  if (typed && compact === typed) return 'Unknown vehicle';
  // Whole label is a UK registration (the old fallback when the DVLA lookup returned no make, model or year).
  if (/^(?:[A-Z]{2}[0-9]{2}[A-Z]{3}|[A-Z][0-9]{1,3}[A-Z]{3}|[A-Z]{3}[0-9]{1,3}[A-Z]|[0-9]{1,4}[A-Z]{1,3})$/.test(compact)) return 'Unknown vehicle';
  return raw;
}
function daEsc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function daNorm(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]+/g, ''); }
async function daFetchJSON(path, ms) {
  if (location.protocol === 'file:') throw new Error('offline file');
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms || 8000);
  try {
    const res = await fetch(askAsset(DA_DATA_BASE + path), { signal: ctl.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally { clearTimeout(t); }
}
async function daCached(path) {
  if (!daCache.files[path]) daCache.files[path] = daFetchJSON(path).catch(e => { delete daCache.files[path]; throw e; });
  return daCache.files[path];
}
const DA_MAKE_PHRASES = [['MERCEDES BENZ','Mercedes'],['MERCEDES AMG','Mercedes'],['VW','Volkswagen'],['RANGE ROVER','Land Rover'],['ROLLS ROYCE','Rolls-Royce'],['DS AUTOMOBILES','DS'],['MG MOTOR UK','MG'],['MG MOTOR','MG'],['GREAT WALL','GWM'],['SSANG YONG','SsangYong']];
// ----- Text matching: lowercase, hyphens and punctuation to spaces, a few typos, a small synonym list -----
// daNormBase() is used for keywords and titles; daNormText() (typos fixed, synonyms appended) for what the user typed.
function daNormBase(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\u0027\u2019\u2018\u0060]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').replace(/\b(\d{1,2}) ?speed\b/g, '$1 speed').replace(/\s+/g, ' ').trim();
}
const DA_TYPOS = [[/\bnoice(s)?\b/g, 'noise$1'], [/\b(engien|enigne|egnine)\b/g, 'engine'], [/\bloosing\b/g, 'losing']];
const DA_SYNONYMS = [
  [/\b(oil use|burning oil|burns oil|burnt oil|uses oil|using oil|oil burning|oil usage)\b/, 'oil consumption'],
  [/\bcold start(s|ing)?\b|\bstart ?up\b/, 'start up']
];
function daNormText(s) {
  let x = daNormBase(s);
  DA_TYPOS.forEach(function (t) { x = x.replace(t[0], t[1]); });
  // Keep what was typed and add a second copy with the synonyms swapped in, so both "cold start" and "start up" can match
  let alt = x;
  DA_SYNONYMS.forEach(function (t) { alt = alt.replace(t[0], t[1]); });
  return alt === x ? x : x + '  ' + alt;
}
function daWords(s) { return String(s || '').toUpperCase().replace(/Ë/g, 'E').replace(/[^A-Z0-9]+/g, ' ').trim(); }
// Exact make matching (no substring search): the vehicle name must START with the whole make name (or a known alias).
function daResolveMake(raw) {
  const up = ' ' + daWords(raw) + ' ';
  if (up.trim() === '') return null;
  const pairs = Object.keys(vehicleData).map(m => [daWords(m), m]).concat(DA_MAKE_PHRASES).filter(p => vehicleData[p[1]]);
  pairs.sort((a, b) => b[0].length - a[0].length);
  for (const [w, m] of pairs) if (up.startsWith(' ' + w + ' ')) return m;
  return null;
}
function daResolveModel(make, raw) {
  if (!make || !raw || !vehicleData[make]) return null;
  const n = daNorm(raw);
  const models = Object.keys(vehicleData[make]).sort((a, b) => b.length - a.length);
  for (const m of models) if (daNorm(m) === n) return m;
  for (const m of models) if (n.startsWith(daNorm(m)) && daNorm(m).length >= 2) return m;
  return null;
}
function daFuel(raw) {
  const f = String(raw || '').toUpperCase();
  if (!f) return '';
  if (/HEAVY\s*OIL/.test(f)) return 'Diesel';
  if (/HYBRID/.test(f)) return 'Hybrid';
  if ((/PETROL/.test(f) || /DIESEL/.test(f)) && /ELECTRIC/.test(f)) return 'Hybrid';
  if (/ELECTRIC/.test(f)) return 'Electric';
  if (/DIESEL/.test(f)) return 'Diesel';
  if (/PETROL|GAS/.test(f)) return 'Petrol';
  return '';
}
function daCurrentVehicle() {
  const v = window.daVehicle || {};
  const name = (document.getElementById('vehicle-name').textContent || '');
  const make = daResolveMake(v.make || '') || daResolveMake(name);
  let model = v.model ? daResolveModel(make, v.model) : null;
  if (!model && make && v.source !== 'plate') {
    const rest = name.toUpperCase().replace(make.toUpperCase(), '').trim();
    model = daResolveModel(make, rest);
  }
  const yearEl = document.getElementById('year');
  const yearFromEl = yearEl && yearEl.value ? String(yearEl.value) : '';
  const year = yearFromEl || (v.year ? String(v.year) : '');
  const engineEl = document.getElementById('engine');
  const engineFromEl = engineEl && engineEl.value ? String(engineEl.value) : '';
  const dvla = window.daDvla && typeof window.daDvla === 'object' ? window.daDvla : {};
  const engine = engineFromEl || (v.engine ? String(v.engine) : '') || ccToLitres(dvla.engineSize || dvla.engineCapacity) || '';
  const monthMatch = String(dvla.monthOfFirstRegistration || '').match(/^(\d{4})-(\d{2})/);
  const month = monthMatch && String(year) === monthMatch[1] ? Number(monthMatch[2]) : 0;
  return { make, model, fuel: daFuel(v.fuel || (document.getElementById('fuel') && v.source === 'manual' ? document.getElementById('fuel').value : '')), name, year, engine, month };
}
// Symptom -> category rules, in priority order. Several can match; the first match is the primary category.
const DA_SYMPTOMS = [
  ['brakes', /\bbrak|hot wheel|wheel[a-z ]{0,25}\bhot\b|\bhot\b[a-z ]{0,15}(wheel|hub|rim|brake)|dragg|caliper|hand ?brake|parking brake|\bepb\b|\babs\b|brake pedal|burning smell from (a |the )?wheel/],
  ['ev', /\bcharg|\brange\b|\bev\b|high voltage|\bregen/],
  ['hybrid', /hybrid|ready light/],
  ['smoke', /smok/],
  ['starting', /won'?t start|wont start|will not start|no start|not start|non.?start|hard (to )?start|starting|crank|turn(s|ing)? over|flat battery|battery (is )?flat|dead battery|starter/],
  ['overheating', /overheat|over heat|temp(erature)?( gauge| warning| high|s? rising)|running hot|engine (is |gets |getting )?hot|steam|coolant/],
  ['boost', /boost|turbo|limp|lack of power|loss of power|no power|power loss|losing power|lost power|sluggish|underpower|\bpower\b|\bslow\b/],
  ['transmission', /\bgear|clutch|\bdsg\b|\bdct\b|gearbox|transmission|automatic|slipping|flywheel|\bdmf\b|judder (when )?pulling|reverse|\bcvt\b/],
  ['exhaust', /\bdpf\b|\begr\b|adblue|exhaust|emission|catalytic|\bcat\b|particulate|\bgpf\b/],
  ['knocking', /knock|clunk|\bbump|under (my |the )?seat|thud|\bbang|click(ing)? (when )?turning|\bclick/],
  ['steering', /steer|pulls? (to )?(the )?(left|right)|wander|track rod/],
  ['suspension', /suspension|bouncy|bouncing|sagging|sits low|shock absorber|\bspring|damper|leans?\b/],
  ['engine', /misfire|rough idle|idle|lumpy|stall|cut(s|ting)? out|hesitat|flat spot|\btick|tapping|oil light|oil pressure|timing|rattle (on|at) start|pinking|oil consumption/],
  ['fuel', /\bfuel|\bmpg\b|economy|petrol smell|diesel smell|smell of (petrol|diesel)/],
  ['hvac', /\ba\/?c\b|air ?con|aircon|heater|blower|demist|not cold|climate|no heat/],
  ['vibration', /vibrat|shake|shaking|shudder|wobble|judder/],
  ['noise', /whin|whistl|rattl|squeak|squeal|\bhum\b|humming|drone|droning|roar|grind|creak|scrap|noise/],
  ['leaks', /leak|drip|puddle/],
  ['wheels_tyres', /\btyre|\btire|puncture|tpms|alloy|wheel nut/],
  ['electrical', /electric(al|s)|battery|bulb|lights? (not|out)|headlight|window|central locking|\bfuse|alternator|wiper|horn|\bscreen|bluetooth|sensor|key fob|\bkey\b/],
  ['warning', /warning|\beml\b|engine light|check engine|dashboard light|light (is |came |has come )?on/],
  ['body', /\bdoor|\bboot\b|tailgate|water (in|inside|ingress)|damp|sunroof|\brust|mirror|bonnet/]
];
const DA_CAT_LABEL = { brakes:'Brakes', ev:'EV system', hybrid:'Hybrid system', smoke:'Smoke', starting:'Starting', overheating:'Overheating', boost:'Boost/power', transmission:'Transmission', exhaust:'Exhaust/emissions', knocking:'Knocking/clunks', steering:'Steering', suspension:'Suspension', engine:'Engine', fuel:'Fuel', hvac:'Heating/air-con', vibration:'Vibration', noise:'Noises', leaks:'Leaks', wheels_tyres:'Wheels/tyres', electrical:'Electrical', warning:'Warning lights', body:'Body' };
function daCategories(problem) { const n = daNormText(problem); return DA_SYMPTOMS.filter(([c, rx]) => rx.test(problem) || rx.test(n)).map(([c]) => c); }
function daExpandProblem(p) {
  let x = ' ' + daNormText(p) + ' ';
  if (DA_SYMPTOMS[0][1].test(p) && /hot/.test(p)) x += ' hot wheel wheel hot dragging ';
  if (/won'?t start|wont start|will not start|not start|no start/.test(p)) x += ' wont start no start ';
  if (/limp/.test(p)) x += ' limp lack of power ';
  return x;
}
// ----- Safety layer (rules from expand-200/safety/safety.json, injected by patch_master.py) -----
function daRx(p) { return p ? new RegExp(p, 'i') : null; }
let daSafetyRules = null;
function daSafetyCompile() {
  if (daSafetyRules || !DA_SAFETY) return daSafetyRules;
  const S = DA_SAFETY, R = { order: S.order, sys: {}, nd: {} };
  for (const k of S.order) {
    const v = S.systems[k], n = S.not_diy_rules[k];
    R.sys[k] = { cats: v.cats || [], title: daRx(v.title), fix: daRx(v.fix), rt: daRx(v.recall_text), ex: daRx(v.exclude) };
    R.nd[k] = { all: !!n.all, rx: daRx(n.rx || ''), keep: daRx(n.keep || '') };
  }
  R.urgent = (S.urgent || []).map(u => ({ id: u.id, q: daRx(u.query), pins: u.pin.map(daRx), banner: u.banner }));
  R.obd = ((S.obd && S.obd.rules) || []).map(r => ({ system: r.system, code: daRx(r.code), text: daRx(r.text) }));
  return (daSafetyRules = R);
}
function daIsRecall(e) { return !!(e && (e.recall || /^Recall:/.test(e.title || ''))); }
function daParseUkDate(value) {
  const m = String(value || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const day = Number(m[1]), month = Number(m[2]), year = Number(m[3]);
  if (!day || !month || month > 12 || day > 31 || year < 1900) return null;
  return { day: day, month: month, year: year };
}
function daRecallFitsYear(entry, year) {
  const y = Number(year);
  if (!Number.isInteger(y) || y < 1980) return true;
  if (!daIsRecall(entry)) return true;
  const rec = entry.recall && typeof entry.recall === 'object' ? entry.recall : {};
  const start = daParseUkDate(rec.buildStart);
  let end = daParseUkDate(String(rec.buildEnd || '').trim());
  const launch = daParseUkDate(rec.launch);
  if (!end && launch) {
    const launchYear = start ? Math.max(launch.year, start.year) : launch.year;
    end = { day: launch.day, month: launch.month, year: launchYear };
  }
  if (!start && !end) return true;
  if (start && y < start.year) return false;
  if (end && y > end.year) return false;
  return true;
}
function daFaultCueText(entry) {
  if (!entry) return '';
  return [entry.title, entry.fix, entry.applies].filter(Boolean).join(' ');
}
function daFaultFitText(entry) {
  if (!entry) return '';
  return [entry.title, entry.applies].filter(Boolean).join(' ');
}
function daFaultLooksIceOrHybrid(text) {
  return /\b(petrol|diesel|hybrid|phev|mhev|48\s*v|dpf|adblue|cdti|tdi|turbo d)\b/i.test(String(text || ''));
}
function daFaultLooksEvOnly(text) {
  const t = String(text || '');
  if (!t) return false;
  if (/\b(electric power steering|electric powered|electric windows?|electric parking|electric push-button|electrical)\b/i.test(t)
      && !/\b(corsa-e|e-208|onboard charger|traction battery)\b/i.test(t)
      && !/\bEV\b/.test(t)
      && !/\bF Electric\b/i.test(t)) {
    return false;
  }
  if (daFaultLooksIceOrHybrid(t) && !/\b(corsa-e|e-208|vivaro-e)\b/i.test(t)) return false;
  if (/\b(corsa-e|corsa e electric|e-208|e208|vivaro-e)\b/i.test(t)) return true;
  if (/\b(onboard charger|on-board charger)\b/i.test(t)) return true;
  if (/\b(hv battery|traction battery|high[- ]voltage battery)\b/i.test(t)) return true;
  if (/\bEV\b/.test(t)) return true;
  if (/\b(fully electric|battery electric|electric vehicle|electric only)\b/i.test(t)) return true;
  if (/\bElectric\b/.test(t) && /\b(\d+(?:\.\d+)?\s*kW|charger|traction|high[- ]voltage)\b/i.test(t)) return true;
  if (/\b(?:Corsa|Mokka|208|e-208)\s+F?\s*Electric\b/i.test(t)) return true;
  return false;
}
function daFaultEngineSizes(text) {
  const sizes = [];
  const source = String(text || '');
  const add = function (raw) {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0.6 && n <= 8.4 && sizes.indexOf(n) < 0) sizes.push(n);
  };
  const pair = /\b(\d\.\d)\s*\/\s*(\d\.\d)(?!\s*kW)/gi;
  let match;
  while ((match = pair.exec(source))) {
    const after = source.slice(match.index + match[0].length, match.index + match[0].length + 12);
    if (/^\s*(?:kW|kw|kWh|bar|mm|Nm|psi)\b/.test(after)) continue;
    add(match[1]);
    add(match[2]);
  }
  const re = /\b(\d\.\d)\s*(?:l\b|litre|liter)?\s*(?:turbo|tsi|tfsi|tdi|cdti|dci|hdi|puretech|ecoboost|tce|mpi|petrol|diesel)\b/gi;
  while ((match = re.exec(source))) add(match[1]);
  return sizes;
}
function daVehicleEngineLitres(veh) {
  const raw = veh && veh.engine != null ? String(veh.engine) : '';
  if (!raw || /electric/i.test(raw)) return 0;
  const fromCc = typeof ccToLitres === 'function' ? Number(ccToLitres(raw)) : 0;
  if (fromCc) return fromCc;
  const n = Number(String(raw).replace(/l$/i, ''));
  return Number.isFinite(n) && n > 0 && n < 12 ? n : 0;
}
const DA_GENERATION_YEARS = {
  corsa: { A: [1982, 1993], B: [1993, 2000], C: [2000, 2006], D: [2006, 2014], E: [2014, 2019], F: [2019, 2035] },
  astra: { G: [1998, 2004], H: [2004, 2010], J: [2009, 2015], K: [2015, 2021], L: [2021, 2035] },
  focus: { '1': [1998, 2004], '2': [2004, 2011], '3': [2011, 2018], '4': [2018, 2035] },
  fiesta: { '5': [2002, 2008], '6': [2008, 2017], '7': [2017, 2023], '8': [2022, 2035] },
  golf: { '4': [1997, 2003], '5': [2003, 2008], '6': [2008, 2012], '7': [2012, 2019], '8': [2019, 2035] },
  polo: { '4': [2001, 2009], '5': [2009, 2017], '6': [2017, 2035] },
  '3 series': {
    E21: [1975, 1983], E30: [1982, 1994], E36: [1990, 2000], E46: [1998, 2006],
    E90: [2005, 2013], E91: [2005, 2013], E92: [2006, 2013], E93: [2007, 2013],
    F30: [2012, 2019], F31: [2012, 2019], F34: [2013, 2019],
    G20: [2019, 2035], G21: [2019, 2035]
  },
  qashqai: { J10: [2007, 2014], J11: [2014, 2021], J12: [2021, 2035], '1': [2007, 2014], '2': [2014, 2021], '3': [2021, 2035] },
  hatch: { R50: [2001, 2006], R53: [2002, 2006], R56: [2006, 2013], F55: [2014, 2024], F56: [2014, 2024], F66: [2024, 2035] },
  a3: { '8L': [1996, 2003], '8P': [2003, 2013], '8V': [2012, 2020], '8Y': [2020, 2035] },
  '208': { '1': [2012, 2019], '2': [2019, 2035] },
  clio: { '1': [1991, 1998], '2': [1998, 2005], '3': [2005, 2012], '4': [2012, 2019], '5': [2019, 2035] }
};
const DA_GENERATION_CODES = {
  '3 series': ['E21', 'E30', 'E36', 'E46', 'E90', 'E91', 'E92', 'E93', 'F30', 'F31', 'F34', 'G20', 'G21'],
  qashqai: ['J10', 'J11', 'J12'],
  hatch: ['R50', 'R53', 'R56', 'F55', 'F56', 'F66'],
  a3: ['8L', '8P', '8V', '8Y']
};
const DA_MONTHS = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12
};
function daMonthNumber(raw) {
  return DA_MONTHS[String(raw || '').toLowerCase()] || 0;
}
function daYearFitsRange(year, start, end) {
  if (!year) return true;
  if (start && year < start) return false;
  if (end && year > end) return false;
  return true;
}
function daYearFitsCue(year, month, cue) {
  if (!year) return true;
  if (!daYearFitsRange(year, cue.start, cue.end)) return false;
  if (!month) return true;
  if (cue.start && year === cue.start && cue.startMonth && month < cue.startMonth) return false;
  if (cue.end && year === cue.end && cue.endMonth && month > cue.endMonth) return false;
  return true;
}
function daFaultYearCues(text) {
  const cues = [];
  const source = String(text || '');
  let match;
  const month = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  const preMonth = new RegExp('\\b(?:pre[- ]?|before\\s+)' + month + '\\.?\\s+((?:19|20)\\d{2})\\b', 'gi');
  while ((match = preMonth.exec(source))) {
    const m = daMonthNumber(match[1]);
    const year = Number(match[2]);
    cues.push({ start: 0, end: m > 1 ? year : year - 1, endMonth: m > 1 ? m - 1 : 12 });
  }
  const fromMonth = new RegExp('\\b(?:from|since)\\s+' + month + '\\.?\\s+((?:19|20)\\d{2})\\b', 'gi');
  while ((match = fromMonth.exec(source))) {
    cues.push({ start: Number(match[2]), end: 0, startMonth: daMonthNumber(match[1]) });
  }
  const afterMonth = new RegExp('\\bafter\\s+' + month + '\\.?\\s+((?:19|20)\\d{2})\\b', 'gi');
  while ((match = afterMonth.exec(source))) {
    const m = daMonthNumber(match[1]);
    const year = Number(match[2]);
    cues.push({ start: m < 12 ? year : year + 1, end: 0, startMonth: m < 12 ? m + 1 : 1 });
  }
  const untilMonth = new RegExp('\\b(?:until|up to|to)\\s+' + month + '\\.?\\s+((?:19|20)\\d{2})\\b', 'gi');
  while ((match = untilMonth.exec(source))) {
    cues.push({ start: 0, end: Number(match[2]), endMonth: daMonthNumber(match[1]) });
  }
  const plus = /\b((?:19|20)\d{2})\s*\+/g;
  while ((match = plus.exec(source))) cues.push({ start: Number(match[1]), end: 0 });
  const onwards = /\b((?:19|20)\d{2})\s*(?:onwards|onward)\b/gi;
  while ((match = onwards.exec(source))) cues.push({ start: Number(match[1]), end: 0 });
  const from = /\b(?:from|since)\s+((?:19|20)\d{2})\b/gi;
  while ((match = from.exec(source))) cues.push({ start: Number(match[1]), end: 0 });
  const pre = /\b(?:pre[- ]?|before\s+)((?:19|20)\d{2})\b/gi;
  while ((match = pre.exec(source))) cues.push({ start: 0, end: Number(match[1]) - 1 });
  const span = /\b((?:19|20)\d{2})\s*[-–]\s*((?:19|20)\d{2})\b/g;
  while ((match = span.exec(source))) cues.push({ start: Number(match[1]), end: Number(match[2]) });
  return cues;
}
function daFaultGenerationCues(text, model) {
  const cues = [];
  const source = String(text || '');
  const modelName = String(model || '').trim();
  if (modelName) {
    const escaped = modelName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const letter = new RegExp('\\b' + escaped + '\\s+([A-L])(?:\\s*/\\s*([A-L]))?\\b', 'gi');
    let match;
    while ((match = letter.exec(source))) {
      cues.push({ kind: 'letter', value: match[1].toUpperCase() });
      if (match[2]) cues.push({ kind: 'letter', value: match[2].toUpperCase() });
    }
    const mk = new RegExp('\\b' + escaped + '\\s+(?:mk|mark)\\s*([1-8])\\b', 'gi');
    while ((match = mk.exec(source))) cues.push({ kind: 'mk', value: match[1] });
  }
  const mkOnly = /\b(?:mk|mark)\s*([1-8])\b/gi;
  let mkMatch;
  while ((mkMatch = mkOnly.exec(source))) cues.push({ kind: 'mk', value: mkMatch[1] });
  const codes = DA_GENERATION_CODES[String(model || '').toLowerCase()] || [];
  codes.forEach(function (code) {
    const rx = new RegExp('\\b' + code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i');
    if (rx.test(source)) cues.push({ kind: 'code', value: code });
  });
  return cues;
}
function daGenerationFitsYear(model, cue, year) {
  const table = DA_GENERATION_YEARS[String(model || '').toLowerCase()];
  if (!table || !year) return true;
  const range = table[cue.value];
  if (!range) return true;
  return year >= range[0] && year <= range[1];
}
function daFaultFitsVehicle(entry, veh) {
  if (!entry) return true;
  veh = veh || {};
  const text = daFaultCueText(entry);
  const fitText = daFaultFitText(entry);
  const fuel = String(veh.fuel || '');
  const fuelsTagged = Array.isArray(entry.fuels) && entry.fuels.length;
  if ((fuel === 'Petrol' || fuel === 'Diesel') && !fuelsTagged && daFaultLooksEvOnly(text)) return false;
  const engine = daVehicleEngineLitres(veh);
  const sizes = daFaultEngineSizes(fitText);
  if (engine && sizes.length && !sizes.some(function (size) { return Math.abs(size - engine) < 0.06; })) return false;
  const year = Number(veh.year);
  const month = Number(veh.month) || 0;
  if (Number.isInteger(year) && year >= 1980) {
    const yearCues = daFaultYearCues(fitText);
    if (yearCues.length && !yearCues.some(function (cue) { return daYearFitsCue(year, month, cue); })) return false;
    const genCues = daFaultGenerationCues(fitText, veh.model);
    if (genCues.length && !genCues.some(function (cue) { return daGenerationFitsYear(veh.model, cue, year); })) return false;
  }
  return true;
}
// Mirrors safety.classify() in Python: pass 1 title, pass 2 category, pass 3 fix / recall defect text.
function daClassify(e) {
  const R = daSafetyCompile(); if (!R) return null;
  const title = String(e.title || ''), fix = String(e.fix || ''), rec = daIsRecall(e);
  const ok = (s, rx, ex) => !!(rx && rx.test(s) && !(ex && ex.test(s)));
  for (const k of R.order) { const r = R.sys[k]; if (ok(title, r.title, r.ex)) return k; }
  for (const k of R.order) { const r = R.sys[k]; if (r.cats.indexOf(e.category) >= 0 && !(r.ex && r.ex.test(title))) return k; }
  for (const k of R.order) {
    const r = R.sys[k]; if (r.ex && r.ex.test(title)) continue;
    if (ok(fix, r.fix, r.ex)) return k;
    if (rec && ok(title + ' ' + fix, r.rt, r.ex)) return k;
  }
  return null;
}
// Returns the entry with safety/warning (and Not-DIY where needed). Data entries already carry these; this covers the offline fallback lists.
function daSafetyOf(e) {
  if (!e || (e.safety && e.warning) || !daSafetyCompile()) return e;
  const sid = daClassify(e); if (!sid) return e;
  const c = Object.assign({}, e), R = daSafetyCompile();
  let notDiy = /^not diy/i.test(String(c.diy || '')) || daIsRecall(c);
  if (!notDiy) { const n = R.nd[sid]; if (!(n.keep && n.keep.test(c.title || '')) && (n.all || (n.rx && n.rx.test(c.title || '')))) { c.diy = DA_SAFETY.not_diy[sid]; notDiy = true; } }
  c.safety = sid;
  c.warning = (!notDiy && DA_SAFETY.warnings_diy_kept && DA_SAFETY.warnings_diy_kept[sid]) ? DA_SAFETY.warnings_diy_kept[sid] : DA_SAFETY.warnings[sid] + (notDiy || sid === 'hv' ? '' : DA_SAFETY.diy_kept_suffix);
  return c;
}
function daUrgentMatches(problem) { const R = daSafetyCompile(); const n = daNormText(problem); return R ? R.urgent.filter(u => u.q && (u.q.test(problem || '') || u.q.test(n))) : []; }
function daUrgentPin(e, urg) {
  if (!urg.length || daIsRecall(e)) return -1;
  for (let ui = 0; ui < urg.length; ui++) for (let pi = 0; pi < urg[ui].pins.length; pi++) if (urg[ui].pins[pi] && urg[ui].pins[pi].test(e.title || '')) return ui * 20 + pi;
  return -1;
}
function daObdSafety(code, d) {
  const R = daSafetyCompile(); if (!R || !code) return null;
  const txt = String((d && d.title) || '');
  for (const r of R.obd) if (r.code && r.code.test(code) && (!r.text || r.text.test(txt))) return { system: r.system, note: DA_SAFETY.obd.notes[r.system] };
  return null;
}
function daObdSafetyHtml(code, d) {
  const s = daObdSafety(code, d); if (!s) return '';
  return `<div data-da-safety="${daEsc(s.system)}" class="mt-2 rounded-lg border border-red-500/50 bg-red-500/10 px-3 py-2"><p class="text-xs text-red-100">⚠ ${daEsc(s.note)}</p></div>`;
}
function daOglHtml() {
  if (!DA_SAFETY) return '';
  const D = DA_SAFETY.disclaimer;
  return `Recall information: Contains public sector information licensed under the <a href="${daEsc(D.ogl_url)}" target="_blank" rel="noopener" class="underline">Open Government Licence v3.0</a> (DVSA vehicle recalls data).`;
}
function daSetBehind(inert) {
  if (!document.body) return;
  Array.from(document.body.children).forEach(function (node) {
    if (node.hasAttribute && node.hasAttribute('data-da-firstrun')) return;
    if (inert) node.setAttribute('inert', '');
    else node.removeAttribute('inert');
  });
}
function daInitDisclaimer() {
  const el = document.querySelector('[data-da-firstrun]'); if (!el) return;
  let ack = null; try { ack = localStorage.getItem(DA_DISCLAIMER_KEY); } catch (e) { ack = null; }
  if (!ack) {
    el.classList.remove('hidden');
    el.hidden = false;
    daSetBehind(true);
    const btn = el.querySelector('button');
    if (btn) btn.focus();
    el.addEventListener('keydown', function (e) {
      if (e.key === 'Tab') { e.preventDefault(); if (btn) btn.focus(); }
    });
  }
}
function daAckDisclaimer() {
  try { localStorage.setItem(DA_DISCLAIMER_KEY, new Date().toISOString()); } catch (e) {}
  const el = document.querySelector('[data-da-firstrun]');
  if (el) { el.classList.add('hidden'); el.hidden = true; }
  daSetBehind(false);
  const reg = document.getElementById('reg');
  if (reg) reg.focus();
}
const DA_DIFF = { 1: 'Easy', 2: 'Basic', 3: 'Intermediate', 4: 'Advanced', 5: 'Specialist' };
function daDiffFromCost(cost) {
  const nums = String(cost || '').replace(/,/g, '').match(/\d+/g);
  const hi = nums ? Math.max.apply(null, nums.map(Number)) : 0;
  return hi === 0 ? 2 : hi < 120 ? 2 : hi < 450 ? 3 : hi < 1000 ? 4 : 5;
}
function daStars(d) { d = Math.max(1, Math.min(5, d || 3)); return '★'.repeat(d) + '☆'.repeat(5 - d) + ' ' + DA_DIFF[d]; }
// Does a general entry's applicability (needs) conflict with a known fuel?
function daNeedsOk(needs, fuel) {
  if (!needs) return true;
  return needs.split('+').every(n => {
    if (!fuel) return true;
    if (n === 'ice' || n === 'turbo' || n === 'awd' || n === 'propshaft' || n === 'auto' || n === 'manual') return fuel !== 'Electric';
    if (n === 'petrol') return fuel === 'Petrol' || fuel === 'Hybrid';
    if (n === 'diesel') return fuel === 'Diesel';
    if (n === 'hybrid') return fuel === 'Hybrid';
    if (n === 'ev') return fuel === 'Electric';
    return true;
  });
}
function daCondOk(conds, fuel) {
  if (!fuel || !conds) return true;
  return conds.every(c => {
    if (c === 'ice' || c === 'turbo' || c === 'turbo_or_diesel' || c === 'awd' || c === 'propshaft' || c === 'auto' || c === 'manual') return fuel !== 'Electric';
    if (c === 'petrol') return fuel === 'Petrol' || fuel === 'Hybrid';
    if (c === 'diesel') return fuel === 'Diesel';
    if (c === 'hybrid') return fuel === 'Hybrid';
    if (c === 'ev') return fuel === 'Electric';
    return true;
  });
}
async function daLoadVehicleData(make, model) {
  const index = daCache.index || (daCache.index = await daCached('index.json'));
  const general = daCache.general || (daCache.general = await daCached(index.general || 'general.json'));
  const entry = index.makes && index.makes[make];
  if (!entry) return { index, general, makeData: null, modelData: null };
  const makeData = await daCached(entry.file);
  let modelData = null;
  if (model) {
    if (entry.split) { const mf = entry.models[model] && entry.models[model].file; if (mf) modelData = await daCached(mf); }
    else modelData = makeData.models && makeData.models[model];
  }
  return { index, general, makeData, modelData };
}
function daCandidates(d, veh) {
  const out = [];
  const gen = d.general.entries;
  const conds = d.general.conditions || {};
  const seen = new Set();
  const add = (e, extra) => { const key = (e.title || '').toLowerCase() + '|' + String(e.fix || '').slice(0, 40).toLowerCase(); if (seen.has(key)) return; seen.add(key); out.push(Object.assign({}, e, extra || {})); };
  if (d.modelData) for (const e of d.modelData.specific || []) {
    if (e.fuels && veh.fuel && e.fuels.indexOf(veh.fuel) < 0) continue;
    if (!daRecallFitsYear(e, veh.year)) continue;
    if (!daFaultFitsVehicle(e, veh)) continue;
    add(e);
  }
  const embedded = (typeof vehicleFaults !== 'undefined' && veh.make) ? Object.keys(vehicleFaults).find(k => k.toUpperCase() === veh.make.toUpperCase()) : null;
  for (const e of (d.makeData && d.makeData.makeFaults) || []) {
    if (!daFaultFitsVehicle(e, veh)) continue;
    add(e);
  }
  if (embedded) for (const key of Object.keys(vehicleFaults[embedded])) for (const e of vehicleFaults[embedded][key]) add(e, { category: key === 'knock_accel' ? 'knocking' : 'engine', type: 'make-specific', kw: key === 'knock_accel' ? ['knock','clunk','bump'] : ['egr','swirl','diesel'], sources: ['Earlier vehicle fault notes'], applies: key === 'diesel_common' ? 'Diesel versions only' : undefined });
  if (d.modelData) {
    for (const g of d.modelData.general || []) {
      const id = Array.isArray(g) ? g[0] : g; const cs = Array.isArray(g) ? g.slice(1) : [];
      const e = gen[id]; if (!e || !daCondOk(cs, veh.fuel)) continue;
      add(e, cs.length ? { applies: cs.map(c => conds[c] || c).join('; '), condFactor: 0.8 } : {});
    }
  } else {
    for (const id of Object.keys(gen)) { const e = gen[id]; if (!daNeedsOk(e.needs, veh.fuel)) continue; add(e, e.needs && e.needs !== 'all' && !veh.fuel ? { applies: 'Depends on the engine and gearbox fitted', condFactor: 0.8 } : {}); }
  }
  return out;
}
// Words that do not tell two fault titles apart when checking for near-duplicates
const DA_TITLE_NOISE = new Set(['worn', 'faulty', 'failing', 'failed', 'failure', 'damaged', 'broken', 'wear', 'fault', 'the', 'a', 'an', 'and', 'or', 'of', 'on', 'in', 'to']);
function daTitleTokens(t) { return daNormBase(t).split(' ').filter(w => w && !DA_TITLE_NOISE.has(w)).map(w => w.replace(/s$/, '')); }
// "Drop links" vs "Worn anti-roll bar drop links": the shorter title (2+ words) is contained in the longer one
function daNearDup(a, b) {
  const ta = daTitleTokens(a), tb = daTitleTokens(b);
  const [small, big] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  return small.length >= 2 && small.every(w => big.indexOf(w) >= 0);
}
function daRank(cands, problem, cats) {
  const px = daExpandProblem(problem);
  const whole = daNormBase(problem);
  const primary = cats[0];
  const scored = [];
  const urg = daUrgentMatches(problem);
  for (const e of cands) {
    const pin = daUrgentPin(e, urg);
    const isRecall = e.recall || /^Recall:/.test(e.title || '');
    const inCat = cats.length ? cats.indexOf(e.category) : 0;
    const kws = (e.kw || []).map(daNormBase).filter(Boolean);
    const kwHits = kws.filter(k => px.includes(k)).length;
    const titleHit = problem.length > 3 && px.includes(' ' + daNormBase(e.title) + ' ') ? 1 : 0;
    // An exact model-specific keyword (a whole multi-word phrase, or the whole problem text) outranks the legacy "like" scores
    const exact = e.type === 'model-specific' && !isRecall && kws.some(k => k === whole || (k.indexOf(' ') > 0 && px.includes(' ' + k + ' '))) ? 1 : 0;
    let s = (e.like || 10) * (e.condFactor || 1) + kwHits * 28 + titleHit * 40 + exact * 60;
    if (e.category === primary) s += 25; else if (inCat > 0) s -= 10;
    if (e.type === 'model-specific' && !isRecall) s += 18;
    if (e.type === 'make-specific') s += 10;
    if (isRecall) s -= 10;
    if (pin >= 0) { scored.push([100000 - pin * 100 + (e.like || 10), e, s]); continue; } // urgent safety symptom: pinned causes first
    if (!exact) {
      if (cats.length && inCat < 0 && kwHits < 2) continue;
      if (cats.length && inCat > 0 && kwHits < 1) continue;
      if (!cats.length && kwHits === 0) continue;
      if (isRecall && kwHits === 0 && !/recall/.test(problem)) { if (inCat !== 0) continue; }
    }
    scored.push([exact ? 10000 + s : s, e, s]);
  }
  scored.sort((a, b) => b[0] - a[0] || askCmp(a[1].title, b[1].title));
  const res = []; let recalls = 0;
  for (const [, e] of scored) {
    const r = e.recall || /^Recall:/.test(e.title || '');
    if (r && ++recalls > 2) continue;
    if (res.some(x => daNearDup(x.title, e.title))) continue;
    const pin = daUrgentPin(e, urg);
    res.push(pin >= 0 ? Object.assign({}, e, { urgentPin: pin }) : e);
    if (res.length >= 8) break;
  }
  return daOrderByCommon(res);
}
function daShownLike(c) {
  return Math.max(0, Math.min(100, Math.round(Number(c && c.like) || 0)));
}
// Highest displayed commonness first. Equal percentages keep the relevance order
// already on the list (keyword matches, category, and the same title tie-break).
function daOrderByCommon(list) {
  const rows = (list || []).map(function (item, index) { return { item: item, index: index }; });
  const pinned = function (r) { return !!(r.item && r.item.urgentPin != null); };
  // Urgent-safety pinned causes stay first, in their safety order; everything else follows by displayed commonness.
  const first = rows.filter(pinned).sort(function (a, b) { return a.item.urgentPin - b.item.urgentPin || a.index - b.index; });
  const rest = rows.filter(function (r) { return !pinned(r); }).sort(function (a, b) {
    return daShownLike(b.item) - daShownLike(a.item) || a.index - b.index;
  });
  return first.concat(rest).map(function (row) { return row.item; });
}
function daShow(s) {
  return daEsc(String(s == null ? '' : s).replace(/DA[-\s]?PERFORMANCE/gi, 'Ask Toby'));
}
function daSourceNote(sources) {
  const internal = /original|pre-existing|carried over|vehiclefaults|da[\s-]?performance|ask toby/i;
  const external = (sources || []).map(function (s) { return String(s || '').trim(); }).filter(function (s) { return s && !internal.test(s); });
  return external.length ? 'Based on published UK reports' : '';
}
function daSegs(like) {
  const on = Math.max(0, Math.min(10, Math.round((Number(like) || 0) / 10)));
  let html = '<span class="segs" aria-hidden="true">';
  for (let i = 0; i < 10; i++) html += '<i' + (i < on ? ' class="on"' : '') + '></i>';
  return html + '</span>';
}
function daCheckSteps(fix) {
  const text = String(fix || '').trim();
  if (!text) return [];
  const parts = text.split(/(?<=\.)\s+/).filter(Boolean).slice(0, 3);
  return parts.length ? parts : [text];
}
function askRememberReport(causes, info) {
  info = info || {};
  const problemEl = document.getElementById('problem');
  window.daLastReport = {
    causes: (causes || []).slice(),
    info: info,
    common: !!info.common,
    urgent: info.urgent || '',
    query: problemEl ? String(problemEl.value || '').trim() : '',
    generatedAt: new Date().toISOString()
  };
}
function askReportStamp(iso) {
  const d = iso ? new Date(iso) : new Date();
  if (isNaN(d.getTime())) return '';
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const pad = function (n) { return (n < 10 ? '0' : '') + n; };
  return d.getDate() + ' ' + months[d.getMonth()] + ' ' + d.getFullYear() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}
function askReportNa(value) {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  return text || 'N/A';
}
function askReportSlug(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
function askReportUrl() {
  const veh = typeof daCurrentVehicle === 'function' ? daCurrentVehicle() : {};
  const make = askReportSlug(veh && veh.make);
  const model = askReportSlug(veh && veh.model);
  if (make && model) return 'https://asktoby.co.uk/faults/' + make + '/' + model;
  if (make) return 'https://asktoby.co.uk/faults/' + make;
  return 'https://asktoby.co.uk';
}
function askFieldValue(id) {
  const el = document.getElementById(id);
  return el ? String(el.value || '').trim() : '';
}
function askReportVehicle() {
  const dvla = window.daDvla && typeof window.daDvla === 'object' ? window.daDvla : {};
  const veh = typeof daCurrentVehicle === 'function' ? daCurrentVehicle() : {};
  const stored = window.daVehicle || {};
  const year = askFieldValue('year') || (veh && veh.year) || dvla.year || dvla.yearOfManufacture || '';
  const enginePick = askFieldValue('engine');
  const engine = dvla.engineSize || dvla.engineCapacity || (enginePick ? engineLabel(enginePick) : '');
  const fuel = (veh && veh.fuel) || stored.fuel || askFieldValue('fuel') || dvla.fuel || dvla.fuelType || '';
  const trimPick = document.getElementById('trim-pick');
  const trim = trimPick && !trimPick.hidden ? askFieldValue('trim') : askFieldValue('trim');
  const mot = typeof askMotPill === 'function' ? askMotPill(dvla) : null;
  const tax = typeof askTaxPill === 'function' ? askTaxPill(dvla) : null;
  const ved = typeof askVedLabel === 'function' ? askVedLabel(dvla) : '';
  const co2 = dvla.co2Emissions != null && dvla.co2Emissions !== '' ? String(dvla.co2Emissions) + ' g/km' : '';
  return {
    make: (veh && veh.make) || stored.make || dvla.make || '',
    model: (veh && veh.model) || stored.model || dvla.model || '',
    year: year,
    engine: engine,
    fuel: fuel,
    trim: trim,
    registration: dvla.registration || askFieldValue('reg') || '',
    colour: dvla.colour ? String(dvla.colour).toLowerCase().replace(/\b[a-z]/g, function (ch) { return ch.toUpperCase(); }) : '',
    mot: mot ? mot.text : (dvla.motStatus || ''),
    tax: tax ? tax.text : (dvla.taxStatus || ''),
    co2: co2,
    ved: ved
  };
}
function askReportIsCommon() {
  const report = window.daLastReport || {};
  return !!(report.common || window.daCommonFaults);
}
function askReportIsObd() {
  const report = window.daLastReport || {};
  return !!report.obd;
}
function askReportTitle() {
  if (askReportIsObd()) return 'Vehicle OBD Code Report';
  return askReportIsCommon() ? 'Vehicle Common Faults Report' : 'Vehicle Diagnostic Report';
}
function askReportTypeLabel() {
  if (askReportIsObd()) return 'OBD code lookup';
  return askReportIsCommon() ? 'Common faults lookup' : 'Symptom diagnosis';
}
function askFindingPriority(cause) {
  if (!cause) return 'N/A';
  if (typeof daIsRecall === 'function' && daIsRecall(cause)) return 'Recall';
  if (cause.safety || (typeof askSafety === 'function' && askSafety(cause))) return 'Urgent Safety';
  return 'Common: ' + daShownLike(cause) + '%';
}
function askPrintPriorityClass(cause) {
  const label = askFindingPriority(cause);
  if (label === 'Recall') return 'print-priority print-priority-recall';
  if (label === 'Urgent Safety') return 'print-priority print-priority-urgent';
  return 'print-priority print-priority-common';
}
function askFindingChecks(cause) {
  if (!cause) return '';
  const bits = [];
  if (cause.fix) bits.push(String(cause.fix).trim());
  if (cause.warning) bits.push(String(cause.warning).trim());
  const cost = [];
  if (cause.cost) cost.push('Garage: ' + cause.cost);
  if (cause.diy) cost.push('DIY: ' + cause.diy);
  if (cost.length) bits.push(cost.join(' · '));
  return bits.filter(Boolean).join(' ');
}
function askClipShare(text, max) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return (space > 80 ? cut.slice(0, space) : cut).replace(/[.,;:]+$/, '') + '…';
}
function askReportCauses() {
  const report = window.daLastReport;
  if (report && Array.isArray(report.causes) && report.causes.length) return report.causes;
  return [];
}
function askShareText() {
  const report = window.daLastReport || {};
  const vehicle = askReportVehicle();
  const causes = askReportCauses();
  const name = [vehicle.make, vehicle.model, vehicle.year].filter(Boolean).join(' ')
    || ((document.getElementById('vehicle-name') && document.getElementById('vehicle-name').textContent) || '');
  const extraBits = [vehicle.fuel, vehicle.engine, vehicle.trim].filter(Boolean);
  const lines = [];
  lines.push('Ask Toby — ' + askReportTitle());
  lines.push(askReportUrl());
  lines.push('');
  lines.push('Vehicle');
  if (name) lines.push(name);
  if (extraBits.length) lines.push(extraBits.join(' · '));
  const idBits = [];
  if (vehicle.registration) idBits.push('Reg: ' + vehicle.registration);
  if (vehicle.colour) idBits.push('Colour: ' + vehicle.colour);
  if (idBits.length) lines.push(idBits.join(' · '));
  const motTax = [];
  if (vehicle.mot) motTax.push(vehicle.mot);
  if (vehicle.tax) motTax.push(vehicle.tax);
  if (vehicle.co2) motTax.push('CO2 ' + vehicle.co2);
  if (vehicle.ved) motTax.push(vehicle.ved);
  if (motTax.length) {
    lines.push('');
    lines.push('MOT / Tax');
    motTax.forEach(function (row) { lines.push(row); });
  }
  if (report.query && (askReportIsObd() || !askReportIsCommon())) {
    lines.push('');
    lines.push(askReportIsObd() ? 'OBD codes' : 'Symptom / Query');
    lines.push(report.query);
  }
  if (report.urgent) {
    lines.push('');
    lines.push('Urgent Safety');
    lines.push(String(report.urgent));
  }
  const heading = askReportIsObd() ? 'OBD codes' : (askReportIsCommon() ? 'Known common faults' : 'Diagnostic findings');
  lines.push('');
  lines.push(heading + (causes.length ? ' (' + causes.length + ')' : ''));
  if (!causes.length) {
    const out = document.getElementById('output');
    const titles = [];
    if (out && typeof out.querySelectorAll === 'function') {
      out.querySelectorAll('article.fault h3, .fault-title h3').forEach(function (node) {
        const title = String(node.textContent || '').trim();
        if (title) titles.push(title);
      });
    }
    titles.forEach(function (title, i) { lines.push((i + 1) + '. ' + title); });
  } else {
    causes.forEach(function (cause, i) {
      lines.push((i + 1) + '. ' + String(cause.title || 'Finding') + ' — ' + askFindingPriority(cause));
      const checks = askClipShare(askFindingChecks(cause), 220);
      if (checks) lines.push('   ' + checks);
    });
  }
  lines.push('');
  lines.push('Guidance only, not a diagnosis. Verify before repair.');
  lines.push(typeof askSharePageUrl === 'function' ? askSharePageUrl() : 'https://asktoby.co.uk');
  return lines.join('\n');
}
// Compact QR encoder: byte mode, ECC M, versions 1–10. Generated in JS so print works offline.
const ASK_QR_EXP = new Uint8Array(512);
const ASK_QR_LOG = new Uint8Array(256);
(function () {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    ASK_QR_EXP[i] = x;
    ASK_QR_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) ASK_QR_EXP[i] = ASK_QR_EXP[i - 255];
})();
const ASK_QR_M = [
  null,
  { data: 16, ec: 10, blocks: [16] },
  { data: 28, ec: 16, blocks: [28] },
  { data: 44, ec: 26, blocks: [44] },
  { data: 64, ec: 18, blocks: [32, 32] },
  { data: 86, ec: 24, blocks: [43, 43] },
  { data: 108, ec: 16, blocks: [27, 27, 27, 27] },
  { data: 124, ec: 18, blocks: [31, 31, 31, 31] },
  { data: 154, ec: 22, blocks: [38, 38, 39, 39] },
  { data: 182, ec: 22, blocks: [36, 36, 36, 37, 37] },
  { data: 216, ec: 26, blocks: [43, 43, 43, 43, 44] }
];
const ASK_QR_ALIGN = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const ASK_QR_FORMAT_M = [0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0];
function askQrMul(a, b) {
  if (!a || !b) return 0;
  return ASK_QR_EXP[ASK_QR_LOG[a] + ASK_QR_LOG[b]];
}
function askQrUtf8(text) {
  const raw = String(text || '');
  if (typeof TextEncoder === 'function') return Array.from(new TextEncoder().encode(raw));
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    let c = raw.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}
function askQrRs(data, ecLen) {
  let gen = [1];
  for (let i = 0; i < ecLen; i++) {
    const next = new Array(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j];
      next[j + 1] ^= askQrMul(gen[j], ASK_QR_EXP[i]);
    }
    gen = next;
  }
  const buf = data.concat(new Array(ecLen).fill(0));
  for (let i = 0; i < data.length; i++) {
    const factor = buf[i];
    if (!factor) continue;
    for (let j = 0; j < gen.length; j++) buf[i + j] ^= askQrMul(gen[j], factor);
  }
  return buf.slice(data.length);
}
function askQrVersion(byteLen) {
  for (let v = 1; v <= 10; v++) {
    const bits = ASK_QR_M[v].data * 8;
    if (4 + 8 + byteLen * 8 <= bits) return v;
  }
  return 10;
}
function askQrData(bytes, version) {
  const spec = ASK_QR_M[version];
  const bits = [];
  const push = function (value, len) {
    for (let i = len - 1; i >= 0; i--) bits.push((value >> i) & 1);
  };
  push(4, 4);
  push(bytes.length, 8);
  bytes.forEach(function (b) { push(b, 8); });
  const cap = spec.data * 8;
  const term = Math.min(4, cap - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let n = 0;
    for (let j = 0; j < 8; j++) n = (n << 1) | bits[i + j];
    data.push(n);
  }
  let pad = 0xec;
  while (data.length < spec.data) {
    data.push(pad);
    pad = pad === 0xec ? 0x11 : 0xec;
  }
  const blocks = [];
  let offset = 0;
  spec.blocks.forEach(function (size) {
    const slice = data.slice(offset, offset + size);
    offset += size;
    blocks.push({ data: slice, ec: askQrRs(slice, spec.ec) });
  });
  const out = [];
  const maxData = Math.max.apply(null, spec.blocks);
  for (let i = 0; i < maxData; i++) blocks.forEach(function (block) { if (i < block.data.length) out.push(block.data[i]); });
  for (let i = 0; i < spec.ec; i++) blocks.forEach(function (block) { out.push(block.ec[i]); });
  return out;
}
function askQrSize(version) { return 21 + (version - 1) * 4; }
function askQrBlank(size) {
  const grid = [];
  for (let r = 0; r < size; r++) grid.push(new Array(size).fill(null));
  return grid;
}
function askQrPlaceFinder(grid, row, col) {
  for (let r = -1; r <= 7; r++) {
    for (let c = -1; c <= 7; c++) {
      const rr = row + r, cc = col + c;
      if (rr < 0 || cc < 0 || rr >= grid.length || cc >= grid.length) continue;
      const on = r >= 0 && r <= 6 && c >= 0 && c <= 6 && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
      grid[rr][cc] = on ? 1 : 0;
    }
  }
}
function askQrPlaceAlign(grid, version) {
  const pos = ASK_QR_ALIGN[version] || [];
  for (let i = 0; i < pos.length; i++) {
    for (let j = 0; j < pos.length; j++) {
      const row = pos[i], col = pos[j];
      if (grid[row][col] != null) continue;
      for (let r = -2; r <= 2; r++) {
        for (let c = -2; c <= 2; c++) {
          grid[row + r][col + c] = (Math.max(Math.abs(r), Math.abs(c)) !== 1) ? 1 : 0;
        }
      }
    }
  }
}
function askQrReserveFormat(grid) {
  const size = grid.length;
  for (let i = 0; i < 9; i++) {
    if (grid[8][i] == null) grid[8][i] = 0;
    if (grid[i][8] == null) grid[i][8] = 0;
  }
  for (let i = 0; i < 8; i++) {
    if (grid[8][size - 1 - i] == null) grid[8][size - 1 - i] = 0;
    if (grid[size - 1 - i][8] == null) grid[size - 1 - i][8] = 0;
  }
  grid[size - 8][8] = 1;
}
function askQrPlaceVersion(grid, version) {
  if (version < 7) return;
  let bits = version << 12;
  let d = bits;
  for (let i = 0; i < 12; i++) {
    if (d & (1 << (17 - i))) d ^= 0x1f25 << (5 - i);
  }
  bits |= d & 0xfff;
  const size = grid.length;
  for (let i = 0; i < 18; i++) {
    const bit = (bits >> i) & 1;
    const a = Math.floor(i / 3), b = i % 3;
    grid[a][size - 11 + b] = bit;
    grid[size - 11 + b][a] = bit;
  }
}
function askQrMaskFn(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}
function askQrPlaceData(grid, data, remainder) {
  const size = grid.length;
  const bits = [];
  data.forEach(function (b) { for (let i = 7; i >= 0; i--) bits.push((b >> i) & 1); });
  for (let i = 0; i < remainder; i++) bits.push(0);
  let k = 0;
  let dir = -1;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < size; i++) {
      const row = dir < 0 ? size - 1 - i : i;
      for (let c = 0; c < 2; c++) {
        const cc = col - c;
        if (grid[row][cc] != null) continue;
        grid[row][cc] = bits[k] ? 1 : 0;
        k++;
      }
    }
    dir = -dir;
  }
}
function askQrApplyMask(grid, reserved, mask) {
  const size = grid.length;
  const out = askQrBlank(size);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const bit = grid[r][c] ? 1 : 0;
      out[r][c] = reserved[r][c] ? bit : (askQrMaskFn(mask, r, c) ? bit ^ 1 : bit);
    }
  }
  return out;
}
function askQrPlaceFormat(grid, mask) {
  const bits = ASK_QR_FORMAT_M[mask];
  const size = grid.length;
  const get = function (i) { return (bits >> (14 - i)) & 1; };
  for (let i = 0; i <= 5; i++) grid[8][i] = get(i);
  grid[8][7] = get(6);
  grid[8][8] = get(7);
  grid[7][8] = get(8);
  for (let i = 9; i <= 14; i++) grid[14 - i][8] = get(i);
  for (let i = 0; i <= 6; i++) grid[size - 1 - i][8] = get(i);
  for (let i = 7; i <= 14; i++) grid[8][size - 15 + i] = get(i);
  grid[size - 8][8] = 1;
}
function askQrPenalty(grid) {
  const size = grid.length;
  let score = 0;
  const runScore = function (line) {
    let run = 1;
    for (let i = 1; i < line.length; i++) {
      if (line[i] === line[i - 1]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  };
  for (let r = 0; r < size; r++) runScore(grid[r]);
  for (let c = 0; c < size; c++) {
    const col = [];
    for (let r = 0; r < size; r++) col.push(grid[r][c]);
    runScore(col);
  }
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
    }
  }
  const finder = [1, 0, 1, 1, 1, 0, 1];
  const hasFinder = function (line, i) {
    for (let k = 0; k < 7; k++) if (line[i + k] !== finder[k]) return false;
    const left = i >= 4 && line[i - 1] === 0 && line[i - 2] === 0 && line[i - 3] === 0 && line[i - 4] === 0;
    const right = i + 10 < line.length && line[i + 7] === 0 && line[i + 8] === 0 && line[i + 9] === 0 && line[i + 10] === 0;
    return left || right;
  };
  for (let r = 0; r < size; r++) {
    for (let c = 0; c <= size - 7; c++) if (hasFinder(grid[r], c)) score += 40;
  }
  for (let c = 0; c < size; c++) {
    const col = [];
    for (let r = 0; r < size; r++) col.push(grid[r][c]);
    for (let r = 0; r <= size - 7; r++) if (hasFinder(col, r)) score += 40;
  }
  let dark = 0;
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) dark += grid[r][c];
  const pct = (dark * 100) / (size * size);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}
function askQrModules(text) {
  const bytes = askQrUtf8(text).slice(0, 213);
  const version = askQrVersion(bytes.length);
  const size = askQrSize(version);
  const data = askQrData(bytes, version);
  const remainder = version >= 2 && version <= 6 ? 7 : 0;
  const base = askQrBlank(size);
  askQrPlaceFinder(base, 0, 0);
  askQrPlaceFinder(base, 0, size - 7);
  askQrPlaceFinder(base, size - 7, 0);
  for (let i = 8; i < size - 8; i++) {
    base[6][i] = i % 2 === 0 ? 1 : 0;
    base[i][6] = i % 2 === 0 ? 1 : 0;
  }
  askQrPlaceAlign(base, version);
  askQrReserveFormat(base);
  askQrPlaceVersion(base, version);
  const reserved = base.map(function (row) { return row.map(function (cell) { return cell != null; }); });
  askQrPlaceData(base, data, remainder);
  let best = null, bestScore = Infinity, bestMask = 0;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = askQrApplyMask(base, reserved, mask);
    askQrPlaceFormat(candidate, mask);
    const score = askQrPenalty(candidate);
    if (score < bestScore) { bestScore = score; best = candidate; bestMask = mask; }
  }
  void bestMask;
  return best;
}
function askQrSvg(text) {
  const modules = askQrModules(text);
  const size = modules.length;
  const quiet = 2;
  const dim = size + quiet * 2;
  let rects = '';
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) rects += '<rect x="' + (c + quiet) + '" y="' + (r + quiet) + '" width="1" height="1"/>';
    }
  }
  return '<svg class="print-qr" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + dim + ' ' + dim + '" width="86" height="86" role="img" aria-label="QR code for ' + daEsc(text) + '" shape-rendering="crispEdges"><rect width="' + dim + '" height="' + dim + '" fill="#fff"/> <g fill="#111">' + rects + '</g></svg>';
}
function askPrintPairRows(pairs) {
  let html = '';
  for (let i = 0; i < pairs.length; i += 2) {
    const left = pairs[i];
    const right = pairs[i + 1] || ['', ''];
    html += '<tr><td><span class="print-k">' + daEsc(left[0]) + ':</span> ' + daEsc(askReportNa(left[1])) + '</td>'
      + '<td><span class="print-k">' + daEsc(right[0]) + ':</span> ' + daEsc(askReportNa(right[1])) + '</td></tr>';
  }
  return html;
}
function askPrintFindingsTable(title, rows, stamp) {
  if (!rows.length) return '';
  let html = '<div class="print-section-bar"><strong>' + daEsc(title) + ' (' + rows.length + ')</strong><span>' + daEsc(stamp) + '</span></div>';
  html += '<table class="print-table print-findings"><thead><tr><th>Finding</th><th>Priority</th><th>Checks &amp; solutions</th></tr></thead><tbody>';
  rows.forEach(function (cause, i) {
    html += '<tr><td><strong>' + (i + 1) + '. ' + daEsc(cause.title || 'Finding') + '</strong></td>'
      + '<td><span class="' + askPrintPriorityClass(cause) + '">' + daEsc(askFindingPriority(cause)) + '</span></td>'
      + '<td>' + daEsc(askFindingChecks(cause) || 'N/A') + '</td></tr>';
  });
  html += '</tbody></table>';
  return html;
}
const ASK_WORKSHOP_KEY = 'asktoby-workshop';
function askWorkshopEmpty() {
  return { shopName: '', telephone: '', technician: '', notes: '' };
}
function askWorkshopLoad() {
  try {
    const parsed = JSON.parse(localStorage.getItem(ASK_WORKSHOP_KEY) || '{}');
    if (!parsed || typeof parsed !== 'object') return askWorkshopEmpty();
    return {
      shopName: String(parsed.shopName || '').trim(),
      telephone: String(parsed.telephone || '').trim(),
      technician: String(parsed.technician || '').trim(),
      notes: String(parsed.notes || '').trim()
    };
  } catch (e) {
    return askWorkshopEmpty();
  }
}
function askWorkshopSave(details) {
  const next = {
    shopName: String((details && details.shopName) || '').trim(),
    telephone: String((details && details.telephone) || '').trim(),
    technician: String((details && details.technician) || '').trim(),
    notes: String((details && details.notes) || '').trim()
  };
  try { localStorage.setItem(ASK_WORKSHOP_KEY, JSON.stringify(next)); } catch (e) {}
  return next;
}
function askWorkshopFilled(details) {
  const d = details || askWorkshopLoad();
  return !!(d.shopName || d.telephone || d.technician || d.notes);
}
function askWorkshopFormHtml() {
  const d = askWorkshopLoad();
  return '<details class="workshop-details" id="workshop-details">'
    + '<summary>Workshop details</summary>'
    + '<div class="workshop-fields">'
    + '<label>Shop Name <input id="workshop-shop" type="text" maxlength="80" value="' + daEsc(d.shopName) + '" /></label>'
    + '<label>Telephone <input id="workshop-phone" type="tel" maxlength="40" value="' + daEsc(d.telephone) + '" /></label>'
    + '<label>Technician Name <input id="workshop-tech" type="text" maxlength="80" value="' + daEsc(d.technician) + '" /></label>'
    + '<label>Notes <textarea id="workshop-notes" maxlength="240" rows="2">' + daEsc(d.notes) + '</textarea></label>'
    + '<button type="button" class="btn" id="workshop-save">Save workshop details</button>'
    + '</div></details>';
}
function askWorkshopReadForm() {
  const val = function (id) {
    const el = document.getElementById(id);
    return el ? String(el.value || '').trim() : '';
  };
  return askWorkshopSave({
    shopName: val('workshop-shop'),
    telephone: val('workshop-phone'),
    technician: val('workshop-tech'),
    notes: val('workshop-notes')
  });
}
function askPrintUrgentTable(report, urgent, stamp) {
  const rows = [];
  if (report && report.urgent) {
    rows.push({
      title: String(report.urgent),
      checks: 'Check before driving. If it does not feel safe, stop and recover the car.',
      banner: true
    });
  }
  (urgent || []).forEach(function (cause) {
    const title = String((cause && cause.title) || 'Finding');
    if (rows.some(function (row) { return String(row.title).toLowerCase() === title.toLowerCase(); })) return;
    rows.push({ title: title, checks: askFindingChecks(cause) || 'N/A', cause: cause });
  });
  if (!rows.length) return '';
  let html = '<div class="print-section-bar"><strong>Urgent Safety Warnings (' + rows.length + ')</strong><span>' + daEsc(stamp) + '</span></div>';
  html += '<table class="print-table print-findings"><thead><tr><th>Finding</th><th>Priority</th><th>Checks &amp; solutions</th></tr></thead><tbody>';
  rows.forEach(function (row, i) {
    const priority = row.banner ? 'Urgent Safety' : askFindingPriority(row.cause);
    const klass = row.banner ? 'print-priority print-priority-urgent' : askPrintPriorityClass(row.cause);
    html += '<tr><td><strong>' + (i + 1) + '. ' + daEsc(row.title) + '</strong></td>'
      + '<td><span class="' + klass + '">' + daEsc(priority) + '</span></td>'
      + '<td>' + daEsc(row.checks) + '</td></tr>';
  });
  html += '</tbody></table>';
  return html;
}
function askPrintWorkshopHtml(details) {
  if (!askWorkshopFilled(details)) return '';
  return '<table class="print-table print-workshop"><tbody>' + askPrintPairRows([
    ['Shop Name', details.shopName],
    ['Telephone', details.telephone],
    ['Technician Name', details.technician],
    ['Notes', details.notes]
  ]) + '</tbody></table>';
}
function askPrintReportHtml() {
  const report = window.daLastReport || {};
  const vehicle = askReportVehicle();
  const causes = askReportCauses();
  const stamp = askReportStamp(report.generatedAt);
  const url = askReportUrl();
  const workshop = askWorkshopLoad();
  const recalls = causes.filter(function (cause) { return typeof daIsRecall === 'function' && daIsRecall(cause); });
  const urgent = causes.filter(function (cause) {
    if (typeof daIsRecall === 'function' && daIsRecall(cause)) return false;
    return !!(cause && (cause.safety || (typeof askSafety === 'function' && askSafety(cause))));
  });
  const findings = causes.filter(function (cause) {
    if (typeof daIsRecall === 'function' && daIsRecall(cause)) return false;
    return !(cause && (cause.safety || (typeof askSafety === 'function' && askSafety(cause))));
  });
  const findingsTitle = askReportIsObd() ? 'OBD Codes' : (askReportIsCommon() ? 'Known Common Faults' : 'Diagnostic Findings');
  const query = askReportIsObd() ? (report.query || '') : (!askReportIsCommon() ? (report.query || '') : '');
  let html = '<article class="print-doc">';
  html += '<header class="print-head"><div class="print-head-main">';
  html += '<h1>' + daEsc(askReportTitle()) + '</h1>';
  html += '<p>Report Type: ' + daEsc(askReportTypeLabel()) + '</p>';
  html += '<p>Generated: ' + daEsc(stamp || 'N/A') + '</p>';
  if (query) html += '<p>' + (askReportIsObd() ? 'OBD codes: ' : 'Symptom / Query: ') + daEsc(query) + '</p>';
  html += '<p>Source: Ask Toby (asktoby.co.uk)</p>';
  html += '</div><div class="print-head-brand"><div class="print-brand-row"><img class="print-logo" src="/asktoby-badge.png" width="96" height="96" alt="Ask Toby logo" /><p class="print-wordmark">Ask Toby</p></div>' + askQrSvg(url) + '</div></header>';
  html += askPrintWorkshopHtml(workshop);
  html += '<table class="print-table print-vehicle"><tbody>' + askPrintPairRows([
    ['Make', vehicle.make],
    ['Model', vehicle.model],
    ['Year', vehicle.year],
    ['Engine / Displacement', vehicle.engine],
    ['Fuel Type', vehicle.fuel],
    ['Trim', vehicle.trim],
    ['Registration No.', vehicle.registration],
    ['Colour', vehicle.colour],
    ['MOT Status', vehicle.mot],
    ['Road Tax (VED)', vehicle.tax],
    ['CO2 Emissions', vehicle.co2],
    ['Est. Annual Tax', vehicle.ved]
  ]) + '</tbody></table>';
  html += askPrintUrgentTable(report, urgent, stamp);
  html += askPrintFindingsTable('DVSA Recalls', recalls, stamp);
  html += askPrintFindingsTable(findingsTitle, findings, stamp);
  const tech = workshop.technician ? daEsc(workshop.technician) : '';
  html += '<div class="print-signoff"><p>Customer Name: <span class="print-line"></span></p>'
    + '<p>Technician Name: <span class="print-line">' + tech + '</span></p>'
    + '<p>Date: <span class="print-line"></span></p></div>';
  html += '<p class="print-foot">Generated by Ask Toby · asktoby.co.uk · Diagnostic guidance only; verify before repair.</p>';
  html += '</article>';
  return html;
}
function askPreparePrintReport() {
  const html = askPrintReportHtml();
  const box = document.getElementById('print-report');
  if (!box) return html;
  box.innerHTML = html;
  box.hidden = false;
  if (box.removeAttribute) box.removeAttribute('hidden');
  if (box.classList) box.classList.remove('hidden');
  return html;
}
function askWaitForPrintLogo(timeoutMs) {
  const limit = timeoutMs || 400;
  return new Promise(function (resolve) {
    let done = false;
    const finish = function () { if (!done) { done = true; resolve(); } };
    const timer = setTimeout(finish, limit);
    const img = document.querySelector ? document.querySelector('#print-report img.print-logo, #print-report .print-logo') : null;
    if (!img) { clearTimeout(timer); finish(); return; }
    const ready = function () {
      const decode = typeof img.decode === 'function' ? img.decode() : Promise.resolve();
      Promise.resolve(decode).catch(function () {}).then(function () { clearTimeout(timer); finish(); });
    };
    if (img.complete && img.naturalWidth) { ready(); return; }
    if (typeof img.addEventListener === 'function') {
      img.addEventListener('load', ready);
      img.addEventListener('error', function () { clearTimeout(timer); finish(); });
    } else {
      ready();
    }
  });
}
async function askPrintResults() {
  if (document.getElementById('workshop-shop')) askWorkshopReadForm();
  askPreparePrintReport();
  await askWaitForPrintLogo(400);
  if (typeof window.print === 'function') window.print();
}
function askShowShareToast(message) {
  let toast = document.getElementById('share-toast');
  if (!toast && document.body && typeof document.createElement === 'function') {
    toast = document.createElement('span');
    toast.id = 'share-toast';
    toast.className = 'share-toast';
    if (typeof document.body.appendChild === 'function') document.body.appendChild(toast);
  }
  if (!toast) return;
  toast.textContent = message || 'Copied';
  toast.hidden = false;
  if (toast.classList) toast.classList.remove('hidden');
  if (!toast.style) toast.style = {};
  if (toast.style) {
    toast.style.display = 'block';
    toast.style.position = 'fixed';
    toast.style.left = '50%';
    toast.style.bottom = '24px';
    toast.style.transform = 'translateX(-50%)';
    toast.style.zIndex = '10000';
    toast.style.padding = '10px 14px';
    toast.style.borderRadius = '8px';
    toast.style.background = '#10151c';
    toast.style.color = '#d9ffe8';
    toast.style.fontWeight = '700';
    toast.style.boxShadow = '0 8px 24px rgba(0,0,0,.35)';
  }
  setTimeout(function () {
    toast.hidden = true;
    if (toast.classList) toast.classList.add('hidden');
    if (toast.style) toast.style.display = 'none';
  }, 3200);
}
function askShareCancelled(err) {
  return !!(err && (err.name === 'AbortError' || /cancel/i.test(String(err && err.message || ''))));
}
function askCopyWithTextarea(text) {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function' || !document.body) return false;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  if (area.style) {
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    area.style.top = '0';
  }
  if (typeof document.body.appendChild === 'function') document.body.appendChild(area);
  if (typeof area.focus === 'function') area.focus();
  if (typeof area.select === 'function') area.select();
  let copied = false;
  try { copied = typeof document.execCommand === 'function' && document.execCommand('copy'); } catch (e) { copied = false; }
  if (area.parentNode && typeof area.parentNode.removeChild === 'function') area.parentNode.removeChild(area);
  else if (document.body && typeof document.body.removeChild === 'function') document.body.removeChild(area);
  return !!copied;
}
function askShowSharePrompt(text) {
  if (typeof document !== 'undefined' && document.body && typeof document.createElement === 'function' && typeof document.body.appendChild === 'function') {
    let box = document.getElementById('share-copy-dialog');
    if (!box) {
      box = document.createElement('div');
      box.id = 'share-copy-dialog';
      box.setAttribute('role', 'dialog');
      if (box.style) {
        box.style.position = 'fixed';
        box.style.left = '16px';
        box.style.right = '16px';
        box.style.bottom = '16px';
        box.style.zIndex = '10001';
        box.style.padding = '12px';
        box.style.borderRadius = '10px';
        box.style.background = '#10151c';
        box.style.color = '#eef3f8';
      }
      const label = document.createElement('p');
      label.textContent = 'Copy this share text';
      const area = document.createElement('textarea');
      area.id = 'share-copy-text';
      area.readOnly = true;
      if (area.style) { area.style.width = '100%'; area.style.minHeight = '96px'; }
      const close = document.createElement('button');
      close.type = 'button';
      close.textContent = 'Close';
      close.addEventListener('click', function () { box.hidden = true; if (box.style) box.style.display = 'none'; });
      box.appendChild(label);
      box.appendChild(area);
      box.appendChild(close);
      document.body.appendChild(box);
    }
    const field = document.getElementById('share-copy-text');
    if (field) field.value = text;
    box.hidden = false;
    if (box.style) box.style.display = 'block';
    if (field && typeof field.focus === 'function') field.focus();
    if (field && typeof field.select === 'function') field.select();
    return;
  }
  if (typeof window !== 'undefined' && typeof window.prompt === 'function') window.prompt('Copy this share text', text);
}
function askCapacitorShare() {
  const cap = typeof window !== 'undefined' ? window.Capacitor : null;
  const plugins = cap && cap.Plugins ? cap.Plugins : null;
  return plugins && plugins.Share && typeof plugins.Share.share === 'function' ? plugins.Share : null;
}
async function shareResults() {
  const text = askShareText();
  const payload = {
    title: 'Ask Toby',
    text: text,
    url: (typeof askSharePageUrl === 'function' && askSharePageUrl()) || ((typeof location !== 'undefined' && location.href) ? location.href : ''),
    dialogTitle: 'Share Ask Toby results'
  };
  try {
    if (typeof window.askNativeShare === 'function') {
      const used = await window.askNativeShare(payload);
      if (used) return;
    }
  } catch (e) {
    if (askShareCancelled(e)) return;
  }
  try {
    const nativeShare = askCapacitorShare();
    if (nativeShare) {
      await nativeShare.share({ title: payload.title, text: payload.text, url: payload.url });
      return;
    }
  } catch (e) {
    if (askShareCancelled(e)) return;
  }
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      await navigator.share({ title: payload.title, text: payload.text, url: payload.url || undefined });
      return;
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return;
  }
  try {
    const secure = typeof window !== 'undefined' && window.isSecureContext;
    if (secure && typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      askShowShareToast('Copied');
      return;
    }
  } catch (e) {}
  if (askCopyWithTextarea(text)) {
    askShowShareToast('Copied');
    return;
  }
  askShowSharePrompt(text);
}
let partsConfigPromise = null;
let ASK_PARTS_CONFIG = (typeof AskTobyParts !== 'undefined' && AskTobyParts.defaultClientConfig)
  ? AskTobyParts.defaultClientConfig()
  : null;
function ensurePartsConfig() {
  if (partsConfigPromise) return partsConfigPromise;
  partsConfigPromise = fetch(askApi('/api/config-public'), { cache: 'no-store' }).then(function (res) {
    if (!res || !res.ok) throw new Error('parts config');
    return res.json();
  }).then(function (cfg) {
    if (cfg && typeof cfg === 'object') ASK_PARTS_CONFIG = cfg;
    return ASK_PARTS_CONFIG;
  }).catch(function () {
    partsConfigPromise = null;
    return ASK_PARTS_CONFIG;
  });
  return partsConfigPromise;
}
function askPartsVehicle() {
  const report = typeof askReportVehicle === 'function' ? askReportVehicle() : {};
  const enginePick = askFieldValue('engine');
  return {
    make: report.make || '',
    model: report.model || '',
    year: report.year || '',
    engine: enginePick || report.engine || ''
  };
}
function askPartsEsc(s) {
  return typeof daEsc === 'function' ? daEsc(s) : String(s == null ? '' : s);
}
let askPartsPanelSeq = 0;
function askPartsRowHtml(cause) {
  if (typeof AskTobyParts === 'undefined' || !AskTobyParts.partsOffer) return '';
  const offer = AskTobyParts.partsOffer(cause, askPartsVehicle(), ASK_PARTS_CONFIG);
  if (!offer || !offer.links.length) return '';
  askPartsPanelSeq += 1;
  const panelId = 'parts-panel-' + askPartsPanelSeq;
  const buttons = offer.links.map(function (link) {
    return '<a class="parts-btn" href="' + askPartsEsc(link.url) + '" target="_blank" rel="sponsored noopener">' + askPartsEsc(link.name) + '</a>';
  }).join('');
  const text = (ASK_PARTS_CONFIG && ASK_PARTS_CONFIG.disclosure) || AskTobyParts.DISCLOSURE
    || 'Ad: these are paid links. Ask Toby may earn a small commission if you buy, at no extra cost to you.';
  return '<div class="parts-find">'
    + '<button type="button" class="parts-toggle" aria-expanded="false" aria-controls="' + panelId + '">'
    + 'Find this part · Ad<span class="parts-chevron" aria-hidden="true"></span></button>'
    + '<div class="parts-panel" id="' + panelId + '" hidden>'
    + '<p class="parts-query">' + askPartsEsc(offer.query) + '</p>'
    + '<div class="parts-find-btns">' + buttons + '</div>'
    + '<p class="parts-disclose">' + askPartsEsc(text) + '</p></div></div>';
}
function askToggleParts(btn) {
  if (!btn) return;
  const box = btn.closest ? btn.closest('.parts-find') : null;
  const panel = box && box.querySelector ? box.querySelector('.parts-panel') : null;
  const open = btn.getAttribute('aria-expanded') === 'true';
  btn.setAttribute('aria-expanded', open ? 'false' : 'true');
  if (panel) panel.hidden = open;
  if (box && box.classList) box.classList.toggle('is-open', !open);
}
function askPartsDisclosureHtml() {
  return '';
}
function daRender(causes, info) {
  const out = document.getElementById('output');
  const intro = document.getElementById('intro');
  if (intro) intro.classList.add('hidden');
  if (!out) return;
  info = info || {};
  causes = daOrderByCommon((causes || []).map(daSafetyOf));
  if (window.daMotHistory) causes = askApplyMotFlags(causes, window.daMotHistory);
  if (!causes.length) {
    window.daLastReport = null;
    out.innerHTML = '<div class="empty"><p class="empty-title">Nothing lined up for that.</p><p>Add when it happens — cold, accelerating, braking, turning — and any warning lights.</p></div>';
    out.classList.remove('hidden');
    if (typeof askBindFolds === 'function') askBindFolds(out);
    return;
  }
  askRememberReport(causes, info);
  const cats = askSort((info.cats || []).map(c => DA_CAT_LABEL[c] || c));
  const L = DA_SAFETY ? DA_SAFETY.labels : {};
  const safetyCount = causes.filter(c => c && (c.safety || askSafety(c))).length;
  let html = '<p class="briefing">Fault results<small>TOBY’S BRIEFING</small></p>';
  if (info.urgent) {
    html += '<div class="safety urgent"><strong>Urgent Safety</strong> <span class="urgent-verdict">Check before driving</span> '
      + daShow(info.urgent)
      + ' <strong>Toby’s tip:</strong> If it doesn’t feel safe, stop and get the car recovered.</div>';
  }
  html += '<div class="summary"><p class="kicker">Toby’s Top Check</p><h2>' + (info.common ? 'Common faults' : 'Most likely causes') + '</h2>'
    + (info.note ? '<p>' + daShow(info.note) + '</p>' : '')
    + (cats.length ? '<p class="fine">Matched ' + daShow(cats.join(', ')) + '</p>' : '')
    + (safetyCount && !info.urgent ? '<p class="safety"><strong>See a professional.</strong> Something in this list is safety-critical. Those cards are a garage job, not a driveway job.</p>' : '')
    + '<p class="fine">Guidance only, not a diagnosis. Prices are typical UK ranges, not a quote.</p></div>';
  causes.forEach((c, i) => {
    const kind = c.safety || askSafety(c);
    const badge = c.type === 'model-specific' ? 'This model' : c.type === 'make-specific' ? 'This make' : c.type === 'general' ? 'Common fault' : '';
    const diff = c.difficulty || daDiffFromCost(c.cost);
    const like = daShownLike(c);
    const src = (c.type !== 'general' || c.sourced) ? daSourceNote(c.sources) : '';
    const cat = DA_CAT_LABEL[c.category] || '';
    const meta = [i === 0 ? 'Most likely' : ('Rank ' + (i + 1)), badge, cat].filter(Boolean).join(' · ');
    const notDiy = /^not diy/i.test(String(c.diy || '')) || !!kind && /^not diy/i.test(String(c.diy || ''));
    const diyText = /^not diy/i.test(String(c.diy || '')) ? c.diy : (kind && !c.diy ? 'Not a DIY job' : (c.diy || '—'));
    const hideDiyPrice = /^not diy/i.test(String(diyText));
    const steps = i === 0 ? daCheckSteps(c.fix) : [];
    html += '<article class="fault' + (kind ? ' is-safety' : '') + (i === 0 ? ' is-top' : '') + '">'
      + '<div class="fault-top"><span class="rank">' + (i + 1) + '</span>'
      + '<div class="fault-title"><h3>' + daShow(c.title) + '</h3>'
      + (c.motFlag ? '<span class="mot-flag" title="' + daShow(c.motNote || '') + '">Flagged on recent MOT</span>' : '')
      + '<p class="fine">' + daShow(meta) + '</p>' + daSegs(like) + '</div>'
      + '<div class="gauge" data-pct="' + like + '" role="img" aria-label="Common: ' + like + '%"><span class="gauge-face"><span class="gauge-num">' + like + '%</span><span class="fine">Common</span></span></div></div>'
      + (c.warning ? '<p class="safety"><strong>' + daShow(L[c.safety] || 'See a professional.') + '</strong> ' + daShow(c.warning) + '</p>' : (kind ? askSafetyHtml(kind) : ''))
      + (c.applies ? '<p class="applies">' + daShow(c.applies) + '</p>' : '')
      + '<p class="fix">' + daShow(c.fix) + '</p>'
      + (steps.length ? '<div class="chk"><p class="h">Proven Check</p>' + steps.map(function (step, n) { return '<p class="fine">' + (n + 1) + '. ' + daShow(step) + '</p>'; }).join('') + (c.fix ? '<p class="fine"><strong>Mechanic’s tip:</strong> ' + daShow(c.fix) + '</p>' : '') + '</div>' : '')
      + '<div class="costs"><div><span>Garage</span><strong>' + daShow(c.cost || '—') + '</strong></div>'
      + '<div><span>DIY</span><strong>' + (hideDiyPrice ? daShow(diyText) : daShow(diyText)) + '</strong></div></div>'
      + '<p class="fine"><span class="diff-meter" aria-hidden="true">' + [1, 2, 3, 4, 5].map(function (n) { return '<i' + (n <= diff ? ' class="on"' : '') + '></i>'; }).join('') + '</span> Difficulty: ' + daShow(DA_DIFF[diff] || '') + (c.difficulty ? '' : ' (estimated)') + '</p>'
      + (src ? '<p class="fine">' + daShow(src) + '</p>' : '')
      + askPartsRowHtml(c)
      + '</article>';
  });
  html += askPartsDisclosureHtml(causes);
  if (causes.some(daIsRecall)) html += '<p class="fine">' + daOglHtml() + '</p>';
  html += '<div class="result-actions" id="result-actions">'
    + '<button type="button" class="btn btn-share" id="share-results">Share</button>'
    + '<button type="button" class="btn btn-print" id="print-results">Print / Save PDF</button>'
    + askWorkshopFormHtml()
    + '<span class="share-toast" id="share-toast" hidden>Copied</span>'
    + '</div>';
  out.innerHTML = html;
  if (typeof askUpdateShareUrl === 'function') askUpdateShareUrl();
  if (typeof out.querySelectorAll === 'function') {
    out.querySelectorAll('.gauge').forEach(function (gauge) {
      if (gauge.style && gauge.style.setProperty) gauge.style.setProperty('--pct', gauge.getAttribute('data-pct') || '0');
    });
  }
  out.classList.remove('hidden');
  if (typeof askBindFolds === 'function') askBindFolds(out);
}
// Legacy embedded fallback (used if /data cannot be loaded). Category-aware; uses vehicleFaults[make] where it has data.
function legacyCauses(problem, make, fuel) {
  const vf = (make && typeof vehicleFaults !== 'undefined') ? vehicleFaults[Object.keys(vehicleFaults).find(k => k.toUpperCase() === make.toUpperCase())] : null;
  const urgF = daUrgentMatches(problem);
  if (urgF.length && DA_URGENT_FALLBACK) { // urgent safety symptom offline: same pinned causes as the full database (copied from general.json at build time)
    const outU = [], seenU = new Set();
    for (const u of urgF) for (const e of (DA_URGENT_FALLBACK[u.id] || [])) if (!seenU.has(e.title) && daNeedsOk(e.needs, fuel)) { seenU.add(e.title); outU.push(e); }
    if (outU.length) return outU.map(function (e, i) { return Object.assign({}, e, { urgentPin: i }); });
  }
  const cats = daCategories(problem);
  const has = c => cats.indexOf(c) >= 0;
  if (has('brakes')) {
    if (/hot|dragg|stick|bind|burning/.test(problem)) return [
      {title:"Seized brake caliper or slide pins", like:45, fix:"Caliper piston or slide pins seized so the pad stays on the disc and the wheel runs hot. Free off or replace the caliper and pins, renew pads if glazed and bleed.", cost:"£150–£300", diy:"£50–£100", difficulty:3},
      {title:"Electric parking brake (EPB) not releasing", like:35, fix:"EPB motor or caliper mechanism not releasing fully on a rear wheel. Read EPB codes, use service mode and replace the motor or caliper.", cost:"£150–£400", diy:"£40–£150", difficulty:3},
      {title:"Handbrake cable binding (cable handbrakes)", like:25, fix:"Cable seized so the rear brake stays partly on. Free off or replace and adjust.", cost:"£80–£180", diy:"£20–£50", difficulty:2},
      {title:"Collapsed flexible brake hose", like:20, fix:"Hose holds pressure on one caliper. Replace hose and bleed.", cost:"£60–£150", diy:"£15–£40", difficulty:3},
      {title:"Failing wheel bearing", like:15, fix:"A worn bearing can make the hub hot and noisy. Check for play and replace.", cost:"£100–£250", diy:"£20–£60", difficulty:3}];
    return [
      {title:"Worn brake pads", like:72, fix:"Pads worn down to metal. Replace pads on both sides of the axle and inspect discs for scoring or lip. Check pad wear sensors if fitted.", cost:"£120–£250", diy:"£40–£80", difficulty:2},
      {title:"Worn or scored brake discs", like:55, fix:"Discs have a lip or deep scoring. Replace discs and pads together. Measure disc thickness against minimum.", cost:"£180–£350", diy:"£60–£120", difficulty:2},
      {title:"Sticking caliper", like:28, fix:"Caliper piston or slide pins seized. Free or replace caliper, replace pads and check discs. Bleed brakes after.", cost:"£150–£300", diy:"£50–£100", difficulty:3},
      {title:"Contaminated pads", like:15, fix:"Oil or grease on pads. Replace pads and clean disc faces. Find and fix the source of contamination.", cost:"£100–£200", diy:"£30–£60", difficulty:2}];
  }
  if (has('ev') || (fuel === 'Electric' && (has('overheating') || has('starting')))) return [
    {title:"Charging or charge port fault", like:35, fix:"Try another charger and cable, check the charge port pins and lock, and fit the latest software update.", cost:"£0–£300", diy:"£0–£50", difficulty:2},
    {title:"12V battery flat on an EV", like:30, fix:"The 12V battery powers the car up; when weak the EV will not turn on or charge. Test and replace it.", cost:"£80–£200", diy:"£60–£150", difficulty:1},
    {title:"Battery thermal system fault", like:20, fix:"Battery cooling pump, chiller or valve fault limits charging and power. EV specialist diagnosis.", cost:"£400–£1,500", diy:"£0", difficulty:5}];
  if (has('starting')) return [
    {title:"Battery", like:40, fix:"Battery weak or flat. Load test and replace if needed.", cost:"£80–£180", diy:"£50–£150"},
    {title:"Starter motor", like:30, fix:"Starter failing. Test and replace.", cost:"£120–£300", diy:"£30–£80"},
    {title:"Fuel delivery", like:20, fix:"No fuel pressure. Check pump, relay, and filter.", cost:"£100–£350", diy:"£20–£80"}];
  if (has('knocking') && !/click(ing)? (when )?turning|\bclick/.test(problem)) return (vf && vf.knock_accel) || vehicleFaults.default.knock_accel;
  if (has('smoke')) return [{title:"Oil burning", like:40, fix:"Check turbo seals or valve guides.", cost:"£200–£800", diy:"£50–£200"}, {title:"Coolant burning", like:35, fix:"Check head gasket.", cost:"£400–£1200", diy:"£100–£300"}, {title:"Fuel rich", like:25, fix:"Check injectors and sensors.", cost:"£100–£400", diy:"£30–£100"}];
  if (has('exhaust') && vf && vf.diesel_common) return vf.diesel_common;
  if (has('boost')) return [{title:"Boost leak", like:48, fix:"Inspect pipes.", cost:"£100–£280", diy:"£20–£60"}, {title:"Actuator", like:28, fix:"Test actuator.", cost:"£180–£450", diy:"£50–£120"}];
  if (/click|turning/.test(problem)) return [{title:"Outer CV joint", like:84, fix:"Replace CV or driveshaft.", cost:"£180–£380", diy:"£50–£140"}];
  if (has('overheating')) return [{title:"Thermostat", like:46, fix:"Replace thermostat.", cost:"£80–£170", diy:"£15–£40"}, {title:"Water pump", like:30, fix:"Replace pump.", cost:"£180–£480", diy:"£50–£120"}];
  if (has('starting')) return [
    {title:"Battery", like:40, fix:"Battery weak or flat. Load test and replace if needed.", cost:"£80–£180", diy:"£50–£150"},
    {title:"Starter motor", like:30, fix:"Starter failing. Test and replace.", cost:"£120–£300", diy:"£30–£80"},
    {title:"Fuel delivery", like:20, fix:"No fuel pressure. Check pump, relay, and filter.", cost:"£100–£350", diy:"£20–£80"}];
  if (has('transmission')) {
    if (/clutch|slipping/.test(problem)) return [
      {title:"Worn clutch", like:55, fix:"Clutch disc worn. Replace clutch kit.", cost:"£400–£900", diy:"£100–£250"},
      {title:"Hydraulic", like:25, fix:"Clutch master or slave cylinder. Replace and bleed.", cost:"£100–£250", diy:"£20–£60"}];
    return [
      {title:"Gear linkage", like:40, fix:"Linkage worn or misadjusted. Adjust or replace.", cost:"£80–£200", diy:"£10–£40"},
      {title:"Synchro", like:30, fix:"Synchro worn. Gearbox repair needed.", cost:"£400–£1200", diy:"£100–£300"}];
  }
  if (/rattle|heat shield/.test(problem)) return [
    {title:"Loose heat shield", like:60, fix:"Heat shield bolts loose or shield cracked. Tighten or replace shield.", cost:"£40–£120", diy:"£5–£20"},
    {title:"Exhaust hanger", like:25, fix:"Exhaust rubber hanger broken. Replace hanger.", cost:"£30–£80", diy:"£5–£15"}];
  if (/whine|whining/.test(problem)) return [
    {title:"Power steering pump", like:40, fix:"Low fluid or failing pump. Check fluid level and condition.", cost:"£150–£400", diy:"£20–£80"},
    {title:"Alternator bearing", like:30, fix:"Alternator bearing worn. Replace alternator.", cost:"£150–£350", diy:"£40–£100"},
    {title:"Wheel bearing", like:25, fix:"Wheel bearing worn. Replace bearing.", cost:"£100–£250", diy:"£20–£60"}];
  if (has('vibration')) return [
    {title:"Wheel balance", like:45, fix:"Wheels out of balance. Balance all four wheels.", cost:"£20–£60", diy:"£0"},
    {title:"Worn tyre", like:30, fix:"Tyre damaged or uneven wear. Replace tyre.", cost:"£60–£150", diy:"£40–£120"},
    {title:"Driveshaft", like:20, fix:"Driveshaft or CV joint worn. Inspect and replace.", cost:"£150–£400", diy:"£40–£120"}];
  if (has('leaks')) return [
    {title:"Oil leak", like:40, fix:"Check sump, rocker cover, and seals. Identify source and repair.", cost:"£80–£400", diy:"£10–£80"},
    {title:"Coolant leak", like:35, fix:"Check hoses, radiator, and water pump. Pressure test system.", cost:"£60–£300", diy:"£10–£50"},
    {title:"Fuel leak", like:20, fix:"Check fuel lines and injectors. Repair immediately.", cost:"£50–£200", diy:"£10–£40"}];
  if (/stall|cut out/.test(problem)) return [
    {title:"Idle control", like:35, fix:"Dirty throttle body or faulty IAC. Clean throttle body.", cost:"£50–£150", diy:"£5–£15"},
    {title:"Crank sensor", like:30, fix:"Crankshaft position sensor failing. Replace sensor.", cost:"£80–£200", diy:"£15–£40"},
    {title:"Fuel pump", like:25, fix:"Fuel pump weak or failing. Test pressure and replace.", cost:"£150–£400", diy:"£40–£100"}];
  if (/hesitat|flat spot/.test(problem)) return [
    {title:"MAF sensor", like:35, fix:"Dirty or failing MAF. Clean or replace.", cost:"£80–£200", diy:"£5–£40"},
    {title:"Spark plugs", like:30, fix:"Worn plugs. Replace plugs.", cost:"£60–£150", diy:"£15–£40"},
    {title:"Fuel filter", like:20, fix:"Blocked fuel filter. Replace filter.", cost:"£40–£100", diy:"£10–£30"}];
  if (/rough idle|lumpy/.test(problem)) return [
    {title:"Vacuum leak", like:40, fix:"Intake or vacuum hose leak. Smoke test and repair.", cost:"£50–£200", diy:"£5–£30"},
    {title:"Dirty throttle", like:30, fix:"Throttle body carboned. Clean throttle body.", cost:"£40–£100", diy:"£5–£15"},
    {title:"Ignition", like:25, fix:"Worn plugs or coils. Replace as needed.", cost:"£60–£250", diy:"£15–£80"}];
  if (has('warning')) return [
    {title:"Scan for codes", like:50, fix:"Read fault codes with scanner. Address the specific code.", cost:"£40–£80", diy:"£0–£30"},
    {title:"Sensor fault", like:30, fix:"Common sensors: O2, MAF, coolant temp. Test and replace.", cost:"£60–£200", diy:"£10–£50"}];
  if (has('hvac')) return [
    {title:"Low refrigerant", like:50, fix:"System low on gas. Leak test and regas.", cost:"£60–£150", diy:"£20–£40"},
    {title:"Compressor", like:25, fix:"Compressor failing. Replace compressor and regas.", cost:"£300–£700", diy:"£80–£200"}];
  if (/grind|squeal|squeak/.test(problem)) return legacyCauses('brake ' + problem, make);
  return [
    {title:"More information needed", like:20, fix:"Add when it happens (cold/hot, accelerating, braking, turning), any warning lights, and what you hear/smell/feel.", cost:"—", diy:"—"},
    {title:"Basic checks first", like:15, fix:"Check fluid levels, listen for the noise location, note any recent work, and scan for fault codes.", cost:"£50–£120", diy:"£0–£20"}];
}
function daCommonFaultList(cands) {
  const prepared = (cands || []).map(daSafetyOf);
  const safety = prepared.filter(function (entry) { return entry && entry.safety; })
    .sort(function (a, b) { return daShownLike(b) - daShownLike(a) || askCmp(a.title, b.title); })
    .map(function (entry, index) { return Object.assign({}, entry, { urgentPin: index }); });
  const rest = prepared.filter(function (entry) { return !(entry && entry.safety); });
  const ordered = daOrderByCommon(safety.concat(rest));
  const out = [];
  for (let i = 0; i < ordered.length; i++) {
    if (out.some(function (seen) { return daNearDup(seen.title, ordered[i].title); })) continue;
    out.push(ordered[i]);
  }
  return out;
}
async function showCommonFaults(opts) {
  const refresh = !!(opts && opts.refresh === true);
  if (commonFaultsBusy || diagnoseBusy) return;
  const veh = daCurrentVehicle();
  if (!veh.make || !veh.model) {
    askUpdateCommonFaultsBtn();
    return;
  }
  if (!refresh) {
    const allowed = await askCreditGate('diagnosis');
    if (!allowed) return;
  }
  commonFaultsBusy = true;
  const btn = document.getElementById('common-faults-btn');
  const orig = btn ? btn.textContent : '';
  if (btn) { btn.textContent = 'Loading faults…'; btn.disabled = true; }
  askStatus('wait', 'Checking the common faults for this car…', 'result-status');
  let causes = [];
  let note = '';
  try {
    await Promise.all([
      ensureCatalog().catch(function () {}),
      ensureFaults().catch(function () {}),
      ensureSafety().catch(function () {}),
      ensurePartsConfig().catch(function () {})
    ]);
    const d = await daLoadVehicleData(veh.make, veh.model);
    const cands = daCandidates(d, veh);
    const specific = cands.filter(function (entry) {
      return entry && (entry.type === 'model-specific' || entry.type === 'make-specific' || daIsRecall(entry));
    });
    const researched = specific.some(function (entry) { return entry && (entry.type === 'model-specific' || daIsRecall(entry)); });
    causes = daCommonFaultList(specific.length ? specific : cands);
    const total = d.modelData ? d.modelData.count : causes.length;
    const label = researched
      ? 'common faults for this car'
      : 'General common faults (model-specific research not yet available for this car)';
    note = veh.make + ' ' + veh.model + (total ? ' · ' + total + ' fault entries on file' : '') + (veh.fuel ? ' · ' + veh.fuel : '') + ' · ' + label;
  } catch (e) {
    causes = [];
    note = veh.make + ' ' + veh.model + ' · common fault list not available right now';
  }
  daRender(causes, { vehicle: veh.name || '', cats: [], note: note, common: true });
  askStatus('', '', 'result-status');
  window.daCommonFaults = true;
  commonFaultsBusy = false;
  if (btn) { btn.textContent = orig || 'View common faults'; btn.disabled = false; }
  if (!refresh) scrollToEl(document.getElementById('output'));
  updateNewSearch();
}
function askPrefersReducedMotion() {
  try {
    return typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (e) {
    return false;
  }
}
function askClearSymptomWarning(box) {
  const warns = [];
  const primary = document.getElementById('symptom-warning');
  if (primary) warns.push(primary);
  if (typeof document.querySelectorAll === 'function') {
    Array.prototype.forEach.call(document.querySelectorAll('.symptom-warning'), function (node) {
      if (warns.indexOf(node) < 0) warns.push(node);
    });
  }
  warns.forEach(function (warn) {
    warn.hidden = true;
    warn.textContent = '';
    if (warn.classList) warn.classList.add('hidden');
  });
  if (box) {
    box.removeAttribute('aria-invalid');
    if (box.classList) box.classList.remove('is-invalid', 'is-shake');
  }
  const home = document.getElementById('problem-home');
  if (home && home !== box) {
    home.removeAttribute('aria-invalid');
    if (home.classList) home.classList.remove('is-invalid', 'is-shake');
  }
}
function askWarnEmptySymptom(box) {
  const message = 'Tell me what the car is doing — a noise, a warning light, or when it happens — then press Ask Toby.';
  const target = box || document.getElementById('problem') || document.getElementById('problem-home');
  askStatus('', '', 'result-status');
  let warn = null;
  if (target && target.parentNode && typeof target.parentNode.querySelector === 'function') {
    warn = target.parentNode.querySelector('.symptom-warning');
  }
  if (!warn) warn = document.getElementById('symptom-warning');
  if (!warn && target && target.parentNode && typeof document.createElement === 'function') {
    warn = document.createElement('p');
    warn.id = 'symptom-warning';
    warn.className = 'symptom-warning';
    warn.setAttribute('role', 'alert');
    if (target.nextSibling) target.parentNode.insertBefore(warn, target.nextSibling);
    else target.parentNode.appendChild(warn);
  }
  if (warn) {
    warn.hidden = false;
    if (warn.classList) warn.classList.remove('hidden');
    warn.textContent = message;
  }
  if (target) {
    target.setAttribute('aria-invalid', 'true');
    const described = target.getAttribute ? String(target.getAttribute('aria-describedby') || '') : '';
    const warnId = (warn && warn.id) || 'symptom-warning';
    if (described.indexOf(warnId) < 0) {
      target.setAttribute('aria-describedby', (described ? described + ' ' : '') + warnId);
    }
    if (target.classList) {
      target.classList.add('is-invalid');
      target.classList.remove('is-shake');
      if (!askPrefersReducedMotion()) {
        void target.offsetWidth;
        target.classList.add('is-shake');
      }
    }
    if (target.focus) target.focus();
  }
}
async function diagnose(opts) {
  const refresh = !!(opts && opts.refresh === true);
  const problemBox = document.getElementById('problem');
  const problem = problemBox ? String(problemBox.value || '').trim().toLowerCase() : '';
  if (diagnoseBusy) return;
  if (!problem) {
    askWarnEmptySymptom(problemBox);
    return;
  }
  diagnoseBusy = true;
  window.daCommonFaults = false;
  askClearSymptomWarning(problemBox);
  if (!refresh) {
    const allowed = await askCreditGate('diagnosis');
    if (!allowed) {
      diagnoseBusy = false;
      return;
    }
  }
  askStatus('wait', 'Checking the fault list…', 'result-status');
  await Promise.all([
    ensureCatalog().catch(function () {}),
    ensureFaults().catch(function () {}),
    ensureSafety().catch(function () {}),
    ensurePartsConfig().catch(function () {})
  ]);
  const veh = daCurrentVehicle();
  const cats = daCategories(problem);
  const btn = document.getElementById('diagnose-btn');
  const orig = btn ? btn.textContent : '';
  if (btn) { btn.textContent = 'Asking Toby…'; btn.disabled = true; }
  let causes = null, note = '';
  try {
    if (veh.make) {
      const d = await daLoadVehicleData(veh.make, veh.model);
      if (d.makeData || d.general) {
        const cands = daCandidates(d, veh);
        causes = daRank(cands, problem, cats);
        if (!causes.length && cats.length) causes = daRank(cands, problem, []);
        if (!causes.length) causes = legacyCauses('', veh.make);
        const total = d.modelData ? d.modelData.count : null;
        note = (veh.model ? veh.make + ' ' + veh.model : veh.make + ' (model not known, showing make and general faults)') + (total ? ' · ' + total + ' fault entries on file' : '') + (veh.fuel ? ' · ' + veh.fuel : '');
      }
    } else {
      const index = daCache.index || (daCache.index = await daCached('index.json'));
      const general = daCache.general || (daCache.general = await daCached(index.general || 'general.json'));
      const gc = daCandidates({ general, makeData: null, modelData: null }, veh);
      causes = daRank(gc, problem, cats);
      if (!causes.length && cats.length) causes = daRank(gc, problem, []);
      if (!causes.length) causes = legacyCauses('', null);
      note = 'General faults (choose a vehicle for model-specific results)';
    }
  } catch (e) { causes = null; }
  if (!causes || !causes.length) {
    causes = legacyCauses(problem, veh.make, veh.fuel);
    note = (veh.make ? veh.make + ' · ' : '') + 'basic fault list (full fault database not available right now)';
  }
  const urgentNow = daUrgentMatches(problem);
  daRender(causes, { vehicle: veh.name || '', cats, note, urgent: urgentNow.length ? urgentNow[0].banner : '' });
  askStatus('', '', 'result-status');
  diagnoseBusy = false;
  if (btn) { btn.textContent = orig || 'Ask Toby'; btn.disabled = false; }
  const vName = daSafeVehicleLabel(document.getElementById('vehicle-name').textContent);
  if (vName && !refresh) saveToHistory({ vehicle: vName, problem: problem, time: Date.now() });
  if (!refresh) scrollToEl(document.getElementById('output'));
  updateNewSearch();
}
if (typeof document !== 'undefined') daInitDisclaimer();
function askNormalizeObdCode(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[\s-]+/g, '');
}
function askResolveObdCode(code, codes) {
  const normalized = askNormalizeObdCode(code);
  if (!normalized || !codes) return '';
  if (Object.prototype.hasOwnProperty.call(codes, normalized)) return normalized;
  if (/^[PCBU][0-9A-F]{4}[0-9A-Z]{2}$/.test(normalized)) {
    const base = normalized.slice(0, 5);
    if (Object.prototype.hasOwnProperty.call(codes, base)) return base;
  }
  return '';
}
function askObdCodeLooksValid(code) {
  return /^[PCBU][0-9A-F]{4}([0-9A-Z]{2})?$/.test(String(code || ''));
}
function askParseObdCodes(raw) {
  const seen = [];
  String(raw || '').toUpperCase().split(/[^A-Z0-9]+/).forEach(function (part) {
    const code = askNormalizeObdCode(part);
    if (!code) return;
    if (seen.indexOf(code) < 0) seen.push(code);
  });
  return seen;
}
function askObdCardHtml(code, d) {
  if (!d) {
    return '<div class="obd-card"><p class="kicker">' + askEsc(code) + '</p><p class="empty-title">I don’t have ' + askEsc(code) + ' on file.</p><p>Check the letter and four digits. Or describe the symptom and I’ll rank likely faults instead.</p></div>';
  }
  const obdSafe = typeof daObdSafety === 'function' ? daObdSafety(code, d) : null;
  const kind = askSafety({ title: d.title, advice: d.advice, category: '' });
  return '<div class="obd-card"><p class="kicker">' + askEsc(code) + '</p><h3>' + askEsc(d.title) + '</h3>'
    + (obdSafe ? '<p class="safety"><strong>See a professional.</strong> ' + daShow(obdSafe.note) + '</p>' : (kind ? askSafetyHtml(kind) : ''))
    + '<p>' + askEsc(d.advice) + '</p>'
    + '<p class="fine">Code meanings are general. They are not a diagnosis for this car.</p></div>';
}
function askRememberObdReport(rows, query) {
  const causes = (rows || []).map(function (row) {
    return {
      title: row.code + (row.data && row.data.title ? ' — ' + row.data.title : ''),
      fix: row.data ? String(row.data.advice || '') : 'Not on file',
      like: 0,
      cost: '',
      diy: ''
    };
  });
  window.daLastObdCodes = (rows || []).map(function (row) { return row.code; });
  window.daLastReport = {
    causes: causes,
    info: { obd: true },
    common: false,
    obd: true,
    urgent: '',
    query: query || '',
    generatedAt: new Date().toISOString()
  };
}
async function lookupOBD() {
  if (obdBusy) return;
  const input = document.getElementById('obd-code');
  const typed = askParseObdCodes(input && input.value);
  if (input && typed.length) input.value = typed.join(', ');
  if (!typed.length) {
    askStatus('error', 'Type a code, like P0420, then press Explain the code.');
    if (input) { input.setAttribute('aria-invalid', 'true'); input.focus(); }
    return;
  }
  const invalid = typed.filter(function (code) { return !askObdCodeLooksValid(code); });
  if (invalid.length === typed.length) {
    askStatus('error', 'OBD codes look like P0420: the letter P, B, C or U, then four characters (digits, or A–F). A 2-character suffix is also accepted. Check it and try again.');
    if (input) { input.setAttribute('aria-invalid', 'true'); input.focus(); }
    return;
  }
  const codesWanted = typed.filter(askObdCodeLooksValid);
  obdBusy = true;
  if (input) input.removeAttribute('aria-invalid');
  const obdAllowed = await askCreditGate('obd');
  if (!obdAllowed) {
    obdBusy = false;
    return;
  }
  const obdBtn = document.getElementById('obd-submit');
  const obdLabel = obdBtn ? obdBtn.textContent : '';
  if (obdBtn) { obdBtn.disabled = true; obdBtn.textContent = 'Looking it up…'; }
  askStatus('wait', codesWanted.length > 1 ? 'Looking up ' + codesWanted.length + ' codes…' : 'Looking up ' + codesWanted[0] + '…');
  const rows = [];
  try {
    await ensureSafety().catch(function () {});
    for (let i = 0; i < codesWanted.length; i++) {
      const code = codesWanted[i];
      const shard = await ensureObdShard(code.slice(0, 3));
      const resolved = askResolveObdCode(code, shard);
      rows.push({ code: resolved || code, data: resolved ? shard[resolved] : null });
    }
  } catch (e) {
    askStatus('error', 'The code list didn’t load. Check your connection and try again.');
    obdBusy = false;
    if (obdBtn) { obdBtn.disabled = false; obdBtn.textContent = obdLabel || 'Explain the code'; }
    return;
  }
  obdBusy = false;
  if (obdBtn) { obdBtn.disabled = false; obdBtn.textContent = obdLabel || 'Explain the code'; }
  askStatus(invalid.length ? 'error' : '', invalid.length ? 'Some entries were not OBD codes and were skipped: ' + invalid.join(', ') : '');
  const box = document.getElementById('obd-result');
  let html = rows.map(function (row) { return askObdCardHtml(row.code, row.data); }).join('');
  html += '<div class="result-actions" id="obd-result-actions">'
    + '<button type="button" class="btn btn-share" id="share-results">Share</button>'
    + '<button type="button" class="btn btn-print" id="print-results">Print / Save PDF</button>'
    + askWorkshopFormHtml()
    + '<span class="share-toast" id="share-toast" hidden>Copied</span>'
    + '</div>';
  box.innerHTML = html;
  box.classList.remove('hidden');
  askRememberObdReport(rows, codesWanted.join(', '));
  if (typeof askUpdateShareUrl === 'function') askUpdateShareUrl();
  if (typeof askBindFolds === 'function') askBindFolds(box);
  scrollToEl(box);
  updateNewSearch();
}

function saveToHistory(entry) {
  if (entry && entry.vehicle && typeof daSafeVehicleLabel === 'function') entry.vehicle = daSafeVehicleLabel(entry.vehicle);
  let history = loadHistory();
  history.unshift(entry);
  if (history.length > 50) history = history.slice(0, 50);
  try { localStorage.setItem('ask-toby-history', JSON.stringify(history)); } catch (e) {}
}
function loadHistory() {
  let raw = null;
  try { raw = localStorage.getItem('ask-toby-history') || localStorage.getItem('da-history'); } catch (e) {}
  let history = [];
  try { const parsed = JSON.parse(raw || '[]'); history = Array.isArray(parsed) ? parsed : []; } catch (e) { history = []; }
  if (typeof daSafeVehicleLabel === 'function') {
    history = history.map(h => {
      if (!h || !h.vehicle) return h;
      const safe = daSafeVehicleLabel(h.vehicle);
      return safe === h.vehicle ? h : Object.assign({}, h, { vehicle: safe });
    });
  }
  return history;
}

function showHistory() {
  const history = loadHistory();
  const el = document.getElementById('garage-history');
  el.classList.remove('hidden');
  if (!history.length) {
    el.innerHTML = '<div class="empty"><p class="empty-title">Nothing saved on this device yet.</p><p>When you ask about a fault, the last few stay here, in this browser only.</p></div>';
    if (typeof askBindFolds === 'function') askBindFolds(el);
    return;
  }
  const ordered = history.slice().sort(function (a, b) {
    return askCmp(a && a.vehicle, b && b.vehicle) || askCmp(a && a.problem, b && b.problem);
  });
  el.innerHTML = ordered.map(h => {
    let when = '';
    if (h.time) {
      const dt = new Date(h.time);
      if (!isNaN(dt.getTime())) when = dt.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    }
    return '<article class="history-item"><h3>' + askEsc(h.vehicle || 'Car') + '</h3><p>' + askEsc(h.problem || '') + '</p>'
      + (when ? '<p class="fine">' + askEsc(when) + '</p>' : '') + '</article>';
  }).join('');
  if (typeof askBindFolds === 'function') askBindFolds(el);
}

let touchStartX = 0;
const modeTabs = document.querySelector('.modes');
if (modeTabs) {
  modeTabs.addEventListener('touchstart', e => { touchStartX = e.touches[0].clientX; }, { passive: true });
  modeTabs.addEventListener('touchend', e => {
    const diff = e.changedTouches[0].clientX - touchStartX;
    if (Math.abs(diff) < 50) return;
    const modes = ['plate','manual','obd'];
    const current = document.getElementById('mode-plate').classList.contains('hidden')
      ? (document.getElementById('mode-manual').classList.contains('hidden') ? 'obd' : 'manual') : 'plate';
    const idx = modes.indexOf(current);
    if (diff < 0 && idx < modes.length - 1) setMode(modes[idx + 1]);
    if (diff > 0 && idx > 0) setMode(modes[idx - 1]);
  });
  modeTabs.addEventListener('keydown', e => {
    const list = Array.from(modeTabs.querySelectorAll('[role="tab"]'));
    const idx = list.indexOf(document.activeElement);
    if (idx < 0) return;
    let next = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = list[(idx + 1) % list.length];
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = list[(idx - 1 + list.length) % list.length];
    else if (e.key === 'Home') next = list[0];
    else if (e.key === 'End') next = list[list.length - 1];
    else return;
    e.preventDefault();
    setMode(next.id.replace('tab-', ''));
    next.focus();
  });
}

function wireUi() {
  askListen('tab-plate', 'click', function () { setMode('plate'); });
  askListen('tab-manual', 'click', function () { setMode('manual'); });
  askListen('tab-obd', 'click', function () { setMode('obd'); });
  askListen('plate-form', 'submit', function (e) { e.preventDefault(); plateLookup(); });
  askListen('reg', 'input', function () {
    const box = document.getElementById('reg');
    if (!box) return;
    const next = formatRegInput(box.value);
    if (next !== box.value) box.value = next;
  });
  askListen('obd-form', 'submit', function (e) { e.preventDefault(); lookupOBD(); });
  askListen('year', 'change', function () {
    onYearChange();
    const make = document.getElementById('make');
    if (make && !make.value) focusEl('make');
  });
  askListen('make', 'change', function () { onMakeChange(); focusEl('model'); });
  askListen('model', 'change', function () { onModelChange(); if (!focusNextOpen()) focusEl('manual-submit'); });
  askListen('fuel', 'change', function () { onFuelChange(); if (!focusNextOpen()) focusEl('manual-submit'); });
  askListen('engine', 'change', function () { onEngineChange(); if (!focusNextOpen()) focusEl('manual-submit'); });
  askListen('trim', 'change', function () { onTrimChange(); });
  askListen('new-search', 'click', function () { newSearch(); });
  askListen('manual-submit', 'click', function () { confirmManual(); });
  askListen('diagnose-btn', 'click', function () { diagnose(); });
  askListen('common-faults-btn', 'click', function () { showCommonFaults(); });
  askListen('history-btn', 'click', function () { showHistory(); });
  function askHandleResultAction(event) {
    const target = event && event.target;
    const partsBtn = target && target.closest ? target.closest('.parts-toggle') : null;
    if (partsBtn) {
      if (event && event.preventDefault) event.preventDefault();
      askToggleParts(partsBtn);
      return;
    }
    const save = target && target.closest ? target.closest('#workshop-save') : null;
    if (save) { askWorkshopReadForm(); return; }
    const btn = target && target.closest ? target.closest('#share-results, #print-results') : target;
    if (!btn) return;
    if (btn.id === 'share-results') shareResults();
    if (btn.id === 'print-results') askPrintResults();
  }
  askListen('output', 'click', askHandleResultAction);
  askListen('obd-result', 'click', askHandleResultAction);
  askListen('problem', 'input', function () {
    const box = document.getElementById('problem');
    if (box && String(box.value || '').trim()) askClearSymptomWarning(box);
  });
  askListen('ack-disclaimer', 'click', function () { if (typeof daAckDisclaimer === 'function') daAckDisclaimer(); });
}
const ASK_FOLD_KEY = 'asktoby-fold';
function askFoldStore() {
  try {
    const parsed = JSON.parse(localStorage.getItem(ASK_FOLD_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) { return {}; }
}
function askFoldSave(id, collapsed) {
  if (!id) return;
  const store = askFoldStore();
  if (collapsed) store[id] = 1;
  else delete store[id];
  try { localStorage.setItem(ASK_FOLD_KEY, JSON.stringify(store)); } catch (e) {}
}
function askFoldLive(box) {
  return !!(box && box.childNodes && typeof box.appendChild === 'function' && typeof box.querySelector === 'function' && typeof document !== 'undefined' && typeof document.createElement === 'function');
}
function askFoldButton() {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'fold-toggle';
  const text = document.createElement('span');
  text.className = 'fold-text';
  text.textContent = 'Hide';
  const chevron = document.createElement('span');
  chevron.className = 'fold-chevron';
  chevron.setAttribute('aria-hidden', 'true');
  btn.appendChild(text);
  btn.appendChild(chevron);
  return btn;
}
function askFoldSet(box, collapsed, persist) {
  if (!box || !box.classList) return;
  box.classList.toggle('is-collapsed', !!collapsed);
  if (box.classList) box.classList.add('is-fold');
  const btn = box.querySelector && box.querySelector('.fold-toggle');
  const body = box.querySelector && box.querySelector('.fold-body');
  const title = box.getAttribute && (box.getAttribute('data-fold-title') || 'this box');
  if (btn) {
    btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    btn.setAttribute('aria-label', (collapsed ? 'Show ' : 'Hide ') + title);
    const text = btn.querySelector && btn.querySelector('.fold-text');
    if (text) text.textContent = collapsed ? 'Show' : 'Hide';
  }
  if (body) body.hidden = !!collapsed;
  if (persist) askFoldSave(box.getAttribute('data-fold'), !!collapsed);
}
function askFoldHeadNodes(box) {
  if (box.classList && box.classList.contains('fault')) {
    const top = box.querySelector('.fault-top');
    return top ? [top] : [];
  }
  if (box.classList && (box.classList.contains('vehicle') || box.classList.contains('veh'))) {
    return [box.querySelector('.kicker'), box.querySelector('#vehicle-name'), box.querySelector('.a')].filter(Boolean);
  }
  const picked = box.querySelector('h2, h3, .kicker, .sect, summary, .empty-title, strong');
  return picked ? [picked] : [];
}
function askFoldChild(box, className) {
  const kids = box && box.children ? Array.prototype.slice.call(box.children) : [];
  for (let i = 0; i < kids.length; i++) {
    if (kids[i].classList && kids[i].classList.contains(className)) return kids[i];
  }
  return null;
}
function askEnsureFold(box) {
  if (!askFoldLive(box) || (box.getAttribute && box.getAttribute('data-fold-ready') === '1')) return;
  if (box.tagName === 'DETAILS') return;
  if (!box.getAttribute('data-fold')) {
    const kind = box.classList.contains('fault') ? 'fault' : box.classList.contains('summary') ? 'summary' : box.classList.contains('obd-card') ? 'obd' : box.classList.contains('history-item') ? 'history-item' : box.classList.contains('safety') ? 'safety' : box.classList.contains('empty') ? 'empty' : 'info';
    box.setAttribute('data-fold', kind + '-' + Math.random().toString(36).slice(2, 8));
    if (!box.getAttribute('data-fold-title')) {
      const heading = box.querySelector('h2, h3, .empty-title, strong');
      box.setAttribute('data-fold-title', heading && heading.textContent ? heading.textContent.trim() : 'Details');
    }
  }
  let bar = askFoldChild(box, 'fold-bar');
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'fold-bar';
    const heads = askFoldHeadNodes(box).filter(function (node) { return node && node.parentNode === box; });
    if (heads.length) heads.forEach(function (node) { bar.appendChild(node); });
    else {
      const label = document.createElement('span');
      label.className = 'fold-title';
      label.textContent = box.getAttribute('data-fold-title') || 'Details';
      bar.appendChild(label);
    }
    box.insertBefore(bar, box.firstChild);
  }
  let body = askFoldChild(box, 'fold-body');
  if (!body) {
    body = document.createElement('div');
    body.className = 'fold-body';
    Array.prototype.slice.call(box.childNodes).forEach(function (node) {
      if (node !== bar) body.appendChild(node);
    });
    box.appendChild(body);
  }
  let btn = bar.querySelector('.fold-toggle');
  if (!btn) {
    btn = askFoldButton();
    bar.appendChild(btn);
    btn.addEventListener('click', function (event) {
      if (event && event.preventDefault) event.preventDefault();
      const collapsed = box.classList.contains('is-collapsed');
      askFoldSet(box, !collapsed, box.getAttribute('data-fold-persist') === '1');
    });
  }
  const persist = box.getAttribute('data-fold-persist') === '1';
  const id = box.getAttribute('data-fold');
  askFoldSet(box, persist && id ? !!askFoldStore()[id] : false, false);
  box.setAttribute('data-fold-ready', '1');
}
function askBindFolds(root) {
  const scope = root && root.querySelectorAll ? root : (typeof document !== 'undefined' ? document : null);
  if (!scope || typeof scope.querySelectorAll !== 'function') return;
  const nodes = [];
  const add = function (list) { Array.prototype.forEach.call(list || [], function (node) { if (node && nodes.indexOf(node) < 0) nodes.push(node); }); };
  if (scope.getAttribute && scope.getAttribute('data-fold')) nodes.push(scope);
  add(scope.querySelectorAll('[data-fold]'));
  add(scope.querySelectorAll('.summary, .safety.urgent, article.fault, .obd-card, .history-item, .empty, .guide-panel, .guide-body'));
  nodes.forEach(askEnsureFold);
}
function askExpandFold(id) {
  if (!id || typeof document === 'undefined' || typeof document.querySelector !== 'function') return;
  const box = document.querySelector('[data-fold="' + id + '"]');
  if (!box) return;
  if (box.getAttribute('data-fold-ready') !== '1') askEnsureFold(box);
  askFoldSet(box, false, false);
}
function askResetDynamicFolds() {
  ['vehicle', 'mot', 'guide', 'obd'].forEach(askExpandFold);
}
function askInitFolds() {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
  askBindFolds(document);
}
populateYears();
warmAssets();
wireUi();
askInitFolds();
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('beforeprint', function () { askPreparePrintReport(); });
}
if (typeof URLSearchParams === 'function' && typeof location !== 'undefined' && location.search) applySearchLink();
if (typeof window !== 'undefined') {
  window.askSymptomChips = function (fuel) {
    const kind = String(fuel || '').toLowerCase();
    if (kind === 'diesel') {
      return [
        { label: 'Engine Light', symptom: 'engine light on' },
        { label: 'DPF', symptom: 'DPF warning light' },
        { label: 'AdBlue', symptom: 'AdBlue warning' },
        { label: 'Glow plugs', symptom: 'glow plug light won’t start' }
      ];
    }
    if (kind === 'electric') {
      return [
        { label: 'Charging', symptom: 'won’t charge' },
        { label: 'Range', symptom: 'reduced range' },
        { label: '12V battery', symptom: '12V battery flat' },
        { label: 'Warning light', symptom: 'EV warning light on' }
      ];
    }
    if (kind === 'hybrid') {
      return [
        { label: 'Charging', symptom: 'hybrid won’t charge' },
        { label: 'Range', symptom: 'reduced electric range' },
        { label: '12V battery', symptom: '12V battery flat' },
        { label: 'Engine Light', symptom: 'engine light on' }
      ];
    }
    if (kind === 'petrol') {
      return [
        { label: 'Engine Light', symptom: 'engine light on' },
        { label: 'Misfire', symptom: 'engine misfire' },
        { label: 'Overheating', symptom: 'overheating temperature gauge in the red' },
        { label: 'Won’t start', symptom: 'won’t start when hot' }
      ];
    }
    return [
      { label: 'Engine Light', symptom: 'engine light on' },
      { label: 'Overheating', symptom: 'overheating temperature gauge in the red' },
      { label: 'Brakes', symptom: 'brakes feel spongy' },
      { label: 'Misfire', symptom: 'engine misfire' }
    ];
  };
  window.askAddSymptomChip = function (text) {
    const add = String(text || '').trim();
    if (!add) return;
    ['problem', 'problem-home'].forEach(function (id) {
      const box = document.getElementById(id);
      if (!box) return;
      const current = String(box.value || '').trim();
      if (!current) box.value = add;
      else if (current.toLowerCase().indexOf(add.toLowerCase()) < 0) box.value = current + ', ' + add;
    });
  };
}
