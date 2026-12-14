// openo routo — fares. Pure ES module (browser + Node), shared like router.js.
// Every number comes from data/fares.json (built from the GTFS fare files + scripts/fares_manual.json).
// Nothing here guesses: if the data has no fare for a ride, the amount is null.

/**
 * Fare for a journey returned by router.plan / planMany.
 * opts.rider: "adult" (default) | "child"; opts.resident: boolean (only matters once a planned
 * resident/non-resident fare is in force).
 * Returns { parts: [{ legs: [legIdx…], operator, amount, child, note, distance, express }],
 *           total, complete, currency, asOf }
 * Consecutive subway rides joined by an in-station transfer are one subway fare (entry → exit).
 */
export function journeyFare(fares, net, j, opts = {}) {
  const rider = opts.rider === "child" ? "child" : "adult";
  const ymd = j.ymd || opts.ymd || 0;
  const parts = [];
  const legs = j.legs;
  for (let i = 0; i < legs.length; i++) {
    const L = legs[i];
    if (L.type !== "ride") continue;
    const R = net.routes[L.route];
    if (R.mode === "subway") {
      const prev = parts[parts.length - 1];
      const lastRide = prev && prev.operator === "subway" ? legs[prev.legs[prev.legs.length - 1]] : null;
      const between = lastRide ? legs.slice(legs.indexOf(lastRide) + 1, i) : null;
      const inStation = between && between.every((x) => x.type === "transfer" && net.stops[x.fromStop].station >= 0 && net.stops[x.toStop].station >= 0);
      if (lastRide && inStation) {
        prev.legs.push(i);
        Object.assign(prev, subwayFare(fares, net, legs[prev.legs[0]].fromStop, L.toStop, rider));
        continue;
      }
      parts.push({ legs: [i], operator: "subway", ...subwayFare(fares, net, L.fromStop, L.toStop, rider) });
    } else {
      const key = net.feeds[R.feed].key;
      parts.push({ legs: [i], operator: key, ...busFare(fares, key, L.route, L.fromStop, L.toStop, R, rider, ymd, opts.resident) });
    }
  }
  const complete = parts.every((p) => p.amount != null);
  const total = parts.reduce((s, p) => s + (p.amount || 0), 0);
  return { parts, total, complete, currency: fares.currency, asOf: fares.checked };
}

function subwayFare(fares, net, fromStop, toStop, rider) {
  const op = fares.operators.subway;
  const a = net.stops[fromStop].station, b = net.stops[toStop].station;
  const tier = op && a >= 0 && b >= 0 ? op.matrix[a]?.[b] : undefined;
  if (tier == null || tier === "-") return { amount: null, note: "Subway fare not in the data: check the fare chart at the ticket machine." };
  const t = +tier;
  const amount = rider === "child" ? (op.child ? op.child[t] : null) : op.adult[t];
  return { amount, zone: t + 1, note: "" };
}

function busFare(fares, key, routeIdx, fromStop, toStop, R, rider, ymd, resident) {
  const op = fares.operators[key];
  if (!op) return { amount: null, note: "Fare not in the data: check the display at the front of the bus." };
  const od = op.od[String(routeIdx)];
  let p = null, distance = false;
  if (od) {
    const row = od[String(fromStop)];
    if (row) for (let k = 0; k < row.length; k += 2) if (row[k] === toStop) { p = op.prices[row[k + 1]]; break; }
    distance = true;
  }
  if (p == null && op.flat[String(routeIdx)] != null) p = op.prices[op.flat[String(routeIdx)]];
  if (p == null) return { amount: null, distance, note: "Fare not in the data: check the display at the front of the bus." };
  const express = /EX\d/.test(R.short || "");
  // A planned uniform-zone fare applies only once it has an official start date that has passed.
  if (op.uniform && p === op.uniform.adult && rider === "adult") {
    for (const pl of fares.planned || []) {
      if (pl.operator === key && pl.effective_from && ymd >= +pl.effective_from.replace(/-/g, "") && pl.uniform_adult) {
        p = resident ? pl.uniform_adult.resident : pl.uniform_adult.non_resident;
      }
    }
  }
  if (rider === "child") {
    const c = op.child_by_adult?.[String(p)];
    if (c == null) return { amount: null, distance, express, note: "Child fare for this ride is not in the data: ask the driver." };
    return { amount: c, distance, express, note: "" };
  }
  return { amount: p, distance, express, note: op.stale ? "From an older fare table; may have changed." : "" };
}

/** Payment advice for a fare part: plain text from fares.json (hand-checked, with sources). */
export function paymentNote(fares, part) {
  const op = fares.operators[part.operator];
  if (!op) return "";
  if (part.operator === "subway") return (op.payment || [])[0] || "";
  if (part.express && op.payment.express) return op.payment.express;
  if (part.distance && op.payment.distance) return op.payment.distance;
  return op.payment.default || "";
}

export const yen = (n) => (n == null ? "?" : "¥" + n.toLocaleString("en-US"));
