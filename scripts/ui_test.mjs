// End-to-end UI test in real headless Chrome via the DevTools protocol (no npm packages).
// Serves site/ itself, so it can also go offline by stopping its own server.
//   node scripts/ui_test.mjs [out-dir]            (CHROME=/path/to/chrome to override)
//   UI_BASE=https://kushcoder12.github.io/openo-routo/ node scripts/ui_test.mjs   (live site; skips offline)
// Asserts: search and routing work on a phone-sized screen in light and dark; fares show; colours
// applied under the CSP; no CSP violations or exceptions; a malicious share link stays inert;
// the app reloads and routes offline after the first visit.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { writeFileSync, mkdirSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join, dirname, extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = join(ROOT, "site");
const OUT = process.argv[2] || join(ROOT, "ui-shots");
mkdirSync(OUT, { recursive: true });
rmSync(join(OUT, "profile"), { recursive: true, force: true });
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const CDP_PORT = 9333, WEB_PORT = 8766;
const LIVE = process.env.UI_BASE || "";
const BASE = LIVE || `http://localhost:${WEB_PORT}/`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------ static server
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".png": "image/png", ".svg": "image/svg+xml", ".txt": "text/plain; charset=utf-8", ".webmanifest": "application/manifest+json" };
const server = createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, BASE).pathname);
  if (p.endsWith("/")) p += "index.html";
  const f = normalize(join(SITE, p));
  if (!f.startsWith(SITE) || !existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": TYPES[extname(f)] || "application/octet-stream" });
  res.end(readFileSync(f));
});
if (!LIVE) await new Promise((r) => server.listen(WEB_PORT, "127.0.0.1", r));

// ------------------------------------------------------------ chrome
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${CDP_PORT}`, "--enable-unsafe-swiftshader", "--use-angle=swiftshader",
  `--user-data-dir=${OUT}/profile`, "--no-first-run", "about:blank"], { stdio: "ignore" });
let ws, id = 0;
const pending = new Map();
const logs = [];
async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
      const pg = list.find((t) => t.type === "page");
      if (pg) { ws = new WebSocket(pg.webSocketDebuggerUrl); break; }
    } catch { /* not up yet */ }
    await wait(200);
  }
  await new Promise((r) => ws.addEventListener("open", r));
  ws.addEventListener("message", (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    if (msg.method === "Runtime.consoleAPICalled") logs.push(msg.params.type + ": " + msg.params.args.map((a) => a.value ?? a.description).join(" "));
    if (msg.method === "Runtime.exceptionThrown") logs.push("EXCEPTION: " + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text));
    if (msg.method === "Log.entryAdded") logs.push(`log.${msg.params.entry.level}: ${msg.params.entry.text}`);
  });
}
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evalJS = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
async function shot(name) {
  const r = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${OUT}/${name}.png`, Buffer.from(r.result.data, "base64"));
}
async function type(sel, text) {
  await evalJS(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.focus(); el.value = ${JSON.stringify(text)}; el.dispatchEvent(new Event('input', {bubbles:true})); })()`);
  await wait(400);
}
async function until(expr, ms = 8000) {
  for (let t = 0; t < ms; t += 200) { if (await evalJS(expr)) return true; await wait(200); }
  return false;
}

let passed = 0;
const failures = [];
const check = (name, ok, detail = "") => { if (ok) passed++; else failures.push(`${name}${detail ? " — " + detail : ""}`); console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail && !ok ? " — " + detail : ""}`); };

await connect();
await send("Runtime.enable");
await send("Page.enable");
await send("Log.enable");
await send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__csp = []; document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(e.violatedDirective + " " + e.blockedURI));` });
await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await send("Emulation.setTouchEmulationEnabled", { enabled: true });

for (const scheme of ["light", "dark"]) {
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
  await send("Page.navigate", { url: BASE + "index.html" });
  await until(`document.querySelectorAll('#chips .chip').length > 0`);
  await evalJS("localStorage.clear()");
  check(`${scheme}: theme applied`, (await evalJS(`document.documentElement.dataset.theme`)) === scheme);
  await shot(`${scheme}-1-home`);
  await type("#from", "shoji exit 6");
  const firstSug = await evalJS(`document.querySelector('#suggest .sug .t')?.textContent`);
  check(`${scheme}: 'shoji exit 6' suggests Shijo Exit 6 first`, /Shijo.*Exit 6/.test(firstSug || ""), firstSug);
  await shot(`${scheme}-2-suggest`);
  await evalJS(`document.querySelector('#suggest .sug').dispatchEvent(new MouseEvent('mousedown', {bubbles:true}))`);
  await wait(300);
  await type("#to", "kyoto garden");
  const sugs = await evalJS(`[...document.querySelectorAll('#suggest .sug .t')].map(x=>x.textContent).slice(0,5)`);
  check(`${scheme}: 'kyoto garden' offers the Botanical Garden`, sugs.some((s) => /Botanical/.test(s)), sugs.join(" | "));
  await evalJS(`[...document.querySelectorAll('#suggest .sug')].find(b => b.textContent.includes('Botanical')).dispatchEvent(new MouseEvent('mousedown', {bubbles:true}))`);
  await until(`document.querySelectorAll('.result').length > 0`);
  const r = await evalJS(`[...document.querySelectorAll('.result')].map(r => r.querySelector('.r-time').textContent + ' | ' + (r.querySelector('.r-fare')?.textContent || '-'))`);
  console.log(`     ${scheme} results: ${r.join(" ; ")}`);
  check(`${scheme}: route options shown`, r.length > 0);
  check(`${scheme}: every option shows a fare`, r.every((x) => /¥\d/.test(x)), r.join(" ; "));
  check(`${scheme}: step shows a fare line`, await evalJS(`!!document.querySelector('.step .fare') && /¥\\d/.test(document.querySelector('.step .fare').textContent)`));
  check(`${scheme}: total fare shown`, await evalJS(`/Total fare: ¥\\d/.test(document.querySelector('.fare-total')?.textContent || '')`));
  check(`${scheme}: no hard-coded "flat ¥230" text`, !(await evalJS(`document.body.textContent.includes('flat ¥230')`)));
  const bg = await evalJS(`getComputedStyle(document.querySelector('.strip .badge:not(.walk)')).backgroundColor`);
  check(`${scheme}: route colours applied under the CSP`, bg && bg !== "rgba(0, 0, 0, 0)", bg);
  const line = await evalJS(`document.querySelector('.step.ride')?.style.getPropertyValue('--line')`);
  check(`${scheme}: step line colour applied`, /^#[0-9A-Fa-f]{6}$/.test(line || ""), line);
  await shot(`${scheme}-3-results`);
  await evalJS(`document.querySelector('#panel').scrollTo(0, 700)`);
  await wait(300);
  await shot(`${scheme}-4-detail`);
  const width = await evalJS(`document.documentElement.scrollWidth + ' vs ' + innerWidth`);
  check(`${scheme}: no horizontal overflow at 390 px`, width.split(" vs ")[0] === width.split(" vs ")[1], width);
  check(`${scheme}: map rendered (canvas, no fallback)`, await until(`!!document.querySelector('.maplibregl-canvas') && document.querySelector('#map-fallback').hidden`, 10000));
}
// Nearby tab using the From place
await evalJS(`document.querySelector('#tab-nearby').click()`);
await wait(200);
await evalJS(`document.querySelector('#nearby-from').click()`);
await wait(800);
const nb = await evalJS(`[...document.querySelectorAll('#nearby .nb-h')].map(x=>x.textContent.trim().replace(/\\s+/g,' ')).slice(0,4)`);
check("nearby: stations and poles listed", nb.length > 0, JSON.stringify(nb));
await shot("dark-5-nearby");

// Kyoto Station → Kinkaku-ji via a share link (time = next Tuesday 09:00, Kyoto)
const tue = await evalJS(`(() => { const d = new Date(Date.now() + 9*3600e3); for (let i = 1; i < 9; i++) { const x = new Date(d.getTime() + i*86400e3); if (x.getUTCDay() === 2) return x.toISOString().slice(0,10); } })()`);
const kink = `#from=34.9858,135.7588,Kyoto%20Station&to=35.03959,135.72951,Kinkaku-ji&at=${tue}T09:00`;
await send("Page.navigate", { url: BASE + "index.html" + kink });
await until(`document.querySelectorAll('.result').length > 0`);
const kr = await evalJS(`[...document.querySelectorAll('.result')].map(r => r.querySelector('.r-time').textContent + ' ' + (r.querySelector('.r-fare')?.textContent||''))`);
console.log("     kinkakuji:", kr.join(" ; "));
check("share link: Kyoto Station → Kinkaku-ji routes", kr.length > 0);
await shot("dark-6-kinkakuji");

// Malicious share link: label tries to inject HTML, second point is outside Kyoto
await send("Page.navigate", { url: BASE + "index.html?fresh=1#from=35.0022,135.7594," + encodeURIComponent('<img src=x onerror="window.__xss=1">‮evil') + "&to=0,0,x" });
await wait(2500);
check("malicious link: no script ran", !(await evalJS(`window.__xss`)));
check("malicious link: label shown as text", (await evalJS(`document.querySelector('#from').value`))?.includes("<img src=x"));
check("malicious link: no injected element", !(await evalJS(`!!document.querySelector('img[src=x]')`)));
check("malicious link: bidi override removed", !(await evalJS(`document.querySelector('#from').value.includes('\\u202E')`)));
check("malicious link: point outside Kyoto ignored", (await evalJS(`document.querySelector('#to').value`)) === "");
// same-document hash change: a rejected part must clear the old place too
await send("Page.navigate", { url: BASE + "index.html?fresh=1#from=35.0022,135.7594,A&to=999,1,B" });
await wait(800);
check("hash change: rejected 'to' clears the old destination", (await evalJS(`document.querySelector('#to').value`)) === "");
check("malicious link: user told part of the link was ignored", /ignored/.test(await evalJS(`document.querySelector('#toast').textContent`) || ""));

// Offline: the service worker must have cached everything after the first visit
if (!LIVE) {
check("service worker controls the page", await until(`navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)`, 15000));
await until(`caches.keys().then(k => k.some(x => x.startsWith('shell-')))`, 15000);
await wait(1500);
await new Promise((r) => { server.closeAllConnections(); server.close(r); });
check("offline: server really stopped", await fetch(BASE + "index.html").then(() => false, () => true));
await send("Page.navigate", { url: BASE + "index.html?offline=1" + kink }); // new query = full reload through the service worker
check("offline: app reloads and routes", await until(`document.querySelectorAll('.result').length > 0`, 10000));
check("offline: fares still shown", await evalJS(`/¥\\d/.test(document.querySelector('.r-fare')?.textContent || '')`));
await shot("offline-7-kinkakuji");
} else check("service worker controls the live page", await until(`navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)`, 15000));

// CSP and console
const csp = await evalJS(`window.__csp`);
const cspLogs = logs.filter((l) => /Content Security Policy|Refused to/i.test(l));
check("no CSP violations", !(csp && csp.length) && !cspLogs.length, JSON.stringify(csp) + " " + cspLogs.join(" | "));
const bad = logs.filter((l) => /EXCEPTION|^error/i.test(l) && !/Failed to load resource|ERR_CONNECTION_REFUSED|openfreemap|AJAXError|Failed to fetch/.test(l));
check("no exceptions or console errors", !bad.length, bad.slice(0, 5).join(" | "));
console.log("console (first 10):", logs.slice(0, 10));

chrome.kill();
if (!LIVE) server.close();
console.log(failures.length ? `\nUI test: ${failures.length} FAILED, ${passed} passed` : `\nUI test: all ${passed} passed`);
process.exit(failures.length ? 1 : 0);
