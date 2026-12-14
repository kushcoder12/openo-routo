// Security lint (docs/SPEC-v2.md 12.2). Fails CI if:
//  - app code writes HTML anywhere except site/js/html.js (innerHTML, outerHTML, insertAdjacentHTML,
//    document.write), or uses eval / new Function / string timers;
//  - app code puts style="…" or inline event handlers into markup (the CSP forbids them);
//  - any HTML page we ship has an inline <script>, an inline event handler, a style="" attribute,
//    a javascript: URL, or lacks a Content-Security-Policy meta tag.
//   node scripts/lint_html.mjs
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = join(ROOT, "site");
const errors = [];

function walk(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) { if (f !== "vendor") walk(p, out); } else out.push(p);
  }
  return out;
}
const files = walk(SITE);

// ---- JavaScript (our code; vendor/ is checked by hash instead)
const JS_RULES = [
  [/\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML\s*\(|document\.write(ln)?\s*\(/, "writes HTML outside html.js: use html`…` + setHTML()"],
  [/\beval\s*\(|new\s+Function\s*\(|set(Timeout|Interval)\s*\(\s*["'`]/, "dynamic code evaluation"],
  [/\sstyle\s*=\s*["'\\]/, "inline style attribute in markup (CSP forbids it): use a class or data-bg/data-fg/data-line"],
  [/\son[a-z]+\s*=\s*["'\\]/, "inline event handler in markup (CSP forbids it): use addEventListener"],
];
for (const f of files.filter((p) => p.endsWith(".js"))) {
  const rel = relative(ROOT, f);
  const lines = readFileSync(f, "utf8").split("\n");
  lines.forEach((line, i) => {
    const code = line.replace(/^\s*(\/\/|\/\*|\*).*$/, ""); // skip comment lines
    for (const [re, msg] of JS_RULES) {
      if (!re.test(code)) continue;
      if (rel === "site/js/html.js" && /^\s*el\.innerHTML = safe\.s;/.test(code)) continue; // the one allowed sink
      errors.push(`${rel}:${i + 1}: ${msg}\n      ${line.trim().slice(0, 140)}`);
    }
  });
}

// ---- HTML pages we ship
let pages = 0;
for (const f of files.filter((p) => p.endsWith(".html"))) {
  pages++;
  const rel = relative(ROOT, f);
  const s = readFileSync(f, "utf8");
  if (!/<meta http-equiv="Content-Security-Policy" content="[^"]*default-src 'self'/.test(s)) errors.push(`${rel}: no Content-Security-Policy meta tag`);
  if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(s)) errors.push(`${rel}: inline <script>`);
  if (/<[a-z][^>]*\son[a-z]+\s*=/i.test(s)) errors.push(`${rel}: inline event handler`);
  if (/<[a-z][^>]*\sstyle\s*=/i.test(s)) errors.push(`${rel}: style="" attribute`);
  if (/<style[\s>]/i.test(s)) errors.push(`${rel}: <style> element`);
  if (/(href|src)\s*=\s*["']?\s*javascript:/i.test(s)) errors.push(`${rel}: javascript: URL`);
}

if (errors.length) {
  console.error(`html lint FAILED (${errors.length})\n  ` + errors.slice(0, 50).join("\n  "));
  process.exit(1);
}
console.log(`html lint ok: ${files.filter((p) => p.endsWith(".js")).length} js files, ${pages} html pages`);
