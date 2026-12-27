const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");

function classList(node) {
  const names = () => String(node.className || "").split(/\s+/).filter(Boolean);
  return {
    add(name) { const set = new Set(names()); set.add(name); node.className = [...set].join(" "); },
    remove(name) { node.className = names().filter((item) => item !== name).join(" "); },
    contains(name) { return names().includes(name); },
    toggle(name, on) { if (on) this.add(name); else this.remove(name); },
  };
}

function matches(node, sel) {
  if (!node || !node.tagName) return false;
  if (sel === "[data-fold]") return node.hasAttribute("data-fold");
  if (sel.startsWith("[data-fold=\"")) return node.getAttribute("data-fold") === sel.slice(12, -2);
  if (sel === ".safety.urgent") return node.classList.contains("safety") && node.classList.contains("urgent");
  if (sel === "article.fault") return node.tagName === "ARTICLE" && node.classList.contains("fault");
  if (sel.startsWith(".")) return node.classList.contains(sel.slice(1));
  if (sel.startsWith("#")) return node.id === sel.slice(1);
  return node.tagName === sel.toUpperCase();
}

function makeEl(tag) {
  const node = {
    tagName: String(tag || "div").toUpperCase(),
    id: "",
    className: "",
    hidden: false,
    textContent: "",
    childNodes: [],
    parentNode: null,
    _attrs: {},
    _listeners: {},
    style: {},
    setAttribute(k, v) { this._attrs[k] = String(v); if (k === "id") this.id = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this._attrs, k); },
    removeAttribute(k) { delete this._attrs[k]; },
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const idx = this.childNodes.indexOf(ref);
      if (idx < 0) this.childNodes.push(child);
      else this.childNodes.splice(idx, 0, child);
      return child;
    },
    removeChild(child) {
      this.childNodes = this.childNodes.filter((item) => item !== child);
      child.parentNode = null;
      return child;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const out = [];
      const parts = String(sel).split(",").map((part) => part.trim());
      const visit = (current) => {
        (current.childNodes || []).forEach((child) => {
          if (parts.some((part) => matches(child, part))) out.push(child);
          visit(child);
        });
      };
      visit(this);
      return out;
    },
    addEventListener(type, fn) { (this._listeners[type] || (this._listeners[type] = [])).push(fn); },
    click() { (this._listeners.click || []).forEach((fn) => fn({ preventDefault() {} })); },
  };
  node.classList = classList(node);
  Object.defineProperty(node, "children", { get() { return this.childNodes.filter((child) => child.tagName); } });
  Object.defineProperty(node, "firstChild", { get() { return this.childNodes[0] || null; } });
  return node;
}

function loadPage(stored) {
  const memory = Object.assign({}, stored || {});
  const intro = makeEl("div");
  intro.id = "intro";
  intro.setAttribute("data-fold", "intro");
  intro.setAttribute("data-fold-persist", "1");
  intro.setAttribute("data-fold-title", "How this works");
  const heading = makeEl("h2");
  heading.textContent = "How this works";
  const list = makeEl("ol");
  list.textContent = "Tell me the car";
  intro.appendChild(heading);
  intro.appendChild(list);

  const vehicle = makeEl("div");
  vehicle.classList.add("vehicle");
  vehicle.setAttribute("data-fold", "vehicle");
  vehicle.setAttribute("data-fold-title", "The car");
  const kicker = makeEl("p");
  kicker.classList.add("kicker");
  kicker.textContent = "The car";
  const name = makeEl("h2");
  name.id = "vehicle-name";
  name.textContent = "Vauxhall Astra 2014";
  const extra = makeEl("div");
  extra.id = "vehicle-extra";
  extra.textContent = "Diesel · 2.0L";
  vehicle.appendChild(kicker);
  vehicle.appendChild(name);
  vehicle.appendChild(extra);

  const document = {
    body: makeEl("body"),
    createElement: makeEl,
    getElementById(id) {
      if (id === "intro") return intro;
      if (id === "vehicle-name") return name;
      return makeEl("div");
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const out = [];
      [intro, vehicle].forEach((box) => {
        if (matches(box, sel)) out.push(box);
        out.push(...box.querySelectorAll(sel));
      });
      return out;
    },
    addEventListener() {},
  };
  document.body.appendChild(intro);
  document.body.appendChild(vehicle);

  const ctx = {
    document,
    console,
    setTimeout,
    clearTimeout,
    AbortController,
    Intl,
    URL,
    URLSearchParams,
    JSON,
    Promise,
    location: { protocol: "https:", hostname: "asktoby.co.uk", search: "" },
    localStorage: {
      getItem(key) { return Object.prototype.hasOwnProperty.call(memory, key) ? memory[key] : null; },
      setItem(key, value) { memory[key] = String(value); },
    },
    alert() {},
    requestIdleCallback() {},
    fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(root, "public/app.js"), "utf8"), ctx, { filename: "app.js" });
  return { ctx, intro, vehicle, memory };
}

test("static info boxes collapse, persist, and expand again", () => {
  const page = loadPage();
  const toggle = page.intro.querySelector(".fold-toggle");
  assert.ok(toggle, "How this works should get a Hide/Show toggle");
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(page.intro.classList.contains("is-collapsed"), false);

  toggle.click();
  assert.equal(page.intro.classList.contains("is-collapsed"), true);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(toggle.querySelector(".fold-text").textContent, "Show");
  assert.match(page.memory["asktoby-fold"], /"intro":1/);

  toggle.click();
  assert.equal(page.intro.classList.contains("is-collapsed"), false);
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
});

test("a stored How this works preference stays collapsed on reload", () => {
  const page = loadPage({ "asktoby-fold": JSON.stringify({ intro: 1 }) });
  assert.equal(page.intro.classList.contains("is-collapsed"), true);
  assert.equal(page.intro.querySelector(".fold-toggle").getAttribute("aria-expanded"), "false");
});

test("THE CAR card starts open and can be minimised for the current lookup", () => {
  const page = loadPage();
  assert.equal(page.vehicle.classList.contains("is-collapsed"), false);
  const toggle = page.vehicle.querySelector(".fold-toggle");
  assert.ok(toggle);
  toggle.click();
  assert.equal(page.vehicle.classList.contains("is-collapsed"), true);
  page.ctx.askExpandFold("vehicle");
  assert.equal(page.vehicle.classList.contains("is-collapsed"), false);
  assert.equal(page.memory["asktoby-fold"], undefined);
});

test("info-box fold hooks are on the website and the app shell", () => {
  const web = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
  const app = fs.readFileSync(path.join(root, "mobile/www/index.html"), "utf8");
  for (const html of [web, app]) {
    assert.match(html, /data-fold="vehicle"/);
    assert.match(html, /data-fold="garage"/);
    assert.match(html, /data-fold="disclaimer"/);
  }
  assert.match(web, /data-fold="intro"/);
  assert.match(web, /data-fold-persist="1"/);
  assert.match(web, /<div class="footer-note" data-fold="footer-note"/);
  assert.doesNotMatch(web, /<p data-fold="footer-note"/);
  assert.match(web, /<button type="button" class="garage-more" id="garage-count"/);
  const css = fs.readFileSync(path.join(root, "public/styles.css"), "utf8");
  assert.match(css, /\.fold-toggle \{[\s\S]*min-height:\s*44px/);
  assert.match(css, /\.fold-toggle \{[\s\S]*min-width:\s*44px/);
  assert.equal(
    fs.readFileSync(path.join(root, "public/app.js"), "utf8"),
    fs.readFileSync(path.join(root, "mobile/www/app.js"), "utf8")
  );
});
