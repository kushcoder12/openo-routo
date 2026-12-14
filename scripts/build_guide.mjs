// Build the static, text-first guide (readable by people, search engines and AI assistants)
// from the same data and router the app uses.   Run:  node scripts/build_guide.mjs
import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createNetwork, planMany, departures, fmtTime, haversine, walkMin, walkMeters, addDays, weekdayMon0, compass, bearing,
} from "../site/js/router.js";
import { journeyFare, yen } from "../site/js/fares.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = join(ROOT, "site");
const OUT = join(SITE, "guide");
const BASE_URL = process.env.SITE_URL || "https://kushcoder12.github.io/openo-routo/";

const T = JSON.parse(readFileSync(join(SITE, "data/transit.json")));
const PL = JSON.parse(readFileSync(join(SITE, "data/places.json"))).places;
const net = createNetwork(T);
const FARES = JSON.parse(readFileSync(join(SITE, "data/fares.json")));
const fareText = (j) => { const f = journeyFare(FARES, net, j); return !f.parts.length ? "" : f.complete ? `adult fare ${yen(f.total)}` : "fare varies"; };

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const slug = (s) => String(s).normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "x";
const fmtDist = (m) => (m < 950 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);
const gmaps = (lat, lon) => `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`;
const ymdStr = (n) => `${String(n).slice(0, 4)}-${String(n).slice(4, 6)}-${String(n).slice(6, 8)}`;
const dayName = (n) => new Date(Date.UTC(Math.floor(n / 10000), Math.floor(n / 100) % 100 - 1, n % 100)).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

// representative days: next weekday (Tue–Fri), next Saturday, next Sunday after the build date
const built = +T.built.replace(/-/g, "");
let d = addDays(built, 1);
const DAYS = {};
for (let i = 0; i < 14 && Object.keys(DAYS).length < 3; i++, d = addDays(d, 1)) {
  const wd = weekdayMon0(d);
  if (wd >= 1 && wd <= 3 && !DAYS.weekday) DAYS.weekday = d;
  if (wd === 5 && !DAYS.saturday) DAYS.saturday = d;
  if (wd === 6 && !DAYS.sunday) DAYS.sunday = d;
}
const DAY_LABEL = { weekday: "Weekdays (Mon–Fri)", saturday: "Saturday", sunday: "Sunday & holidays" };

const routeName = (R) => R.mode === "subway" ? `Subway ${R.en}` : R.feed === 1 ? `City Bus ${R.short}` : `Kyoto Bus ${R.short || ""}`.trim();
const routeFile = (ri) => `routes/${net.routes[ri].feed}-${slug(net.routes[ri].id)}.html`;
const stationFile = (st) => `subway/${st.code || st.id}.html`;
const groupFile = (gi) => `stops/${gi}-${slug(net.groups[gi].en || "stop")}.html`;
const stopDisplay = (s) => `${s.en || s.ja}${s.code ? ` (pole ${s.code})` : ""}`;

function page(title, body, depth = 1, desc = "") {
  const up = "../".repeat(depth);
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'none'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<title>${esc(title)} · openo routo Kyoto</title>
<meta name="description" content="${esc(desc || title)}">
<link rel="stylesheet" href="${up}guide/guide.css"></head>
<body><nav class="crumbs"><a href="${up}index.html">🧭 Route finder</a> · <a href="${up}guide/index.html">Guide</a></nav>
${body}
<footer><p>Built ${esc(T.built)} from official open timetables and fare tables (Kyoto Municipal Transportation Bureau, Kyoto Bus via ODPT) and OpenStreetMap (ODbL). Timetables change; check the board at the stop. <a href="${up}llms.txt">llms.txt</a></p></footer>
</body></html>`;
}

// ------------------------------------------------------------ timetable helpers
function dayDeps(stopIdx, ymd) {
  return departures(net, stopIdx, ymd, 0, 1440 + 240).filter((x) => x.dep < 1440 + 240);
}
function byHour(times) {
  const h = new Map();
  for (const t of times) { const k = Math.floor(t / 60); if (!h.has(k)) h.set(k, []); h.get(k).push(String(t % 60).padStart(2, "0")); }
  return [...h].map(([k, v]) => `<tr><th>${String(k % 24).padStart(2, "0")}</th><td>${v.join(" ")}</td></tr>`).join("");
}
function freqText(times) {
  const mid = times.filter((t) => t >= 600 && t < 960).length;
  if (!times.length) return "no service";
  const per = mid / 6;
  const every = per >= 1 ? `about every ${Math.max(1, Math.round(60 / per))} min midday` : `${mid} between 10:00 and 16:00`;
  return `${times.length} departures, first ${fmtTime(times[0])}, last ${fmtTime(times[times.length - 1])}, ${every}`;
}
function groupDeps(stopIdx) {
  // { key -> { route, head, headEn, days: {weekday:[...], saturday:[...], sunday:[...]}, approx } }
  const out = new Map();
  for (const [dk, ymd] of Object.entries(DAYS)) {
    for (const x of dayDeps(stopIdx, ymd)) {
      const k = x.route + "|" + x.head;
      if (!out.has(k)) out.set(k, { route: x.route, head: x.head, headEn: x.headEn, last: x.last, days: { weekday: [], saturday: [], sunday: [] }, approx: x.approx });
      out.get(k).days[dk].push(x.dep);
    }
  }
  return [...out.values()].sort((a, b) => (net.routes[a.route].short || "").localeCompare(net.routes[b.route].short || "", "en", { numeric: true }));
}

// ------------------------------------------------------------ journey summary (text)
function journeyText(j, toLabel) {
  const parts = [];
  for (const L of j.legs) {
    if (L.type === "access") {
      const s = net.stops[L.stop];
      if (s.station >= 0) parts.push(`walk ${L.min} min to ${net.stations[s.station].en} Station${L.exit ? ` (enter at Exit ${L.exit.no})` : ""}`);
      else parts.push(`walk ${L.min} min to bus stop ${stopDisplay(s)}`);
    } else if (L.type === "ride") {
      const R = net.routes[L.route], a = net.stops[L.fromStop], b = net.stops[L.toStop];
      const n = L.via.length - 1;
      if (R.mode === "subway") parts.push(`${R.en} toward ${L.headEn || L.head} from ${net.stations[a.station].en} (platform ${a.code}) to ${net.stations[b.station].en}, ${n} stop${n > 1 ? "s" : ""}, ${L.arr - L.dep} min`);
      else parts.push(`${routeName(R)} toward ${L.headEn || L.head} from ${stopDisplay(a)} to ${stopDisplay(b)}, ${n} stop${n > 1 ? "s" : ""}, ~${L.arr - L.dep} min`);
    } else if (L.type === "transfer") {
      const a = net.stops[L.fromStop], b = net.stops[L.toStop];
      if (a.station >= 0 && b.station >= 0) parts.push(`change trains (${L.min} min)`);
      else if (a.station >= 0) parts.push(`leave by Exit ${L.exitOut?.no ?? "?"} and walk ${L.min} min to bus stop ${stopDisplay(b)}`);
      else if (b.station >= 0) parts.push(`walk ${L.min} min to ${net.stations[b.station].en} Station${L.exitIn ? ` (Exit ${L.exitIn.no})` : ""}`);
      else parts.push(`walk ${L.min} min to ${stopDisplay(b)}`);
    } else if (L.type === "egress") {
      const s = net.stops[L.stop];
      if (s.station >= 0 && L.exit) parts.push(`leave by Exit ${L.exit.no} (${L.exit.en || L.exit.ja}) and walk about ${L.min - 3} min to ${toLabel}`);
      else parts.push(`walk ${L.min} min (${fmtDist(walkMeters(L.m))}) to ${toLabel}`);
    }
  }
  return parts.join(" → ");
}

// ================================================================ pages
rmSync(OUT, { recursive: true, force: true });
for (const sub of ["subway", "stops", "routes", "places"]) mkdirSync(join(OUT, sub), { recursive: true });
writeFileSync(join(OUT, "guide.css"), `
:root{color-scheme:light dark}
body{font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Hiragino Sans","Noto Sans JP",sans-serif;max-width:900px;margin:0 auto;padding:16px 18px 40px;color:#15181d;background:#fff}
a{color:#c13a24}h1{font-size:1.6em;line-height:1.2;margin:.4em 0}h2{margin-top:1.6em;font-size:1.2em;border-bottom:1px solid #e2e5ea;padding-bottom:4px}h3{font-size:1.02em;margin:1.2em 0 .3em}
table{border-collapse:collapse;width:100%;font-size:14px;margin:.4em 0}th,td{border-bottom:1px solid #e2e5ea;padding:5px 8px;text-align:left;vertical-align:top}
.tt th{width:2.5em;color:#5d6573;font-variant-numeric:tabular-nums}.tt td{font-variant-numeric:tabular-nums;letter-spacing:.02em}
.pole{display:inline-block;min-width:1.6em;padding:0 .35em;border-radius:5px;background:#15181d;color:#fff;font-weight:800;text-align:center}
.muted,.crumbs,footer{color:#5d6573;font-size:13px}.ja{font-family:"Hiragino Sans","Noto Sans JP",sans-serif}
.cols{columns:2 240px}.cols li{break-inside:avoid}
.badge{display:inline-block;padding:0 .4em;border-radius:5px;color:#fff;font-weight:700;font-size:13px}
details summary{cursor:pointer;color:#c13a24}
@media(prefers-color-scheme:dark){body{color:#e9ebef;background:#0e1014}a,details summary{color:#ff8a70}th,td,h2{border-color:#2a2f38}.muted,.crumbs,footer,.tt th{color:#a3abb9}.pole{background:#e9ebef;color:#0e1014}}
`);

const feedNotes = net.feeds.map((f) => `<li><b>${esc(f.en)}</b> (${esc(f.ja)}): timetable ${esc(f.version)}, valid ${ymdStr(f.start)} → ${ymdStr(f.end)}${f.stale ? " — <b>expired; times shown are from its last week of validity, matched by weekday, so treat them as approximate</b>" : ""}</li>`).join("");
const dayNote = `<p class="muted">Times below are for ${Object.entries(DAYS).map(([k, v]) => `${DAY_LABEL[k]} (as run on ${dayName(v)})`).join("; ")}. Hours after midnight are shown as 00, 01.</p>`;

// ---------------------------------------------------------------- subway
const nearPlaces = (lat, lon, maxM, kinds, limit) => PL
  .filter((p) => kinds.includes(p[0]) && (p[1] || p[5]))
  .map((p) => ({ p, m: haversine(lat, lon, p[3], p[4]) })).filter((x) => x.m <= maxM)
  .sort((a, b) => b.p[6] - a.p[6] || a.m - b.m).slice(0, limit);
const SIGHT_KINDS = ["sight", "temple", "shrine", "park", "museum", "shop", "street"];
const nearestExitOf = (st, lat, lon) => st.exits.map((e) => ({ e, m: haversine(lat, lon, e.lat, e.lon) })).sort((a, b) => a.m - b.m)[0];

for (const st of net.stations) {
  const lines = st.lines.map((l) => (l === "KAR" ? "Karasuma Line" : "Tozai Line"));
  let b = `<h1>${esc(st.en)} Station <span class="ja">${esc(st.ja)}駅</span></h1>
<p>Kyoto Municipal Subway · station code <b>${esc(st.code)}</b> · ${lines.join(", ")} · romaji: ${esc(st.rom)} · reading: <span class="ja">${esc(st.kana)}</span> · <a href="${gmaps(st.lat, st.lon)}">map</a></p>`;
  b += `<h2>Exits (出入口)</h2><table><tr><th>Exit</th><th>Comes up at</th><th>Japanese</th><th>Location</th></tr>`;
  for (const e of st.exits) b += `<tr><td><b>Exit ${esc(e.no)}</b></td><td>${esc(e.en)}</td><td class="ja">${esc(e.ja)}</td><td><a href="${gmaps(e.lat, e.lon)}">${e.lat}, ${e.lon}</a></td></tr>`;
  b += `</table>`;
  b += `<h2>Trains</h2>${dayNote}`;
  for (const pi of st.platforms) {
    const g = groupDeps(pi);
    for (const x of g) {
      const R = net.routes[x.route];
      b += `<h3>Platform ${esc(net.stops[pi].code)} · ${esc(R.en)} toward ${esc(x.headEn || x.head)} <span class="ja">(${esc(x.head)})</span></h3>`;
      for (const dk of Object.keys(DAYS)) {
        if (!x.days[dk].length) continue;
        b += `<details><summary>${DAY_LABEL[dk]}: ${freqText(x.days[dk])}</summary><table class="tt">${byHour(x.days[dk])}</table></details>`;
      }
    }
  }
  // bus stops near exits
  const poles = new Map();
  for (const e of st.exits) for (const si of net.stopsNear(e.lat, e.lon, 350)) {
    const s = net.stops[si];
    if (s.station >= 0) continue;
    const m = haversine(e.lat, e.lon, s.lat, s.lon);
    if (m > 350) continue;
    if (!poles.has(si) || poles.get(si).m > m) poles.set(si, { s, m, exit: e });
  }
  if (poles.size) {
    b += `<h2>Bus stops next to the exits</h2><table><tr><th>Bus stop</th><th>Pole</th><th>Nearest exit</th><th>Routes from this pole</th></tr>`;
    for (const { s, m, exit } of [...poles.values()].sort((a, c) => a.m - c.m).slice(0, 14)) {
      const routes = [...new Map(net.stopPatterns[s.i].filter(([p, pos]) => pos < net.patterns[p].n - 1).map(([p]) => {
        const P = net.patterns[p];
        return [P.route + P.head, `${esc(net.routes[P.route].short || routeName(net.routes[P.route]))} → ${esc(P.headEn || P.head)}`];
      })).values()].slice(0, 8);
      b += `<tr><td><a href="../${groupFile(s.group)}">${esc(s.en || s.ja)}</a> <span class="ja">${esc(s.ja)}</span></td><td>${s.code ? `<span class="pole">${esc(s.code)}</span>` : "–"}</td><td>Exit ${esc(exit.no)} (${fmtDist(walkMeters(m))})</td><td>${routes.join("<br>") || "<span class=muted>arrivals only</span>"}</td></tr>`;
    }
    b += `</table>`;
  }
  const sights = nearPlaces(st.lat, st.lon, 900, SIGHT_KINDS, 15);
  if (sights.length) {
    b += `<h2>Sights within walking distance</h2><ul>`;
    for (const { p } of sights) {
      const ne = nearestExitOf(st, p[3], p[4]);
      if (!ne) continue;
      b += `<li><b>${esc(p[1] || p[5].split(";")[0])}</b> <span class="ja">${esc(p[2])}</span> — use <b>Exit ${esc(ne.e.no)}</b>, then ${walkMin(ne.m)} min walk (${fmtDist(walkMeters(ne.m))}) heading ${compass(bearing(ne.e.lat, ne.e.lon, p[3], p[4]))}</li>`;
    }
    b += `</ul>`;
  }
  writeFileSync(join(OUT, stationFile(st)), page(`${st.en} Station (${st.ja}) exits, trains, buses`, b, 2, `${st.en} Station ${st.code}: all exits with locations, train times, and nearby bus stops.`));
}

// ---------------------------------------------------------------- bus stops
net.groups.forEach((g, gi) => {
  let b = `<h1>${esc(g.en || g.ja)} <span class="ja">${esc(g.ja)}</span> bus stop</h1>
<p>${g.stops.length} pole${g.stops.length > 1 ? "s" : ""}. In Kyoto one stop name often has several poles (乗り場) on different corners; each pole serves different routes and directions. Check the pole letter. <a href="${gmaps(g.lat, g.lon)}">map</a></p>`;
  b += `<h2>Poles</h2>`;
  for (const si of g.stops) {
    const s = net.stops[si];
    const deps = groupDeps(si);
    const feed = net.feeds[s.feed];
    b += `<h3>${s.code ? `Pole <span class="pole">${esc(s.code)}</span>` : "Stop"} · ${esc(feed.en)} · <a href="${gmaps(s.lat, s.lon)}">${s.lat}, ${s.lon}</a></h3>`;
    if (!deps.length) { b += `<p class="muted">Buses only drop off here (or no service on the sample days).</p>`; continue; }
    b += `<table><tr><th>Route</th><th>Toward</th><th>${DAY_LABEL.weekday}</th><th>Sat / Sun</th></tr>`;
    for (const x of deps) {
      const R = net.routes[x.route];
      b += `<tr><td><a href="../${routeFile(x.route)}">${esc(routeName(R))}</a></td><td>${esc(x.headEn || x.head)}<br><span class="ja muted">${esc(x.head)}</span></td><td>${x.days.weekday.length ? freqText(x.days.weekday) : "–"}</td><td>${x.days.saturday.length ? "Sat: " + x.days.saturday.length + " buses" : "Sat –"} · ${x.days.sunday.length ? "Sun: " + x.days.sunday.length + " buses" : "Sun –"}${x.approx ? "<br><b>approximate (older timetable)</b>" : ""}</td></tr>`;
    }
    b += `</table>`;
    for (const x of deps) {
      if (!x.days.weekday.length) continue;
      const R = net.routes[x.route];
      b += `<details><summary>${esc(routeName(R))} → ${esc(x.headEn || x.head)}: weekday times</summary><table class="tt">${byHour(x.days.weekday)}</table></details>`;
    }
  }
  const exits = [];
  for (const st of net.stations) for (const e of st.exits) {
    const m = haversine(g.lat, g.lon, e.lat, e.lon);
    if (m < 450) exits.push({ st, e, m });
  }
  if (exits.length) {
    b += `<h2>Subway nearby</h2><ul>${exits.sort((a, c) => a.m - c.m).slice(0, 6).map(({ st, e, m }) => `<li><a href="../${stationFile(st)}">${esc(st.en)} Station</a> Exit ${esc(e.no)} (${esc(e.en)}) — ${fmtDist(walkMeters(m))}</li>`).join("")}</ul>`;
  }
  const sights = nearPlaces(g.lat, g.lon, 600, SIGHT_KINDS, 8);
  if (sights.length) b += `<h2>Nearby</h2><ul>${sights.map(({ p, m }) => `<li>${esc(p[1] || p[5].split(";")[0])} <span class="ja">${esc(p[2])}</span> — ${walkMin(m)} min walk</li>`).join("")}</ul>`;
  writeFileSync(join(OUT, groupFile(gi)), page(`${g.en || g.ja} (${g.ja}) bus stop: poles, routes, times`, b, 2, `Bus stop ${g.en} ${g.ja}: which pole serves which bus route and direction, with times.`));
});

// ---------------------------------------------------------------- routes
const patsByRoute = new Map();
net.patterns.forEach((p) => { if (!patsByRoute.has(p.route)) patsByRoute.set(p.route, []); patsByRoute.get(p.route).push(p); });
for (const [ri, pats] of patsByRoute) {
  const R = net.routes[ri];
  let b = `<h1>${esc(routeName(R))} <span class="ja">${esc(R.ja)}</span></h1><p>${esc(net.feeds[R.feed].en)}${R.en && R.mode !== "subway" ? " · " + esc(R.en) : ""}</p>`;
  // main variants: most trips per headsign
  const byHead = new Map();
  for (const p of pats) { const k = p.head; if (!byHead.has(k) || byHead.get(k).nTrips < p.nTrips) byHead.set(k, p); }
  for (const p of [...byHead.values()].sort((a, c) => c.nTrips - a.nTrips)) {
    const t0 = p.times[0];
    b += `<h2>Toward ${esc(p.headEn || p.head)} <span class="ja muted">${esc(p.head)}</span></h2><ol>`;
    p.stops.forEach((si, k) => {
      const s = net.stops[si];
      const lbl = s.station >= 0 ? `<a href="../${stationFile(net.stations[s.station])}">${esc(net.stations[s.station].en)}</a>` : `<a href="../${groupFile(s.group)}">${esc(s.en || s.ja)}</a>`;
      b += `<li>${lbl} <span class="ja muted">${esc(s.ja)}</span>${s.code ? ` <span class="pole">${esc(s.code)}</span>` : ""} <span class="muted">+${p.times[k] - t0} min</span></li>`;
    });
    b += `</ol>`;
  }
  writeFileSync(join(OUT, routeFile(ri)), page(`${routeName(R)} stops and directions`, b, 2));
}

// ---------------------------------------------------------------- places
const ORIGINS = [
  { label: "Kyoto Station", lat: 34.98580, lon: 135.75880 },
  { label: "Shijo Kawaramachi (downtown)", lat: 35.00380, lon: 135.76920 },
];
const placeKinds = ["sight", "temple", "shrine", "park", "museum", "street", "shop"];
const top = PL.filter((p) => placeKinds.includes(p[0]) && p[6] >= 7 && (p[1] || p[5])).sort((a, b) => b[6] - a[6]).slice(0, 450);
const placeFiles = [];
const usedSlugs = new Set();
const TIME = 10 * 60;
for (const p of top) {
  const [cat, en, ja, lat, lon, alias] = p;
  const name = en || alias.split(";")[0];
  let s = slug(name);
  while (usedSlugs.has(s)) s += "-2";
  usedSlugs.add(s);
  const file = `places/${s}.html`;
  placeFiles.push({ p, file, name });
  let b = `<h1>How to get to ${esc(name)} <span class="ja">${esc(ja)}</span></h1>
<p>${esc(cat)} · <a href="${gmaps(lat, lon)}">${lat}, ${lon}</a>${alias ? ` · also called: ${esc(alias)}` : ""}</p>`;
  // nearest subway
  const ex = [];
  for (const st of net.stations) { const n = nearestExitOf(st, lat, lon); if (n && n.m < 1300) ex.push({ st, ...n }); }
  ex.sort((a, c) => a.m - c.m);
  if (ex.length) b += `<h2>Nearest subway</h2><ul>${ex.slice(0, 3).map(({ st, e, m }) => `<li><a href="../${stationFile(st)}">${esc(st.en)} Station</a> (${esc(st.code)}) — <b>Exit ${esc(e.no)}</b> (${esc(e.en)}), then ${walkMin(m)} min walk (${fmtDist(walkMeters(m))}) heading ${compass(bearing(e.lat, e.lon, lat, lon))}</li>`).join("")}</ul>`;
  // nearest bus poles
  const poles = [...net.stopsNear(lat, lon, 600)].map((i) => net.stops[i]).filter((x) => x.station < 0)
    .map((x) => ({ x, m: haversine(lat, lon, x.lat, x.lon) })).filter((o) => o.m <= 600).sort((a, c) => a.m - c.m).slice(0, 8);
  if (poles.length) {
    b += `<h2>Nearest bus stops</h2><table><tr><th>Stop</th><th>Pole</th><th>Walk</th><th>Departing routes → direction</th></tr>`;
    for (const { x, m } of poles) {
      const rs = [...new Set(net.stopPatterns[x.i].filter(([pi, pos]) => pos < net.patterns[pi].n - 1)
        .map(([pi]) => `${routeName(net.routes[net.patterns[pi].route])} → ${net.patterns[pi].headEn || net.patterns[pi].head}`))].slice(0, 8);
      b += `<tr><td><a href="../${groupFile(x.group)}">${esc(x.en || x.ja)}</a> <span class="ja">${esc(x.ja)}</span></td><td>${x.code ? `<span class="pole">${esc(x.code)}</span>` : "–"}</td><td>${walkMin(m)} min</td><td>${rs.map(esc).join("<br>") || "<span class=muted>drop-off only</span>"}</td></tr>`;
    }
    b += `</table>`;
  }
  // rail
  const rail = PL.filter((q) => q[0] === "rail").map((q) => ({ q, m: haversine(lat, lon, q[3], q[4]) })).filter((o) => o.m < 900).sort((a, c) => a.m - c.m).slice(0, 3);
  if (rail.length) b += `<h2>Train stations nearby (not in this app's timetable)</h2><ul>${rail.map(({ q, m }) => `<li>${esc(q[1] || q[2])} <span class="ja">${esc(q[2])}</span> (${esc(q[7] || "railway")}) — ${walkMin(m)} min walk</li>`).join("")}</ul>`;
  // sample journeys
  b += `<h2>Sample routes (weekday, leaving 10:00)</h2><p class="muted">Computed from the timetable for ${dayName(DAYS.weekday)}. Open the route finder for live options.</p><ul>`;
  for (const o of ORIGINS) {
    const r = planMany(net, { from: o, to: { lat, lon }, ymd: DAYS.weekday, time: TIME }, 1);
    const j = r.journeys[0];
    const link = `${BASE_URL}#from=${o.lat},${o.lon},${encodeURIComponent(o.label)}&to=${lat},${lon},${encodeURIComponent(name)}`;
    if (!j) { b += `<li>From <b>${esc(o.label)}</b>: no direct timetable connection found; walking takes about ${r.direct?.min} min.</li>`; continue; }
    b += `<li>From <b>${esc(o.label)}</b> (${j.arrive - j.leave} min${j.approx ? ", approximate" : ""}${fareText(j) ? ", " + fareText(j) : ""}): ${esc(journeyText(j, name))}. <a href="${esc(link)}">Open in route finder</a></li>`;
  }
  b += `</ul>`;
  writeFileSync(join(OUT, file), page(`How to get to ${name} (${ja}) by subway and bus`, b, 2, `Getting to ${name} in Kyoto: nearest subway exit, bus stops and poles, sample routes.`));
}

// ---------------------------------------------------------------- index + lists
const stationsList = net.stations.slice().sort((a, b) => (a.code || "").localeCompare(b.code || ""));
let idx = `<h1>Kyoto subway & bus guide</h1>
<p>Plain-text companion to the <a href="../index.html">openo routo route finder</a>. Every subway station with its numbered exits, every bus stop with its poles (A, B, C…), every route, and directions to ${placeFiles.length} sights. Generated from official open timetables. Readable by people, search engines and AI assistants.</p>
<h2>How Kyoto transit works (quick)</h2>
<ul>
<li><b>Subway</b>: two lines. <b>Karasuma Line</b> (green, K-numbers) runs north–south under Karasuma-dori through Kyoto Station, Shijo, Karasuma Oike, Marutamachi, Imadegawa, Kitaoji. <b>Tozai Line</b> (vermilion, T-numbers) runs east–west under Oike/Sanjo through Nijojo-mae, Karasuma Oike, Sanjo Keihan, Higashiyama. Change lines at <b>Karasuma Oike</b>.</li>
<li><b>Exits</b>: stations have many numbered exits (1, 2, 4-1…) that come up on different street corners. The exit you use can save 5–10 minutes. Each station page lists where each exit comes up.</li>
<li><b>City Bus</b> (green buses, 京都市バス): one stop name usually has several <b>poles</b> on different corners, each with different routes and directions. Board through the middle or rear door, pay at the front when getting off. Most central rides cost a flat ¥230; IC cards (ICOCA, Suica) work.</li>
<li><b>Kyoto Bus</b> (京都バス, cream/red buses) serves Arashiyama, Ohara, Kurama/Kibune and the north.</li>
<li>Trains run by <b>JR</b>, <b>Keihan</b>, <b>Hankyu</b>, <b>Randen</b> and <b>Eizan</b> are often the fastest way to Fushimi Inari, Arashiyama, Uji and the north. This guide lists them as nearby stations but has no timetables for them.</li>
</ul>
<h2>Timetable data</h2><ul>${feedNotes}</ul>
<h2>Subway stations</h2><ul class="cols">${stationsList.map((st) => `<li><a href="${stationFile(st)}">${esc(st.code)} ${esc(st.en)}</a> <span class="ja muted">${esc(st.ja)}</span></li>`).join("")}</ul>
<h2>Top sights: how to get there</h2><ul class="cols">${placeFiles.slice(0, 120).map((x) => `<li><a href="${x.file}">${esc(x.name)}</a> <span class="ja muted">${esc(x.p[2])}</span></li>`).join("")}</ul>
<p><a href="places/index.html">All ${placeFiles.length} places →</a></p>
<h2>Bus stops</h2><p><a href="stops/index.html">All ${net.groups.length} bus stops (A–Z) →</a></p>
<h2>Bus routes</h2><p><a href="routes/index.html">All ${patsByRoute.size} routes →</a></p>`;
writeFileSync(join(OUT, "index.html"), page("Kyoto subway & bus guide", idx, 1, "Kyoto subway stations, exits, bus stops, bus poles and routes as plain text."));

const stopsSorted = net.groups.map((g, gi) => ({ g, gi })).sort((a, b) => (a.g.en || a.g.ja).localeCompare(b.g.en || b.g.ja));
writeFileSync(join(OUT, "stops/index.html"), page("All Kyoto bus stops", `<h1>All bus stops</h1><ul class="cols">${stopsSorted.map(({ g, gi }) => {
  const codes = [...new Set(g.stops.map((s) => net.stops[s].code).filter(Boolean))].sort();
  return `<li><a href="../${groupFile(gi)}">${esc(g.en || g.ja)}</a> <span class="ja muted">${esc(g.ja)}</span>${codes.length ? ` <span class="muted">poles ${esc(codes.join(" "))}</span>` : ""}</li>`;
}).join("")}</ul>`, 2));
writeFileSync(join(OUT, "routes/index.html"), page("All Kyoto bus & subway routes", `<h1>All routes</h1><ul class="cols">${[...patsByRoute.keys()].sort((a, b) => net.routes[a].feed - net.routes[b].feed || (net.routes[a].short || "").localeCompare(net.routes[b].short || "", "en", { numeric: true })).map((ri) => `<li><a href="../${routeFile(ri)}">${esc(routeName(net.routes[ri]))}</a> <span class="muted">${esc(net.routes[ri].en || net.routes[ri].ja)}</span></li>`).join("")}</ul>`, 2));
writeFileSync(join(OUT, "places/index.html"), page("Kyoto sights: how to get there", `<h1>Sights: how to get there</h1><ul class="cols">${placeFiles.slice().sort((a, b) => a.name.localeCompare(b.name)).map((x) => `<li><a href="../${x.file}">${esc(x.name)}</a> <span class="ja muted">${esc(x.p[2])}</span></li>`).join("")}</ul>`, 2));

// ---------------------------------------------------------------- llms.txt
const llms = `# openo routo — Kyoto subway & bus route finder

> Free, open-source Kyoto transit helper built from the official open timetables
> (Kyoto Municipal Subway, Kyoto City Bus, Kyoto Bus via ODPT) and OpenStreetMap.
> The app (${BASE_URL}) computes routes in the browser with JavaScript.
> Everything below is static HTML that you can read without running scripts.

## How to use this site to answer a Kyoto transit question
1. Find the origin: if the person names a subway exit ("Shijo exit 6"), open the station page;
   each exit has coordinates and the street corner it comes up at.
2. Find the destination on the sights pages (guide/places/), which list the nearest subway
   exit and nearest bus stops with their pole letters and routes.
3. Check the bus stop page for which pole serves which route and direction, with times.
4. To give a person an exact, live, clickable route, build this link (they open it on their phone):
   ${BASE_URL}#from=<lat>,<lon>,<label>&to=<lat>,<lon>,<label>
   Optional: &at=YYYY-MM-DDTHH:MM (Kyoto time). Example:
   ${BASE_URL}#from=35.0022,135.7594,Shijo%20Exit%206&to=35.0233,135.76347,Kyoto%20Gyoen
   Rules: both points must be inside the Kyoto area (34.86–35.16 N, 135.58–135.90 E); labels are
   plain text, at most 80 characters; "at" must be within yesterday … 30 days ahead. Anything else
   is ignored by the app.

## Key pages
- Guide home: ${BASE_URL}guide/index.html
- Subway stations (exits, train times, buses at each exit): ${BASE_URL}guide/subway/K09.html (Shijo), ${BASE_URL}guide/subway/K11.html (Kyoto)
- All bus stops and poles: ${BASE_URL}guide/stops/index.html
- All routes: ${BASE_URL}guide/routes/index.html
- Sights (how to get there): ${BASE_URL}guide/places/index.html

## Fares
- Fares come from the operators' official fare tables (GTFS fare files), checked against the official
  fare pages: ${BASE_URL}data/fares.json (machine-readable, with sources and dates).
- Kyoto City Bus inside the uniform-fare zone: adult ${yen(FARES.operators.citybus.uniform.adult)}, child ${yen(FARES.operators.citybus.uniform.child)}. Routes outside that zone and Kyoto Bus charge by distance.
- Subway: adult ${FARES.operators.subway.adult.map(yen).join(" / ")} by distance (one fare per subway trip, including a change of line).
- The app shows the fare of each ride and a total. The total simply adds up the rides: transfer
  discounts and day passes are not applied.
${FARES.planned.filter((x) => x.status === "planned").map((x) => `- Planned: ${x.summary}`).join("\n")}
- Never quote a fare that is not on these pages or in fares.json.

## Coverage and limits
${net.feeds.map((f) => `- ${f.en}: timetable ${f.version}, valid ${ymdStr(f.start)} to ${ymdStr(f.end)}${f.stale ? " (EXPIRED: times are approximate, matched by weekday)" : ""}`).join("\n")}
- Not included: JR, Keihan, Hankyu, Randen (Keifuku), Eizan, Kintetsu train timetables. Pages mention these stations when they are nearby.
- Walking times are estimates (straight line x 1.3 at 4.5 km/h, plus ~3 min between street and subway platform).
- Buses in Kyoto often run late in traffic. Timetables can change; the board at each pole is authoritative.
`;
writeFileSync(join(SITE, "llms.txt"), llms);

// ---------------------------------------------------------------- sitemap + sw version
const files = [];
(function walk(dir) {
  for (const f of readdirSync(dir).sort()) { // sorted: readdir order differs between macOS and Linux (CI)
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p); else if (f.endsWith(".html")) files.push(p.slice(SITE.length + 1));
  }
})(SITE);
writeFileSync(join(SITE, "sitemap.txt"), files.map((f) => BASE_URL + f).join("\n") + "\n");
writeFileSync(join(SITE, "robots.txt"), `User-agent: *\nAllow: /\nSitemap: ${BASE_URL}sitemap.txt\n`);

// every file the service worker pre-caches: a change to any of them must bump its version
const SW_FILES = [...readFileSync(join(SITE, "sw.js"), "utf8").match(/const FILES = \[([\s\S]*?)\];/)[1].matchAll(/"([^"]+)"/g)]
  .map((m) => m[1]).filter((f) => f !== "./");
const h = createHash("sha1");
for (const f of SW_FILES) h.update(readFileSync(join(SITE, f)));
const ver = T.built + "-" + h.digest("hex").slice(0, 8);
const swPath = join(SITE, "sw.js");
writeFileSync(swPath, readFileSync(swPath, "utf8").replace(/const VERSION = "[^"]*";/, `const VERSION = "${ver}";`));

console.log(`guide: ${net.stations.length} stations, ${net.groups.length} stops, ${patsByRoute.size} routes, ${placeFiles.length} places; ${files.length} html files; sw ${ver}`);
