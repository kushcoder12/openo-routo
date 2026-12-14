// Router, search and fare tests (asserting). Run:  node scripts/test_router.mjs [-v]
// Uses dates picked from the feeds' validity, so the tests keep working after a data refresh.
import { readFileSync } from "node:fs";
import { createNetwork, planMany, departures, fmtTime, kyotoNow, addDays, weekdayMon0 } from "../site/js/router.js";
import { buildIndex, search } from "../site/js/search.js";
import { journeyFare } from "../site/js/fares.js";

const VERBOSE = process.argv.includes("-v");
const load = (f) => JSON.parse(readFileSync(new URL("../site/data/" + f, import.meta.url)));
const T = load("transit.json"), P = load("places.json").places, F = load("fares.json");
let t0 = Date.now();
const net = createNetwork(T);
const index = buildIndex(net, P);
console.log(`network ready in ${Date.now() - t0} ms; ${net.stops.length} stops, ${net.patterns.length} patterns`);

let passed = 0;
const failures = [];
function check(name, ok, detail = "") {
  if (ok) passed++;
  else failures.push(`${name}${detail ? " — " + detail : ""}`);
}

// A date of the given weekday (0 = Mon) inside the validity of every non-expired feed, today or later.
const fresh = T.feeds.filter((f) => !f.stale);
const lo = Math.max(kyotoNow().ymd, ...fresh.map((f) => f.start)), hi = Math.min(...fresh.map((f) => f.end));
function day(wd) {
  for (let d = lo, i = 0; i < 14; i++, d = addDays(d, 1)) if (weekdayMon0(d) === wd && d <= hi) return d;
  for (let d = hi, i = 0; i < 14; i++, d = addDays(d, -1)) if (weekdayMon0(d) === wd) return d; // near the end of validity
  throw new Error("no test day");
}
const MON = day(0), TUE = day(1);

const station = (en) => net.stations.find((s) => s.en.startsWith(en));
const exitOf = (st, no) => { const s = station(st); const e = s.exits.find((x) => x.no === String(no)); return { lat: e.lat, lon: e.lon, label: `${s.en} exit ${no}` }; };
const place = (ja) => { const p = P.find((x) => x[2] === ja); if (!p) throw new Error("no place " + ja); return { lat: p[3], lon: p[4], label: p[1] || p[2] }; };
const rides = (j) => j.legs.filter((l) => l.type === "ride");
const routeOf = (L) => net.routes[L.route];

function plan(from, to, ymd, time) {
  t0 = Date.now();
  const r = planMany(net, { from, to, ymd, time });
  const ms = Date.now() - t0;
  if (VERBOSE) {
    console.log(`\n=== ${from.label} -> ${to.label} (${ymd} ${fmtTime(time)}) ${ms} ms`);
    for (const j of r.journeys) console.log(`  ${fmtTime(j.leave)}→${fmtTime(j.arrive)} ${rides(j).map((L) => routeOf(L).short).join(" > ")} fare ${journeyFare(F, net, j).total}`);
  }
  check(`${from.label} → ${to.label}: plans in < 1.5 s`, ms < 1500, `${ms} ms`);
  for (const j of r.journeys) invariants(j, time, `${from.label} → ${to.label}`);
  return r;
}

function invariants(j, time, name) {
  check(`${name}: leaves at or after the asked time`, j.leave >= time, `${fmtTime(j.leave)} < ${fmtTime(time)}`);
  check(`${name}: arrives after it leaves`, j.arrive >= j.leave);
  let t = -Infinity, okOrder = true, okVia = true;
  for (const L of rides(j)) {
    if (L.dep < t || L.arr < L.dep) okOrder = false;
    t = L.arr;
    for (let k = 1; k < L.via.length; k++) if (L.via[k].t < L.via[k - 1].t) okVia = false;
  }
  check(`${name}: rides in time order`, okOrder);
  check(`${name}: stop times never go backwards`, okVia);
  const f = journeyFare(F, net, j);
  check(`${name}: every ride has a fare`, f.complete, JSON.stringify(f.parts.map((p) => p.amount)));
}

// ---------------------------------------------------------------- journeys
{
  const r = plan(exitOf("Shijo", 6), place("京都御苑"), MON, 18 * 60 + 30);
  const j = r.journeys[0];
  check("Shijo exit 6 → Kyoto Gyoen: found", !!j);
  check("Shijo exit 6 → Kyoto Gyoen: uses the Karasuma Line", j && rides(j).some((L) => routeOf(L).id === "KAR"));
  check("Shijo exit 6 → Kyoto Gyoen: under 35 min", j && j.arrive - j.leave <= 35, j && `${j.arrive - j.leave} min`);
  const f = j && journeyFare(F, net, j);
  check("Shijo exit 6 → Kyoto Gyoen: subway-only trip costs ¥220", f && f.total === 220 && f.parts.length === 1, f && `got ${f.total}`);
}
{
  const r = plan(place("京都"), place("金閣寺"), TUE, 9 * 60);
  check("Kyoto Station → Kinkaku-ji: found", r.journeys.length > 0);
  const bus = r.journeys.find((j) => rides(j).length === 1 && routeOf(rides(j)[0]).mode === "bus");
  check("Kyoto Station → Kinkaku-ji: a direct bus option", !!bus);
  if (bus) {
    const L = rides(bus)[0];
    check("Kyoto Station → Kinkaku-ji: boarding pole letter given", !!net.stops[L.fromStop].code);
    check("Kyoto Station → Kinkaku-ji: City Bus uniform fare ¥230", journeyFare(F, net, bus).total === 230);
    check("Kyoto Station → Kinkaku-ji: child fare ¥120", journeyFare(F, net, bus, { rider: "child" }).total === 120);
  }
}
{
  const r = plan(place("京都"), place("伏見稲荷大社"), TUE, 8 * 60);
  check("Kyoto → Fushimi Inari: found, under 50 min", r.journeys.length && r.journeys[0].arrive - r.journeys[0].leave <= 50);
}
{
  const r = plan(place("八坂神社"), place("銀閣寺"), TUE, 13 * 60);
  check("Yasaka Shrine → Ginkaku-ji: found", r.journeys.length > 0);
}
{
  const r = plan(place("二条城"), place("嵐山竹林"), TUE, 10 * 60);
  check("Nijo Castle → Arashiyama bamboo: found", r.journeys.length > 0);
}
{
  const r = plan(place("京都"), place("清水寺"), TUE, 23 * 60 + 30);
  check("late night Kyoto → Kiyomizu: no journey leaves before 23:30", r.journeys.every((j) => j.leave >= 23 * 60 + 30));
}
{
  // Kokusaikaikan → Nijo (Tozai) needs a change at Karasuma Oike: one subway fare, not two.
  const r = plan(exitOf("Kokusaikaikan", 1), exitOf("Nijo", 1), TUE, 11 * 60);
  const j = r.journeys.find((x) => rides(x).length === 2 && rides(x).every((L) => routeOf(L).mode === "subway"));
  check("subway with a change of line: found", !!j);
  if (j) {
    const f = journeyFare(F, net, j);
    check("subway with a change of line: charged once", f.parts.length === 1, `${f.parts.length} parts`);
    const op = F.operators.subway, a = net.stops[rides(j)[0].fromStop].station, b = net.stops[rides(j)[1].toStop].station;
    check("subway with a change of line: fare = entry→exit chart", f.total === op.adult[+op.matrix[a][b]], `got ${f.total}`);
  }
}
{
  const kawara = net.stops.findIndex((s) => s.ja === "河原町三条");
  const deps = departures(net, kawara, MON, 18 * 60);
  check("departures at Kawaramachi Sanjo: some in the next hour", deps.length > 0);
  check("departures are in time order", deps.every((d, i) => i === 0 || d.dep >= deps[i - 1].dep));
}

// ---------------------------------------------------------------- fares data
{
  const sub = F.operators.subway;
  check("fares: subway tiers 220–360", JSON.stringify(sub.adult) === "[220,260,290,330,360]");
  check("fares: City Bus uniform ¥230 / child ¥120", F.operators.citybus.uniform.adult === 230 && F.operators.citybus.uniform.child === 120);
  const planned = F.planned.find((p) => p.id === "citybus-two-tier-fy2027");
  check("fares: FY2027 two-tier fare present as planned, no start date", planned && planned.status === "planned" && planned.effective_from === null);
}

// ---------------------------------------------------------------- search
const top = (q, n = 1) => search(index, q, n).map((x) => x.title);
check("search 'shoji exit 6' → Shijo Exit 6", /Shijo.*Exit 6/.test(top("shoji exit 6")[0] || ""), top("shoji exit 6")[0]);
check("search '四条 6番出口' → Shijo Exit 6", /Shijo.*Exit 6/.test(top("四条 6番出口")[0] || ""), top("四条 6番出口")[0]);
check("search 'kyoto garden' → Botanical Garden in top 5", top("kyoto garden", 5).some((t) => /Botanical/i.test(t)), top("kyoto garden", 5).join(" | "));
check("search 'golden pavilion' → Kinkaku-ji", /Kinkaku/i.test(top("golden pavilion")[0] || ""), top("golden pavilion")[0]);
check("search 'shijo' → Shijo Station first", /^Shijo/.test(top("shijo")[0] || ""), top("shijo")[0]);

// ---------------------------------------------------------------- result
console.log(`test days: Mon ${MON}, Tue ${TUE}`);
if (failures.length) {
  console.error(`\n${failures.length} FAILED, ${passed} passed:\n  ` + failures.join("\n  "));
  process.exit(1);
}
console.log(`router/search/fare tests: all ${passed} passed`);
