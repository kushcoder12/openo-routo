// End-to-end UI check with real Chrome via the DevTools protocol (no npm packages).
// Usage: node scripts/ui_test.mjs <base-url> <out-dir>
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";

const BASE = process.argv[2] || "http://127.0.0.1:8765/";
const OUT = process.argv[3] || "./ui-shots";
mkdirSync(OUT, { recursive: true });
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const port = 9333;
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${port}`, "--enable-unsafe-swiftshader", "--use-angle=swiftshader",
  `--user-data-dir=${OUT}/profile`, "--no-first-run", "about:blank"], { stdio: "ignore" });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let ws, id = 0;
const pending = new Map();
const consoleLines = [];
async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const pg = list.find((t) => t.type === "page");
      if (pg) { ws = new WebSocket(pg.webSocketDebuggerUrl); break; }
    } catch { }
    await wait(200);
  }
  await new Promise((r) => ws.addEventListener("open", r));
  ws.addEventListener("message", (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    if (msg.method === "Runtime.consoleAPICalled") consoleLines.push(msg.params.type + ": " + msg.params.args.map((a) => a.value ?? a.description).join(" "));
    if (msg.method === "Runtime.exceptionThrown") consoleLines.push("EXCEPTION: " + JSON.stringify(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text));
  });
}
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evalJS = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
async function shot(name) {
  const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(`${OUT}/${name}.png`, Buffer.from(r.result.data, "base64"));
}
async function type(sel, text) {
  await evalJS(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.focus(); el.value = ${JSON.stringify(text)}; el.dispatchEvent(new Event('input', {bubbles:true})); })()`);
  await wait(400);
}

await connect();
await send("Runtime.enable");
await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await send("Emulation.setTouchEmulationEnabled", { enabled: true });

for (const scheme of ["light", "dark"]) {
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
  await send("Page.navigate", { url: BASE + "index.html" });
  await wait(3500);
  await evalJS("localStorage.clear()");
  await shot(`${scheme}-1-home`);
  await type("#from", "shoji exit 6");
  await shot(`${scheme}-2-suggest`);
  const firstSug = await evalJS(`document.querySelector('#suggest .sug .t')?.textContent`);
  console.log(scheme, "first suggestion for 'shoji exit 6':", firstSug);
  await evalJS(`document.querySelector('#suggest .sug').dispatchEvent(new MouseEvent('mousedown', {bubbles:true}))`);
  await wait(300);
  await type("#to", "kyoto garden");
  const sugs = await evalJS(`[...document.querySelectorAll('#suggest .sug .t')].map(x=>x.textContent).slice(0,5)`);
  console.log(scheme, "suggestions for 'kyoto garden':", sugs);
  // pick Botanical Garden
  await evalJS(`[...document.querySelectorAll('#suggest .sug')].find(b => b.textContent.includes('Botanical')).dispatchEvent(new MouseEvent('mousedown', {bubbles:true}))`);
  await wait(1500);
  const summary = await evalJS(`[...document.querySelectorAll('.result')].map(r => r.querySelector('.r-time').textContent + ' | ' + r.querySelector('.r-sub').textContent).slice(0,3)`);
  console.log(scheme, "results:", summary);
  await shot(`${scheme}-3-results`);
  await evalJS(`document.querySelector('#panel').scrollTo(0, 700)`);
  await wait(300);
  await shot(`${scheme}-4-detail`);
  const overflow = await evalJS(`document.documentElement.scrollWidth + ' vs ' + innerWidth`);
  console.log(scheme, "page width vs viewport:", overflow);
}
// Nearby tab using the From place
await evalJS(`document.querySelector('#tab-nearby').click()`);
await wait(200);
await evalJS(`document.querySelector('#nearby-from').click()`);
await wait(800);
const nb = await evalJS(`[...document.querySelectorAll('#nearby .nb-h')].map(x=>x.textContent.trim().replace(/\\s+/g,' ')).slice(0,6)`);
console.log("nearby:", nb);
await evalJS(`document.querySelector('#panel').scrollTo(0, 300)`);
await wait(300);
await shot("dark-5-nearby");
// Kyoto Station -> Kinkakuji via URL
await send("Page.navigate", { url: BASE + "index.html#from=34.9858,135.7588,Kyoto%20Station&to=35.03959,135.72951,Kinkaku-ji&at=2026-12-15T09:00" });
await wait(3500);
console.log("kinkakuji:", await evalJS(`[...document.querySelectorAll('.result .r-time')].map(x=>x.textContent)`));
await shot("dark-6-kinkakuji");
console.log("console:", consoleLines.filter((l) => !l.includes("[vite]")).slice(0, 20));
chrome.kill();
process.exit(0);
