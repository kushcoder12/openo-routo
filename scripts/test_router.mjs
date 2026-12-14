// Smoke tests for the router, run with:  node scripts/test_router.mjs
import { readFileSync } from "node:fs";
import { createNetwork, planMany, departures, fmtTime, haversine } from "../site/js/router.js";

const T = JSON.parse(readFileSync(new URL("../site/data/transit.json", import.meta.url)));
const P = JSON.parse(readFileSync(new URL("../site/data/places.json", import.meta.url))).places;
let t0 = Date.now();
const net = createNetwork(T);
console.log("network ready in", Date.now() - t0, "ms;", net.stops.length, "stops,", net.patterns.length, "patterns");

const station = (en) => net.stations.find((s) => s.en.startsWith(en));
const exit = (st, no) => { const s = station(st); const e = s.exits.find((x) => x.no === String(no)); return { lat: e.lat, lon: e.lon, label: `${s.en} exit ${no}` }; };
const place = (ja) => { const p = P.find((x) => x[2] === ja); if (!p) throw new Error("no place " + ja); return { lat: p[3], lon: p[4], label: p[1] || p[2] }; };

const name = (i) => { const s = net.stops[i]; return (s.en || s.ja) + (s.code ? ` [${s.code}]` : ""); };
function show(from, to, ymd, time) {
  t0 = Date.now();
  const r = planMany(net, { from, to, ymd, time });
  console.log(`\n=== ${from.label} -> ${to.label}  (${ymd} ${fmtTime(time)})  ${Date.now() - t0} ms; direct walk ${r.direct.min} min`);
  for (const j of r.journeys) {
    console.log(`  leave ${fmtTime(j.leave)} arrive ${fmtTime(j.arrive)} (${j.arrive - j.leave} min, ${j.rides} ride(s), walk ${j.walkMin} min) ${j.tags.join(", ")}${j.approx ? " ~approx" : ""}`);
    for (const L of j.legs) {
      if (L.type === "ride") {
        const R = net.routes[L.route];
        console.log(`     ${R.mode === "subway" ? R.en : "Bus " + R.short} → ${L.headEn || L.head}: ${fmtTime(L.dep)} ${name(L.fromStop)} → ${fmtTime(L.arr)} ${name(L.toStop)} (${L.via.length - 1} stops)`);
      } else if (L.type === "transfer") {
        console.log(`     walk ${L.min} min ${name(L.fromStop)} → ${name(L.toStop)}${L.exitOut ? " via exit " + L.exitOut.no : ""}${L.exitIn ? " enter exit " + L.exitIn.no : ""}`);
      } else {
        console.log(`     ${L.type} ${L.min} min (${Math.round(L.m)} m) ${name(L.stop)}${L.exit ? " exit " + L.exit.no + " " + L.exit.en : ""}`);
      }
    }
  }
}

const MON = 20261214, TUE = 20261215;
show(exit("Shijo", 6), place("京都御苑"), MON, 18 * 60 + 30);
show(exit("Shijo", 6), place("京都府立植物園"), MON, 18 * 60 + 30);
show(place("京都|rail".split("|")[0]), place("金閣寺"), TUE, 9 * 60);
show(place("八坂神社"), place("銀閣寺"), TUE, 13 * 60);
show(place("京都"), place("伏見稲荷大社"), TUE, 8 * 60);
show(place("二条城"), place("嵐山竹林"), TUE, 10 * 60);
show(place("京都"), place("三千院"), TUE, 9 * 60);
show(place("京都"), place("清水寺"), TUE, 23 * 60 + 30);

const kawara = net.stops.findIndex((s) => s.ja === "河原町三条");
console.log("\nDepartures 河原町三条", net.stops[kawara].code, departures(net, kawara, MON, 18 * 60).slice(0, 5).map((d) => fmtTime(d.dep) + " " + net.routes[d.route].short + " " + (d.headEn || d.head)));
