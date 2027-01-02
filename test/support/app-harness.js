// Test helper: runs public/app.js (and optionally public/log.js) in a vm with a stub DOM.
// Data comes from the repo's public/ folder, not the network.
const fs = require('fs'), vm = require('vm'), path = require('path');
const ROOT = process.env.ASKTOBY_ROOT || path.join(__dirname, '..', '..');
function mkEl(id) {
  const el = {
    id, value: '', textContent: '', innerHTML: '', hidden: false, _attrs: {}, options: [], disabled: false,
    classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, contains(c) { return this._s.has(c); }, toggle(c, on) { on ? this._s.add(c) : this._s.delete(c); } },
    setAttribute(k, v) { this._attrs[k] = v; }, removeAttribute(k) { delete this._attrs[k]; }, hasAttribute(k) { return k in this._attrs; },
    appendChild() {}, focus() {}, scrollIntoView() {}, addEventListener() {}, closest() { return null; },
    querySelector(sel) {
      const h = this.innerHTML; let m;
      if (sel === 'p.font-semibold') m = h.match(/<p[^>]*class="[^"]*font-semibold[^"]*"[^>]*>([\s\S]*?)<\/p>/);
      else if (sel === 'p') m = h.match(/<p[^>]*>([\s\S]*?)<\/p>/);
      else if (sel === '.fault-title h3') m = h.match(/<div class="fault-title"><h3>([\s\S]*?)<\/h3>/);
      else if (sel === '.fault-title h3, p.font-semibold') m = h.match(/<div class="fault-title"><h3>([\s\S]*?)<\/h3>/);
      else if (sel === '.obd-card h3' || sel === 'h3') m = h.match(/<h3>([\s\S]*?)<\/h3>/);
      else return null;
      if (!m) return null;
      const txt = m[1].replace(/<[^>]*>/g, '');
      return { textContent: txt, firstChild: { nodeType: 3, nodeValue: txt } };
    },
    querySelectorAll(sel) {
      if (sel === 'article.fault' || sel === '.fault') return (this.innerHTML.match(/<article class="fault/g) || []).map(() => mkEl('a'));
      return [];
    },
  };
  return el;
}
function make({ withLog = false } = {}) {
  const els = {}, sent = [];
  const document = {
    getElementById(id) { return els[id] || (els[id] = mkEl(id)); },
    querySelector() { return null; }, querySelectorAll() { return []; },
    body: { children: [], setAttribute() {}, removeAttribute() {} }, addEventListener() {}, createElement() { return mkEl('x'); },
  };
  const ctx = {
    document, console, setTimeout, clearTimeout, AbortController, Intl, URL, URLSearchParams, JSON, Promise,
    location: { protocol: 'https:', hostname: 'asktoby.co.uk' }, localStorage: { getItem() { return null; }, setItem() {} }, alert() {},
    requestIdleCallback() {},
    fetch: async (url, opts) => {
      if (opts && opts.method === 'POST') { sent.push({ url, body: opts.body }); return { ok: true, status: 200, json: async () => ({}) }; }
      const rel = String(url).split('?')[0].replace(/^https?:\/\/[^/]+/, '');
      if (rel === '/api/config-public') {
        const parts = require(path.join(ROOT, 'public/parts-shop.js'));
        return { ok: true, status: 200, json: async () => parts.publicConfig({}) };
      }
      const file = path.join(ROOT, 'public', rel);
      if (!fs.existsSync(file)) return { ok: false, status: 404, json: async () => ({}) };
      const text = fs.readFileSync(file, 'utf8');
      return { ok: true, status: 200, json: async () => JSON.parse(text) };
    },
  };
  ctx.window = ctx; ctx.globalThis = ctx; ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'public/parts-shop.js'), 'utf8'), ctx, { filename: 'parts-shop.js' });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8'), ctx, { filename: 'app.js' });
  if (withLog) vm.runInContext(fs.readFileSync(path.join(ROOT, 'public/log.js'), 'utf8'), ctx, { filename: 'log.js' });
  const run = (s) => vm.runInContext(s, ctx);
  return { ctx, els, sent, run, document };
}
function parse(html) {
  return [...html.matchAll(/<article class="fault([^"]*)">([\s\S]*?)<\/article>/g)].map((m) => {
    const b = m[2];
    const g = (re) => { const x = b.match(re); return x ? x[1].replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim() : ''; };
    return { title: g(/<h3>([\s\S]*?)<\/h3>/), meta: g(/<p class="fine">([\s\S]*?)<\/p>/), pct: Number(g(/class="gauge-num">(\d+)/)), source: /Source:/.test(b) ? g(/Source: ([\s\S]*?)<\/p>/) : '', flag: m[1].trim() };
  });
}
async function ask(H, { make: mk, model, fuel, problem, name }) {
  H.ctx.window.daVehicle = mk && mk !== '-' ? H.run('lookupVehicle')(mk, model, fuel) : null;
  H.document.getElementById('vehicle-name').textContent = name || (mk && mk !== '-' ? mk + ' ' + model + ' 2019' : '');
  H.document.getElementById('problem').value = problem;
  H.sent.length = 0;
  await H.run('diagnose()');
  return H.document.getElementById('output').innerHTML;
}
module.exports = { make, parse, ask, ROOT };
