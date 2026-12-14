// Data sanity gate (docs/SPEC-v2.md 12.6). Run before every deploy; a failure stops the deploy so
// the previous data stays live.
//   node scripts/check_data.mjs [--baseline <build-info.json path or https URL>] [--today YYYYMMDD]
// Checks:
//  1. every feed's validity covers today (Kyoto time), unless scripts/data_policy.json has an explicit,
//     unexpired "approximate" exception for that feed; warns 21 days before a feed expires;
//  2. stop / trip / route / place counts within ±20% of the baseline build (the live site in CI);
//  3. no stop, station, exit or place outside the Kyoto bounding box;
//  4. every route has at least one trip; each fresh feed has service today;
//  5. build-info.json matches the data files (SHA-256) and fares cover every boardable ride;
//  6. data built from third-party mirrors is flagged (allowed only while the policy says so).
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createNetwork, kyotoNow, serviceActive, addDays } from "../site/js/router.js";
import { BBOX, inBBox } from "../site/js/fragment.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA = join(ROOT, "site", "data");
const args = process.argv.slice(2);
const arg = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const today = +(arg("--today") || kyotoNow().ymd);
const errors = [], warns = [];
const fail = (m) => errors.push(m), warn = (m) => warns.push(m);
const fmt = (n) => `${String(n).slice(0, 4)}-${String(n).slice(4, 6)}-${String(n).slice(6, 8)}`;

const read = (f) => readFileSync(join(DATA, f));
const T = JSON.parse(read("transit.json"));
const P = JSON.parse(read("places.json")).places;
const F = JSON.parse(read("fares.json"));
const info = JSON.parse(read("build-info.json"));
const policy = JSON.parse(readFileSync(join(ROOT, "scripts", "data_policy.json"), "utf8"));
const net = createNetwork(T);

// 5a. build-info matches the files
for (const [f, h] of Object.entries(info.sha256)) {
  const got = createHash("sha256").update(read(f)).digest("hex");
  if (got !== h) fail(`build-info.json: ${f} SHA-256 mismatch (data changed without rebuilding?)`);
}

// 1 + 6. feed validity and provenance
for (const f of T.feeds) {
  const ex = policy.approximate?.[f.key];
  const exOk = ex && today <= +ex.until.replace(/-/g, "");
  if (today < f.start) fail(`${f.key}: timetable starts ${fmt(f.start)}, after today ${fmt(today)}`);
  if (today > f.end) {
    if (exOk) warn(`${f.key}: timetable expired ${fmt(f.end)}; allowed as "approximate" until ${ex.until} (${ex.reason})`);
    else fail(`${f.key}: timetable expired ${fmt(f.end)}${ex ? ` and its approximate exception ended ${ex.until}` : ""}: refresh the data`);
  } else if (f.end < addDays(today, 21)) warn(`${f.key}: timetable ends ${fmt(f.end)} (within 3 weeks)`);
  if (f.stale !== (today > f.end) && !(f.stale && today > f.end)) warn(`${f.key}: "stale" flag was set at build time (${f.stale}); rebuild to refresh it`);
  const src = f.source || "unknown";
  if (src !== "odpt") {
    const m = policy.mirror_data_allowed_until;
    if (m && today <= +m.replace(/-/g, "")) warn(`${f.key}: data source is "${src}", not the official ODPT download (allowed until ${m}; see docs/VERIFIED.md)`);
    else fail(`${f.key}: data source is "${src}". Releases must use the official ODPT downloads (ODPT_KEY).`);
  }
}

// 3. bounding box (build_data.py and fragment.js must use the same one)
const pyBox = /^BBOX = \(([^)]*)\)/m.exec(readFileSync(join(ROOT, "scripts", "build_data.py"), "utf8"));
if (!pyBox || pyBox[1].split(",").map(Number).join() !== [BBOX.south, BBOX.north, BBOX.west, BBOX.east].join()) fail("BBOX in scripts/build_data.py differs from site/js/fragment.js");
const out = [];
net.stops.forEach((s) => { if (!inBBox(s.lat, s.lon)) out.push(`stop ${s.ja} ${s.lat},${s.lon}`); });
for (const st of net.stations) {
  if (!inBBox(st.lat, st.lon)) out.push(`station ${st.ja}`);
  for (const e of st.exits) if (!inBBox(e.lat, e.lon)) out.push(`exit ${st.ja} ${e.no}`);
}
P.forEach((p) => { if (!inBBox(p[3], p[4])) out.push(`place ${p[2]}`); });
if (out.length) fail(`${out.length} points outside the Kyoto box ${JSON.stringify(BBOX)}: ${out.slice(0, 5).join("; ")}`);

// 4. routes have trips; fresh feeds run today
const tripsByRoute = new Map();
for (const p of T.patterns) tripsByRoute.set(p[0], (tripsByRoute.get(p[0]) || 0) + p[6].length);
const noTrips = T.routes.map((r, i) => [r, i]).filter(([, i]) => !tripsByRoute.get(i));
if (noTrips.length) {
  const msg = `${noTrips.length} route(s) have no trips: ${noTrips.slice(0, 8).map(([r]) => r[2] || r[7]).join(", ")}`;
  if (noTrips.length > T.routes.length * 0.1) fail(msg); else warn(msg);
}
for (const [fi, f] of T.feeds.entries()) {
  if (today < f.start || today > f.end) continue;
  const active = net.services.some((s, si) => s.feed === fi && serviceActive(net, si, today));
  if (!active) fail(`${f.key}: no service runs today (${fmt(today)}) although the timetable is valid`);
}

// 5b. fares
for (const k of ["citybus", "kyotobus"]) {
  const op = F.operators[k];
  if (!op) { fail(`fares.json: operator ${k} missing`); continue; }
  if (op.coverage < 0.98) fail(`fares: only ${(op.coverage * 100).toFixed(1)}% of ${k} rides have a fare`);
}
if (!F.operators.subway || F.operators.subway.matrix.length !== net.stations.length) fail("fares: subway matrix does not match the stations");
if (!F.operators.citybus?.uniform || F.operators.citybus.uniform.adult !== 230) warn("fares: City Bus uniform fare is not ¥230: check docs/VERIFIED.md and scripts/fares_manual.json");

// 2. counts vs baseline
const baseline = arg("--baseline");
if (baseline) {
  let base = null;
  try {
    if (/^https:\/\//.test(baseline)) {
      const r = await fetch(baseline, { signal: AbortSignal.timeout(15000) });
      if (r.ok) base = await r.json(); else warn(`baseline ${baseline}: HTTP ${r.status} (first build with build-info?) — count check skipped`);
    } else if (existsSync(baseline)) base = JSON.parse(readFileSync(baseline, "utf8"));
    else warn(`baseline ${baseline} not found — count check skipped`);
  } catch (e) { warn(`baseline ${baseline}: ${e.message} — count check skipped`); }
  if (base?.counts) {
    for (const [k, v] of Object.entries(info.counts)) {
      const b = base.counts[k];
      if (!b) continue;
      const ch = (v - b) / b;
      if (Math.abs(ch) > 0.2) fail(`${k}: ${b} → ${v} (${(ch * 100).toFixed(0)}%), more than ±20% vs the baseline`);
    }
  }
}

for (const w of warns) console.log("warn: " + w);
if (errors.length) { console.error("data check FAILED\n  " + errors.join("\n  ")); process.exit(1); }
console.log(`data check ok for ${fmt(today)}: ${JSON.stringify(info.counts)}`);
