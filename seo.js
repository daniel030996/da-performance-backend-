// Crawlable make and model pages, plus the sitemap, built from public/data/index.json
// and the fault files. Fault JSON is only read to pull a short common-fault list.
// Nothing under public/data/ is modified.

const fs = require("fs");
const path = require("path");

const SITE = "https://asktoby.co.uk";
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

let indexPath = "";
let makes = [];
let sitemapLastmod = "";
const bySlug = new Map();
const summaries = new Map();

function stableLastmod(filePath) {
  try {
    return fs.statSync(filePath).mtime.toISOString().slice(0, 10);
  } catch (_) {
    return new Date().toISOString().slice(0, 10);
  }
}

function init(dataIndexPath) {
  indexPath = dataIndexPath;
  sitemapLastmod = stableLastmod(indexPath);
  const index = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  const next = [];
  for (const [name, entry] of Object.entries(index.makes || {})) {
    const slug = String(entry.slug || "").toLowerCase();
    if (!SLUG.test(slug) || !entry.file) continue;
    const models = [];
    for (const [modelName, model] of Object.entries(entry.models || {})) {
      const modelSlug = String(model.slug || "").toLowerCase();
      if (!SLUG.test(modelSlug)) continue;
      models.push({
        name: modelName,
        slug: modelSlug,
        researched: !!model.researched,
        file: model.file || "",
      });
    }
    models.sort((a, b) => collator.compare(a.name, b.name));
    next.push({ name, slug, file: entry.file, models });
  }
  next.sort((a, b) => collator.compare(a.name, b.name));
  makes = next;
  bySlug.clear();
  for (const make of makes) bySlug.set(make.slug, make);
  summaries.clear();
}

function makeBySlug(slug) {
  return bySlug.get(String(slug || "").toLowerCase()) || null;
}

function modelBySlug(make, slug) {
  const want = String(slug || "").toLowerCase();
  return make.models.find((model) => model.slug === want) || null;
}

function esc(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[c]));
}

function clipAt(value, max, minSpace) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(" ");
  const base = (space >= minSpace ? cut.slice(0, space) : cut).replace(/[.,;:]+$/, "");
  return base + "…";
}

function clip(value) {
  return clipAt(value, 180, 120);
}

function clipMeta(value) {
  return clipAt(value, 158, 80);
}

function topFaults(list) {
  return (Array.isArray(list) ? list : [])
    .filter((entry) => entry && entry.title)
    .map((entry) => ({
      title: String(entry.title).replace(/\s+/g, " ").trim(),
      like: Math.max(0, Math.min(100, Math.round(Number(entry.like) || 0))),
      fix: clip(entry.fix),
      cost: entry.cost ? String(entry.cost).replace(/\s+/g, " ").trim() : "",
    }))
    .filter((entry) => entry.title)
    .sort((a, b) => b.like - a.like || collator.compare(a.title, b.title))
    .slice(0, 8);
}

function readSummary(rel) {
  if (summaries.has(rel)) return summaries.get(rel);
  const json = JSON.parse(fs.readFileSync(path.join(path.dirname(indexPath), rel), "utf8"));
  const summary = {
    makeFaults: topFaults(json.makeFaults),
    byModel: {},
    specific: topFaults(json.specific),
  };
  if (json.models && typeof json.models === "object") {
    for (const [name, model] of Object.entries(json.models)) {
      if (model && Array.isArray(model.specific)) summary.byModel[name] = topFaults(model.specific);
    }
  }
  summaries.set(rel, summary);
  return summary;
}

function faultsFor(make, model) {
  if (!model) return readSummary(make.file).makeFaults;
  if (model.file) return readSummary(model.file).specific;
  return readSummary(make.file).byModel[model.name] || [];
}

function searchHref(make, model) {
  const params = new URLSearchParams();
  params.set("make", make.name);
  if (model) params.set("model", model.name);
  return "/?" + params.toString();
}

function jsonLdScript(data) {
  return `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;
}

function socialHead({ title, description, canonical }) {
  const image = `${SITE}/logo-og.png?v=emerald1`;
  return `<meta property="og:title" content="${esc(title)}" />
<meta property="og:description" content="${esc(description)}" />
<meta property="og:type" content="website" />
<meta property="og:url" content="${esc(canonical)}" />
<meta property="og:image" content="${esc(image)}" />
<meta property="og:site_name" content="Ask Toby" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${esc(title)}" />
<meta name="twitter:description" content="${esc(description)}" />
<meta name="twitter:image" content="${esc(image)}" />`;
}

function breadcrumbLd(items) {
  return {
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: item.url,
    })),
  };
}

function faultItemListLd(name, faults) {
  return {
    "@type": "ItemList",
    name,
    numberOfItems: faults.length,
    itemListElement: faults.map((fault, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: fault.title,
    })),
  };
}

function pageShell({ title, description, canonical, robots, cssHref, main, social, jsonLd }) {
  return `<!DOCTYPE html>
<html lang="en-GB">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}" />
<meta name="theme-color" content="#080A0D" />
<meta name="robots" content="${esc(robots)}" />
<link rel="canonical" href="${esc(canonical)}" />
${social ? socialHead({ title, description, canonical }) + "\n" : ""}<link rel="icon" href="/favicon.ico?v=emerald1" sizes="any" />
<link rel="icon" href="/favicon-32x32.png?v=emerald1" type="image/png" sizes="32x32" />
<link rel="icon" href="/favicon-16x16.png?v=emerald1" type="image/png" sizes="16x16" />
<link rel="icon" href="/favicon.svg?v=emerald1s" type="image/svg+xml" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png?v=emerald1" sizes="180x180" />
<link rel="manifest" href="/site.webmanifest?v=emerald1" />
<link rel="stylesheet" href="${esc(cssHref)}" />
${jsonLd ? jsonLdScript(jsonLd) + "\n" : ""}</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="site-header">
  <div class="header-inner">
    <a class="brand crest" href="/">
      <span class="crest-badge"><span><img src="/asktoby-badge-header.png?v=h126" width="42" height="42" alt="" /></span></span>
      <span>
        <span class="crest-name brand-name">Ask <b>Toby</b></span>
        <span class="crest-sub brand-tag">Your personal technical support</span>
      </span>
    </a>
  </div>
</header>
<div class="disclaimer">
  <div class="wrap">
    <p><strong>Guidance only, not professional advice.</strong> These are common patterns, not a diagnosis. If the car doesn’t feel safe to drive, stop and call a garage or a breakdown service.</p>
  </div>
</div>
<main id="main" class="wrap page">
${main}
</main>
<footer class="site-footer">
  <div class="wrap">
    <p>Prices are typical UK ranges, not a quote from a garage.</p>
    <nav aria-label="Site">
      <a href="/">Home</a>
      <a href="/privacy">Privacy</a>
    </nav>
  </div>
</footer>
</body>
</html>
`;
}

function faultList(faults) {
  if (!faults.length) {
    return "<p>No model-specific faults are listed yet. Use the lookup and describe the symptom to rank the general ones.</p>";
  }
  const items = faults.map((fault) => {
    const bits = [`Common: ${fault.like}%`];
    if (fault.cost) bits.push(`Garage ${fault.cost}`);
    const detail = fault.fix ? ` ${esc(fault.fix)}` : "";
    return `<li><strong>${esc(fault.title)}</strong> — ${esc(bits.join(" · "))}.${detail}</li>`;
  });
  return `<ul class="seo-list">${items.join("")}</ul>`;
}

function renderMake(slug, cssHref) {
  const make = makeBySlug(slug);
  if (!make) return null;
  let faults = [];
  try {
    faults = faultsFor(make, null);
  } catch (err) {
    console.error("SEO make faults", make.slug, err.message);
  }
  const names = faults.slice(0, 2).map((fault) => fault.title);
  const description = clipMeta(names.length
    ? `Common ${make.name} faults, including ${names.join(" and ")}. Check a model or a registration in Ask Toby. Guidance only, not a diagnosis.`
    : `Common ${make.name} faults Ask Toby can help with. Pick a model or check a registration. Guidance only, not a diagnosis.`);
  const modelLinks = make.models.map((model) => {
    const href = model.researched ? `/faults/${make.slug}/${model.slug}` : searchHref(make, model);
    const note = model.researched ? "" : " — check in the lookup";
    return `<li><a href="${esc(href)}">${esc(model.name)}</a>${note}</li>`;
  });
  const main = `
  <p class="kicker">Common faults</p>
  <h1>${esc(make.name)} faults</h1>
  <p>Problems that come up often on a ${esc(make.name)}. Pick a model for a tighter list, or check a registration and describe what the car is doing.</p>
  <p><a class="btn" href="${esc(searchHref(make))}">Check a ${esc(make.name)}</a></p>
  <h2>Seen across ${esc(make.name)}</h2>
  ${faultList(faults)}
  <h2>Models</h2>
  <ul class="seo-list">${modelLinks.join("")}</ul>`;
  const title = `${make.name} common faults — Ask Toby`;
  const canonical = `${SITE}/faults/${make.slug}`;
  return {
    canonicalSlug: make.slug,
    html: pageShell({
      title,
      description,
      canonical,
      robots: "index, follow",
      cssHref,
      social: true,
      jsonLd: {
        "@context": "https://schema.org",
        "@graph": [
          breadcrumbLd([
            { name: "Ask Toby", url: `${SITE}/` },
            { name: `${make.name} faults`, url: canonical },
          ]),
          faultItemListLd(`${make.name} common faults`, faults),
        ],
      },
      main,
    }),
  };
}

function renderModel(makeSlug, modelSlug, cssHref) {
  const make = makeBySlug(makeSlug);
  if (!make) return null;
  const model = modelBySlug(make, modelSlug);
  if (!model || !model.researched) return null;
  let faults = [];
  try {
    faults = faultsFor(make, model);
  } catch (err) {
    console.error("SEO model faults", make.slug, model.slug, err.message);
  }
  const names = faults.slice(0, 2).map((fault) => fault.title);
  const description = clipMeta(names.length
    ? `Common ${make.name} ${model.name} faults, including ${names.join(" and ")}. Check this car in Ask Toby. Guidance only, not a diagnosis.`
    : `Common ${make.name} ${model.name} faults. Check this car in Ask Toby and describe the symptom. Guidance only, not a diagnosis.`);
  const main = `
  <p class="kicker">Common faults</p>
  <h1>${esc(make.name)} ${esc(model.name)} faults</h1>
  <p>A short list of problems that come up on the ${esc(make.name)} ${esc(model.name)}. For a ranked answer, open the lookup and say what the car is doing.</p>
  <p><a class="btn" href="${esc(searchHref(make, model))}">Check this ${esc(model.name)}</a></p>
  <h2>Often reported</h2>
  ${faultList(faults)}
  <p><a href="${esc(`/faults/${make.slug}`)}">All ${esc(make.name)} models</a></p>`;
  const title = `${make.name} ${model.name} common faults — Ask Toby`;
  const canonical = `${SITE}/faults/${make.slug}/${model.slug}`;
  return {
    canonicalSlug: `${make.slug}/${model.slug}`,
    html: pageShell({
      title,
      description,
      canonical,
      robots: "index, follow",
      cssHref,
      social: true,
      jsonLd: {
        "@context": "https://schema.org",
        "@graph": [
          breadcrumbLd([
            { name: "Ask Toby", url: `${SITE}/` },
            { name: `${make.name} faults`, url: `${SITE}/faults/${make.slug}` },
            { name: `${make.name} ${model.name} faults`, url: canonical },
          ]),
          faultItemListLd(`${make.name} ${model.name} common faults`, faults),
        ],
      },
      main,
    }),
  };
}

function renderNotFound(cssHref) {
  return pageShell({
    title: "Page not found — Ask Toby",
    description: "That Ask Toby page isn’t here. Go back to the car lookup.",
    canonical: `${SITE}/`,
    robots: "noindex, follow",
    cssHref,
    main: `
  <p class="kicker">404</p>
  <h1>That page isn’t here</h1>
  <p>The link may be out of date. Go back to the lookup and try a registration, a make and model, or an OBD code.</p>
  <p><a class="btn" href="/">Back to Ask Toby</a></p>`,
  });
}

function sitemapXml() {
  const lastmod = sitemapLastmod || stableLastmod(indexPath);
  const urls = [`${SITE}/`, `${SITE}/privacy`];
  for (const make of makes) {
    urls.push(`${SITE}/faults/${make.slug}`);
    for (const model of make.models) {
      if (model.researched) urls.push(`${SITE}/faults/${make.slug}/${model.slug}`);
    }
  }
  const body = urls
    .map((loc) => `  <url><loc>${loc}</loc><lastmod>${lastmod}</lastmod></url>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}

module.exports = {
  init,
  makeBySlug,
  renderMake,
  renderModel,
  renderNotFound,
  sitemapXml,
  clipMeta,
  SITE,
};
