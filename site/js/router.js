// openo routo — timetable router (RAPTOR) that runs entirely in the browser.
// No LLM, no server: every answer comes from the published timetables.
//
// Works in browsers and in Node (used by scripts/test_router.mjs).

export const WALK_M_PER_MIN = 75;      // 4.5 km/h, a relaxed tourist pace
export const DETOUR = 1.3;             // straight line -> real street distance
export const SUBWAY_PENALTY = 3;       // minutes from street to platform (stairs, gates)
export const SAME_STATION_MIN = 2;     // switch platform within a station
export const INTERCHANGE_MIN = 5;      // Karasuma Oike Karasuma <-> Tozai line
const MAX_TRANSFER_M = 450;            // longest walk between two stops in a transfer
const INF = 0x3fffffff;

// ------------------------------------------------------------------ geometry
export function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371000, toR = Math.PI / 180;
  const dLat = (lat2 - lat1) * toR, dLon = (lon2 - lon1) * toR;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
export const walkMeters = (m) => Math.round(m * DETOUR);
export const walkMin = (m) => Math.max(1, Math.round((m * DETOUR) / WALK_M_PER_MIN));

export function bearing(lat1, lon1, lat2, lon2) {
  const toR = Math.PI / 180;
  const y = Math.sin((lon2 - lon1) * toR) * Math.cos(lat2 * toR);
  const x = Math.cos(lat1 * toR) * Math.sin(lat2 * toR) - Math.sin(lat1 * toR) * Math.cos(lat2 * toR) * Math.cos((lon2 - lon1) * toR);
  return (Math.atan2(y, x) / toR + 360) % 360;
}
export function compass(deg) {
  return ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"][Math.round(deg / 45) % 8];
}

// --------------------------------------------------------------------- dates
// Dates are integers YYYYMMDD; times are minutes after midnight (may be > 1440).
export function kyotoNow(d = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(d).map((p) => [p.type, p.value]));
  return { ymd: +(parts.year + parts.month + parts.day), time: +parts.hour * 60 + +parts.minute };
}
export function ymdToUTC(ymd) {
  return Date.UTC(Math.floor(ymd / 10000), Math.floor(ymd / 100) % 100 - 1, ymd % 100);
}
export function addDays(ymd, n) {
  const d = new Date(ymdToUTC(ymd) + n * 86400000);
  return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
}
export const weekdayMon0 = (ymd) => (new Date(ymdToUTC(ymd)).getUTCDay() + 6) % 7;
export function fmtTime(min) {
  const m = ((min % 1440) + 1440) % 1440;
  return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
}

// ------------------------------------------------------------------ network
export function createNetwork(T) {
  const feeds = T.feeds;
  const stops = T.stops.map((s, i) => ({
    i, feed: s[0], ja: s[1], en: s[2], lat: s[3], lon: s[4], code: s[5], station: s[6], group: s[7],
  }));
  const routes = T.routes.map((r) => ({
    feed: r[0], mode: r[1], short: r[2], ja: r[3], en: r[4], color: "#" + r[5], text: "#" + r[6], id: r[7],
  }));
  const services = T.services.map((s) => ({
    feed: s[0], mask: s[1], start: s[2], end: s[3], add: new Set(s[4]), rem: new Set(s[5]),
  }));
  const stations = T.stations.map((s, i) => ({
    ...s, i, exits: s.exits.map((e) => ({ no: e[0], ja: e[1], en: e[2], lat: e[3], lon: e[4] })),
  }));
  const groups = T.groups;

  const patterns = T.patterns.map((p, pi) => {
    const st = Int32Array.from(p[3]);
    const n = st.length, trips = p[6];
    const svc = new Int32Array(trips.length);
    const times = new Int32Array(trips.length * n);
    trips.forEach((row, ti) => {
      svc[ti] = row[0];
      let t = row[1];
      times[ti * n] = t;
      for (let k = 1; k < n; k++) { t += row[k + 1]; times[ti * n + k] = t; }
    });
    return {
      i: pi, route: p[0], head: p[1], headEn: p[2], stops: st, n,
      noPu: new Set(p[4]), noDo: new Set(p[5]), svc, times, nTrips: trips.length,
    };
  });

  const stopPatterns = stops.map(() => []);
  patterns.forEach((p) => p.stops.forEach((s, pos) => stopPatterns[s].push([p.i, pos])));

  // Access points: a subway platform is reached through its station's exits.
  const accessPts = stops.map((s) => {
    if (s.station >= 0 && stations[s.station].exits.length) return stations[s.station].exits;
    return [{ lat: s.lat, lon: s.lon, no: null }];
  });

  // Spatial grid for nearby-stop lookups.
  const CELL = 0.006;
  const grid = new Map();
  const cellKey = (la, lo) => Math.floor(la / CELL) + ":" + Math.floor(lo / CELL);
  stops.forEach((s) => {
    for (const a of accessPts[s.i]) {
      const k = cellKey(a.lat, a.lon);
      if (!grid.has(k)) grid.set(k, new Set());
      grid.get(k).add(s.i);
    }
  });
  function stopsNear(lat, lon, radiusM) {
    const r = Math.ceil(radiusM / 111000 / CELL) + 1;
    const ci = Math.floor(lat / CELL), cj = Math.floor(lon / CELL);
    const out = new Set();
    for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) {
      const g = grid.get((ci + a) + ":" + (cj + b));
      if (g) for (const s of g) out.add(s);
    }
    return out;
  }

  // Best (shortest) access distance from a point to a stop, and via which exit.
  function accessTo(stopIdx, lat, lon) {
    let best = Infinity, exit = null;
    for (const a of accessPts[stopIdx]) {
      const d = haversine(lat, lon, a.lat, a.lon);
      if (d < best) { best = d; exit = a.no == null ? null : a; }
    }
    return { m: best, exit };
  }

  const interchange = new Set(T.transfers.map(([a, b]) => a + ":" + b));

  // Transfers between stops (one walking hop).
  const foot = stops.map(() => []);
  stops.forEach((s) => {
    const cands = stopsNear(s.lat, s.lon, MAX_TRANSFER_M + 400);
    for (const j of cands) {
      if (j === s.i) continue;
      const t = stops[j];
      let min;
      if (s.station >= 0 && t.station >= 0) {
        if (s.station === t.station) min = SAME_STATION_MIN;
        else if (interchange.has(s.station + ":" + t.station)) min = INTERCHANGE_MIN;
        else continue; // different subway stations: leave via street (not modelled)
      } else {
        let d = Infinity;
        for (const a of accessPts[s.i]) for (const b of accessPts[j]) d = Math.min(d, haversine(a.lat, a.lon, b.lat, b.lon));
        if (d > MAX_TRANSFER_M) continue;
        min = walkMin(d) + (s.station >= 0 ? SUBWAY_PENALTY : 0) + (t.station >= 0 ? SUBWAY_PENALTY : 0);
      }
      foot[s.i].push([j, min]);
    }
  });

  return {
    feeds, stops, routes, services, stations, groups, patterns, stopPatterns, foot,
    accessPts, stopsNear, accessTo, built: T.built,
  };
}

// ---------------------------------------------------------- service calendar
function effectiveDate(net, feedIdx, ymd) {
  const f = net.feeds[feedIdx];
  if (ymd >= f.start && ymd <= f.end) return { ymd, approx: false };
  const ref = f.ref[String(weekdayMon0(ymd))];
  return ref ? { ymd: ref, approx: true } : null;
}
export function serviceActive(net, si, ymd) {
  const s = net.services[si];
  const eff = effectiveDate(net, s.feed, ymd);
  if (!eff) return false;
  const d = eff.ymd;
  if (s.rem.has(d)) return false;
  if (s.add.has(d)) return true;
  if (d < s.start || d > s.end) return false;
  return s.mask[weekdayMon0(d)] === "1";
}
export function feedApprox(net, feedIdx, ymd) {
  const e = effectiveDate(net, feedIdx, ymd);
  return !e || e.approx;
}

// Per-query view of which trips run, in time order, around `time` on `ymd`.
function makeDay(net, ymd, time, windowMin = 6 * 60) {
  const nS = net.services.length;
  const offs = [];
  for (let i = 0; i < nS; i++) {
    const o = [];
    if (serviceActive(net, i, addDays(ymd, -1))) o.push(-1440);
    if (serviceActive(net, i, ymd)) o.push(0);
    if (time + windowMin > 1440 && serviceActive(net, i, addDays(ymd, 1))) o.push(1440);
    offs.push(o);
  }
  const cache = new Map();
  function active(pi) {
    let a = cache.get(pi);
    if (a) return a;
    const p = net.patterns[pi], n = p.n;
    const list = [];
    for (let t = 0; t < p.nTrips; t++) {
      for (const off of offs[p.svc[t]]) {
        const start = p.times[t * n] + off, end = p.times[t * n + n - 1] + off;
        if (end < time || start > time + windowMin) continue;
        list.push([t, off, start]);
      }
    }
    list.sort((x, y) => x[2] - y[2]);
    a = { trip: Int32Array.from(list, (x) => x[0]), off: Int32Array.from(list, (x) => x[1]) };
    cache.set(pi, a);
    return a;
  }
  return { ymd, time, active };
}

function depAt(p, act, idx, pos) { return p.times[act.trip[idx] * p.n + pos] + act.off[idx]; }

function earliestTrip(p, act, pos, need) {
  let lo = 0, hi = act.trip.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (depAt(p, act, mid, pos) < need) lo = mid + 1; else hi = mid;
  }
  // FIFO is guaranteed per pattern at build time, but be defensive across day offsets.
  for (let i = lo; i < act.trip.length && i < lo + 4; i++) if (depAt(p, act, i, pos) >= need) return i;
  return -1;
}

// ------------------------------------------------------------ access / egress
export function accessFromPoint(net, lat, lon, maxM = 1000) {
  let out = [];
  for (const radius of [maxM, maxM * 2]) {
    out = [];
    for (const s of net.stopsNear(lat, lon, radius)) {
      const a = net.accessTo(s, lat, lon);
      if (a.m > radius) continue;
      const isSub = net.stops[s].station >= 0;
      out.push({ stop: s, m: a.m, min: walkMin(a.m) + (isSub ? SUBWAY_PENALTY : 0), exit: a.exit });
    }
    if (out.length >= 3) break;
  }
  return out;
}

// ------------------------------------------------------------------- RAPTOR
export function plan(net, opts) {
  const { from, to, ymd, time } = opts;
  const maxRounds = opts.maxRounds ?? 5;
  const buffer = opts.transferBuffer ?? 1;
  const nS = net.stops.length;
  const origins = opts.origins || accessFromPoint(net, from.lat, from.lon);
  const egress = opts.egress || accessFromPoint(net, to.lat, to.lon);
  const day = makeDay(net, ymd, time);

  const egressBy = new Map();
  for (const e of egress) {
    const cur = egressBy.get(e.stop);
    if (!cur || e.min < cur.min) egressBy.set(e.stop, e);
  }

  const tau = [new Int32Array(nS).fill(INF)];
  const par = [new Array(nS).fill(null)];
  const best = new Int32Array(nS).fill(INF);
  let marked = new Set();
  for (const o of origins) {
    const v = time + o.min;
    if (v < tau[0][o.stop]) {
      tau[0][o.stop] = v; best[o.stop] = v;
      par[0][o.stop] = { t: "acc", k: 0, min: o.min, m: o.m, exit: o.exit, dep: time };
      marked.add(o.stop);
    }
  }

  let bestTarget = INF;
  const found = [];

  for (let k = 1; k <= maxRounds && marked.size; k++) {
    tau[k] = tau[k - 1].slice();
    par[k] = par[k - 1].slice();
    const Q = new Map();
    for (const s of marked) for (const [pi, pos] of net.stopPatterns[s]) {
      const cur = Q.get(pi);
      if (cur === undefined || pos < cur) Q.set(pi, pos);
    }
    const rideMarked = new Set();
    for (const [pi, start] of Q) {
      const p = net.patterns[pi];
      const act = day.active(pi);
      if (!act.trip.length) continue;
      let ti = -1, boardPos = -1;
      for (let pos = start; pos < p.n; pos++) {
        const s = p.stops[pos];
        if (ti >= 0 && !p.noDo.has(pos)) {
          const arr = depAt(p, act, ti, pos);
          if (arr < best[s] && arr < bestTarget) {
            tau[k][s] = arr; best[s] = arr;
            par[k][s] = { t: "ride", k, p: pi, trip: act.trip[ti], off: act.off[ti], from: boardPos, to: pos };
            rideMarked.add(s);
          }
        }
        const prev = tau[k - 1][s];
        if (prev < INF && pos < p.n - 1 && !p.noPu.has(pos)) {
          const need = prev + (k > 1 && par[k - 1][s] && par[k - 1][s].t !== "acc" ? buffer : 0);
          if (ti < 0 || need <= depAt(p, act, ti, pos)) {
            const c = earliestTrip(p, act, pos, need);
            if (c >= 0 && (ti < 0 || depAt(p, act, c, pos) < depAt(p, act, ti, pos))) { ti = c; boardPos = pos; }
          }
        }
      }
    }
    const walkMarked = new Set();
    for (const s of rideMarked) {
      for (const [s2, w] of net.foot[s]) {
        if (rideMarked.has(s2)) continue;
        const v = tau[k][s] + w;
        if (v < best[s2] && v < bestTarget) {
          tau[k][s2] = v; best[s2] = v;
          par[k][s2] = { t: "walk", k, from: s, min: w, dep: tau[k][s] };
          walkMarked.add(s2);
        }
      }
    }
    marked = new Set([...rideMarked, ...walkMarked]);
    let roundBest = null;
    for (const s of rideMarked) {
      // finish only from a stop you actually rode to (no "walk, then walk again" endings)
      const e = egressBy.get(s);
      if (!e) continue;
      const v = tau[k][s] + e.min;
      if (v < bestTarget) { bestTarget = v; roundBest = { k, stop: s, egress: e, arr: v }; }
    }
    if (roundBest) found.push(roundBest);
  }

  const journeys = found.map((f) => buildJourney(net, par, f, opts, ymd));
  const direct = haversine(from.lat, from.lon, to.lat, to.lon);
  return { journeys, direct: { m: direct, min: walkMin(direct) }, origins, egress };
}

// Several departures: run again from just after the first departure.
export function planMany(net, opts, runs = 3) {
  const seen = new Map();
  let t = opts.time;
  let res;
  for (let r = 0; r < runs; r++) {
    res = plan(net, { ...opts, time: t, origins: res?.origins, egress: res?.egress });
    if (!res.journeys.length) break;
    for (const j of res.journeys) if (!seen.has(j.sig)) seen.set(j.sig, j);
    const firstDep = Math.min(...res.journeys.map((j) => j.firstDep));
    t = firstDep - (res.journeys.find((j) => j.firstDep === firstDep).accessMin) + 1;
  }
  let list = [...seen.values()];
  // drop options that are strictly worse (leave earlier or same, arrive later, not fewer rides)
  list = list.filter((a) => !list.some((b) => b !== a &&
    b.leave >= a.leave && b.arrive <= a.arrive && b.rides <= a.rides &&
    (b.leave > a.leave || b.arrive < a.arrive || b.rides < a.rides)));
  // Rank by "how a person would judge it": time, plus a penalty per change and for walking.
  const cost = (j) => (j.arrive - opts.time) + 5 * (j.rides - 1) + 0.3 * j.walkMin;
  list.sort((a, b) => cost(a) - cost(b) || a.arrive - b.arrive);
  if (list.length) {
    const fastest = Math.min(...list.map((j) => j.arrive - j.leave));
    const fewest = Math.min(...list.map((j) => j.rides));
    const leastWalk = Math.min(...list.map((j) => j.walkMin));
    for (const j of list) {
      j.tags = [];
      if (j.arrive - j.leave === fastest) j.tags.push("Fastest");
      if (j.rides === fewest && list.some((o) => o.rides > fewest)) j.tags.push("Fewest changes");
      if (j.walkMin === leastWalk && list.some((o) => o.walkMin > leastWalk)) j.tags.push("Least walking");
    }
  }
  return { journeys: list.slice(0, 6), direct: res?.direct };
}

function nearestExit(net, stationIdx, lat, lon) {
  let best = null, bd = Infinity;
  for (const e of net.stations[stationIdx].exits) {
    const d = haversine(lat, lon, e.lat, e.lon);
    if (d < bd) { bd = d; best = e; }
  }
  return best ? { exit: best, m: bd } : null;
}

function buildJourney(net, par, f, opts, ymd) {
  const legs = [];
  let s = f.stop, k = f.k;
  // egress
  legs.push({ type: "egress", stop: s, min: f.egress.min, m: f.egress.m, exit: f.egress.exit });
  for (let guard = 0; guard < 50; guard++) {
    const pr = par[k][s];
    if (!pr) break;
    if (pr.t === "acc") { legs.push({ type: "access", stop: s, min: pr.min, m: pr.m, exit: pr.exit }); break; }
    if (pr.t === "walk") { legs.push({ type: "transfer", fromStop: pr.from, toStop: s, min: pr.min }); s = pr.from; k = pr.k; continue; }
    const p = net.patterns[pr.p];
    const n = p.n;
    const dep = p.times[pr.trip * n + pr.from] + pr.off;
    const arr = p.times[pr.trip * n + pr.to] + pr.off;
    const via = [];
    for (let i = pr.from; i <= pr.to; i++) via.push({ stop: p.stops[i], t: p.times[pr.trip * n + i] + pr.off });
    legs.push({ type: "ride", pattern: pr.p, route: p.route, fromStop: p.stops[pr.from], toStop: p.stops[pr.to], dep, arr, via, head: p.head, headEn: p.headEn });
    s = p.stops[pr.from]; k = pr.k - 1;
  }
  legs.reverse();

  // Decorate walking legs that touch the subway with the best exit to use.
  const from = opts.from, to = opts.to;
  for (let i = 0; i < legs.length; i++) {
    const L = legs[i];
    if (L.type === "transfer") {
      const a = net.stops[L.fromStop], b = net.stops[L.toStop];
      if (a.station >= 0 && b.station < 0) L.exitOut = nearestExit(net, a.station, b.lat, b.lon)?.exit;
      if (b.station >= 0 && a.station < 0) L.exitIn = nearestExit(net, b.station, a.lat, a.lon)?.exit;
      L.m = haversine(a.lat, a.lon, b.lat, b.lon);
    }
  }
  const rides = legs.filter((l) => l.type === "ride");
  const access = legs.find((l) => l.type === "access");
  const egress = legs.find((l) => l.type === "egress");
  const firstDep = rides[0].dep;
  const leave = firstDep - access.min;
  const arrive = rides[rides.length - 1].arr + legs.slice(legs.indexOf(rides[rides.length - 1]) + 1).reduce((a, l) => a + l.min, 0);
  const walkTotal = legs.filter((l) => l.type !== "ride").reduce((a, l) => a + l.min, 0);
  const approx = rides.some((r) => feedApprox(net, net.routes[r.route].feed, ymd));
  return {
    legs, rides: rides.length, firstDep, leave, arrive, walkMin: walkTotal, accessMin: access.min,
    egressMin: egress.min, approx, ymd,
    sig: rides.map((r) => r.pattern + "@" + r.fromStop + ">" + r.toStop + "@" + r.dep).join("|"),
  };
}

// ---------------------------------------------------------------- departures
export function departures(net, stopIdx, ymd, time, horizon = 90) {
  const day = makeDay(net, ymd, time - 1, horizon + 1);
  const out = [];
  for (const [pi, pos] of net.stopPatterns[stopIdx]) {
    const p = net.patterns[pi];
    if (pos >= p.n - 1 || p.noPu.has(pos)) continue;
    const act = day.active(pi);
    for (let i = 0; i < act.trip.length; i++) {
      const d = depAt(p, act, i, pos);
      if (d >= time && d <= time + horizon) {
        out.push({ dep: d, pattern: pi, route: p.route, head: p.head, headEn: p.headEn, last: p.stops[p.n - 1],
          approx: feedApprox(net, net.routes[p.route].feed, ymd) });
      }
    }
  }
  out.sort((a, b) => a.dep - b.dep);
  return out;
}
