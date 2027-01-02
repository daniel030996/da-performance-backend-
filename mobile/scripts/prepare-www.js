const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const pub = path.join(root, "..", "public");
const www = path.join(root, "www");

function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    const src = path.join(from, name);
    const dest = path.join(to, name);
    if (fs.statSync(src).isDirectory()) copyDir(src, dest);
    else copyFile(src, dest);
  }
}

fs.mkdirSync(www, { recursive: true });

for (const name of [
  "app.js",
  "parts-shop.js",
  "log.js",
  "catalog.json",
  "legacy-faults.json",
  "safety.json",
  "trims.json",
  "logo.svg",
  "favicon.svg",
  "favicon.ico",
  "icon-192.png",
  "icon-512.png",
  "apple-touch-icon.png",
  "asktoby-badge-header.png",
  "asktoby-badge.png",
]) {
  copyFile(path.join(pub, name), path.join(www, name));
}

copyDir(path.join(pub, "obd"), path.join(www, "obd"));
copyDir(path.join(pub, "fonts"), path.join(www, "fonts"));

console.log("Prepared mobile/www from public assets (fault data stays on the API).");
