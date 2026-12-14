// openo routo — Kyoto. UI glue: search, GPS, map, route cards, nearby departures.
import {
  createNetwork, planMany, departures, kyotoNow, fmtTime, haversine, walkMin, walkMeters,
  bearing, compass, addDays,
} from "./router.js";
import { buildIndex, search, KIND, nearestPlaces } from "./search.js";

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const KYOTO = [135.7681, 35.0116];

const state = {
  net: null, index: null, from: null, to: null,
  when: { mode: "now" }, results: null, open: 0,
  map: null, mapReady: false, markers: [], routeGeo: null, pickMode: null, meMarker: null,
};

// ------------------------------------------------------------------ utilities
function toast(msg, ms = 2200) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), ms);
}
const fmtDur = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`);
const fmtDist = (m) => (m < 950 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);
function dayLabel(min, baseYmd) {
  const d = Math.floor(min / 1440);
  if (d === 0) return "";
  if (d === 1) return " (tomorrow)";
  if (d === -1) return " (yesterday)";
  return "";
}
function ymdLabel(ymd) {
  const d = new Date(Date.UTC(Math.floor(ymd / 10000), Math.floor(ymd / 100) % 100 - 1, ymd % 100));
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
const gmapsWalk = (a, b) => `https://www.google.com/maps/dir/?api=1&origin=${a.lat},${a.lon}&destination=${b.lat},${b.lon}&travelmode=walking`;
const amapsWalk = (a, b) => `https://maps.apple.com/?saddr=${a.lat},${a.lon}&daddr=${b.lat},${b.lon}&dirflg=w`;
const gmapsPin = (p) => `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lon}`;

const OPERATORS = {
  "西日本旅客鉄道": "JR West", "東海旅客鉄道": "JR Central (Shinkansen)", "京阪電気鉄道": "Keihan",
  "阪急電鉄": "Hankyu", "京福電気鉄道": "Randen (Keifuku)", "叡山電鉄": "Eizan", "近畿日本鉄道": "Kintetsu",
  "嵯峨野観光鉄道": "Sagano Scenic Railway", "京阪": "Keihan", "阪急": "Hankyu", "JR西日本": "JR West",
};
const opName = (x) => { for (const k in OPERATORS) if ((x || "").includes(k)) return OPERATORS[k]; return x || "other railway"; };

// ------------------------------------------------------------------- theme
function applyTheme() {
  const t = localStorage.getItem("theme") || "auto";
  const dark = t === "dark" || (t === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
  const prev = document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  $("#theme-btn").innerHTML = t === "auto" ? "◐<span class=lbl> Auto</span>" : t === "dark" ? "☾<span class=lbl> Dark</span>" : "☀︎<span class=lbl> Light</span>";
  $("#theme-btn").title = `Theme: ${t} (tap to change)`;
  if (state.map && prev !== document.documentElement.dataset.theme) state.map.setStyle(mapStyle());
}
function initTheme() {
  $("#theme-btn").addEventListener("click", () => {
    const order = ["auto", "light", "dark"];
    const t = localStorage.getItem("theme") || "auto";
    localStorage.setItem("theme", order[(order.indexOf(t) + 1) % 3]);
    applyTheme();
  });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);
  applyTheme();
}

// --------------------------------------------------------------------- map
const mapStyle = () => document.documentElement.dataset.theme === "dark"
  ? "https://tiles.openfreemap.org/styles/dark"
  : "https://tiles.openfreemap.org/styles/positron";

function initMap() {
  $("#map-toggle").addEventListener("click", () => {
    $("#map-wrap").classList.toggle("tall");
    setTimeout(() => state.map && state.map.resize(), 220);
  });
  if (!window.maplibregl) { $("#map-fallback").hidden = false; return; }
  try {
    const map = new maplibregl.Map({
      container: "map", style: mapStyle(), center: KYOTO, zoom: 12, attributionControl: { compact: true },
      dragRotate: false, pitchWithRotate: false,
    });
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.on("style.load", () => { state.mapReady = true; $("#map-fallback").hidden = true; drawRouteLayers(); });
    map.on("error", () => { if (!state.mapReady) $("#map-fallback").hidden = false; });
    map.on("click", onMapClick);
    state.map = map;
  } catch (e) {
    console.warn(e);
    $("#map-fallback").hidden = false;
  }
}

function onMapClick(e) {
  const p = { lat: +e.lngLat.lat.toFixed(5), lon: +e.lngLat.lng.toFixed(5) };
  const desc = describePoint(p);
  const place = { kind: "map", title: desc.short ? `Near ${desc.short}` : "Point on map", sub: desc.long, lat: p.lat, lon: p.lon };
  if (state.pickMode) {
    setPlace(state.pickMode, place);
    state.pickMode = null;
    return;
  }
  const div = document.createElement("div");
  div.innerHTML = `<div style="font-weight:600">${esc(place.title)}</div><div style="font-size:12px;color:var(--muted)">${esc(desc.long || "")}</div>
    <div class="pop-actions"><button class="btn" data-a="from">Start here</button><button class="btn primary" data-a="to">Go here</button></div>`;
  const pop = new maplibregl.Popup({ closeButton: true, maxWidth: "260px" }).setLngLat(e.lngLat).setDOMContent(div).addTo(state.map);
  div.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { setPlace(b.dataset.a, place); pop.remove(); }));
}

function clearMarkers() { state.markers.forEach((m) => m.remove()); state.markers = []; }
function addMarker(lat, lon, cls, label) {
  if (!state.map || !window.maplibregl) return;
  const el = document.createElement("div");
  if (label) { el.className = "mk-label"; el.textContent = label; } else el.className = "mk " + cls;
  const m = new maplibregl.Marker({ element: el, anchor: label ? "bottom" : "center", offset: label ? [0, -6] : [0, 0] }).setLngLat([lon, lat]).addTo(state.map);
  state.markers.push(m);
}
function drawRouteLayers() {
  const map = state.map;
  if (!map || !state.mapReady) return;
  const data = state.routeGeo || { type: "FeatureCollection", features: [] };
  if (map.getSource("route")) { map.getSource("route").setData(data); return; }
  map.addSource("route", { type: "geojson", data });
  map.addLayer({ id: "route-casing", type: "line", source: "route", filter: ["==", ["get", "k"], "ride"],
    layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#ffffff", "line-width": 8, "line-opacity": 0.9 } });
  map.addLayer({ id: "route-ride", type: "line", source: "route", filter: ["==", ["get", "k"], "ride"],
    layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": ["get", "c"], "line-width": 5 } });
  map.addLayer({ id: "route-walk", type: "line", source: "route", filter: ["==", ["get", "k"], "walk"],
    layout: { "line-cap": "round" }, paint: { "line-color": "#6b7280", "line-width": 3.5, "line-dasharray": [0.1, 2] } });
  map.addLayer({ id: "route-stops", type: "circle", source: "route", filter: ["==", ["get", "k"], "stop"],
    paint: { "circle-radius": 3.5, "circle-color": "#ffffff", "circle-stroke-color": ["get", "c"], "circle-stroke-width": 2 } });
}
function fitTo(points) {
  if (!state.map || !points.length) return;
  const b = new maplibregl.LngLatBounds();
  points.forEach((p) => b.extend([p.lon, p.lat]));
  const mobile = innerWidth < 900;
  state.map.fitBounds(b, { padding: mobile ? 40 : 70, maxZoom: 16.5, duration: 600 });
}

// ------------------------------------------------------------ describe places
function describePoint(p) {
  const net = state.net;
  if (!net) return {};
  let bestExit = null, bd = Infinity;
  for (const st of net.stations) for (const e of st.exits) {
    const d = haversine(p.lat, p.lon, e.lat, e.lon);
    if (d < bd) { bd = d; bestExit = { st, e }; }
  }
  let bestStop = null, bs = Infinity;
  for (const s of net.stopsNear(p.lat, p.lon, 400)) {
    const st = net.stops[s];
    if (st.station >= 0) continue;
    const d = haversine(p.lat, p.lon, st.lat, st.lon);
    if (d < bs) { bs = d; bestStop = st; }
  }
  const parts = [];
  if (bestExit && bd < 400) parts.push(`${fmtDist(bd)} from ${bestExit.st.en} Exit ${bestExit.e.no}`);
  if (bestStop && bs < 400) parts.push(`${fmtDist(bs)} from bus stop ${bestStop.en || bestStop.ja}${bestStop.code ? " (pole " + bestStop.code + ")" : ""}`);
  const short = bestExit && bd < 120 ? `${bestExit.st.en} Exit ${bestExit.e.no}` : bestStop && bs < 150 ? `${bestStop.en || bestStop.ja}` : "";
  return { short, long: parts.join(" · ") };
}

// ---------------------------------------------------------------- the planner
function setPlace(which, place, run = true) {
  state[which] = place;
  $("#" + which).value = place ? place.title : "";
  hideSuggest();
  if (place) remember(place);
  if (place && state.map) {
    clearMarkers();
    if (state.from) addMarker(state.from.lat, state.from.lon, "from");
    if (state.to) addMarker(state.to.lat, state.to.lon, "to");
    if (!(state.from && state.to)) state.map.flyTo({ center: [place.lon, place.lat], zoom: 15 });
  }
  if (run) maybePlan();
}

function remember(place) {
  if (place.kind === "gps" || place.kind === "map") return;
  const r = JSON.parse(localStorage.getItem("recents") || "[]").filter((x) => x.title !== place.title);
  r.unshift({ kind: place.kind, title: place.title, sub: place.sub, lat: place.lat, lon: place.lon });
  localStorage.setItem("recents", JSON.stringify(r.slice(0, 8)));
}

let suggestFor = null, suggestItems = [], suggestActive = -1;
function showSuggest(which) {
  suggestFor = which;
  const input = $("#" + which);
  const q = input.value.trim();
  const box = $("#suggest");
  let html = "";
  suggestItems = [];
  if (!q) {
    suggestItems.push({ special: "gps", kind: "gps", title: "Use my current location", sub: "GPS — best above ground" });
    suggestItems.push({ special: "pick", kind: "map", title: "Pick a point on the map", sub: "Tap the map after choosing this" });
    const rec = JSON.parse(localStorage.getItem("recents") || "[]");
    rec.forEach((r) => suggestItems.push({ ...r, recent: true }));
  } else if (!state.index) {
    box.innerHTML = `<div class="loading"><div class="spinner"></div>Loading Kyoto data…</div>`;
    box.hidden = false;
    return;
  } else {
    suggestItems = search(state.index, q, 10);
  }
  let lastHead = null;
  suggestItems.forEach((it, i) => {
    const head = it.recent ? "Recent" : null;
    if (head && head !== lastHead) { html += `<div class="sug-head">${head}</div>`; lastHead = head; }
    const ic = (KIND[it.kind] || KIND.sight).icon;
    html += `<button class="sug${i === 0 && q ? " active" : ""}" role="option" data-i="${i}"><span class="ic">${ic}</span><span><div class="t">${esc(it.title)}</div><div class="s">${esc(it.sub || "")}</div></span></button>`;
  });
  if (q && !suggestItems.length) html = `<div class="empty" style="padding:14px">No match. Try the English or Japanese name, a station, or “<i>station</i> exit 3”.</div>`;
  suggestActive = q && suggestItems.length ? 0 : -1;
  box.innerHTML = html;
  const field = input.closest(".field");
  box.style.top = field.offsetTop + field.offsetHeight + "px";
  box.hidden = false;
  box.querySelectorAll(".sug").forEach((b) => b.addEventListener("mousedown", (e) => { e.preventDefault(); pickSuggestion(+b.dataset.i); }));
}
function hideSuggest() { $("#suggest").hidden = true; suggestFor = null; }
function pickSuggestion(i) {
  const it = suggestItems[i];
  const which = suggestFor;
  if (!it || !which) return;
  if (it.special === "gps") { hideSuggest(); useGPS(which); return; }
  if (it.special === "pick") {
    hideSuggest();
    state.pickMode = which;
    $("#map-wrap").classList.add("tall");
    setTimeout(() => state.map && state.map.resize(), 220);
    toast(`Tap the map to set ${which === "from" ? "your start" : "the destination"}`);
    return;
  }
  setPlace(which, { kind: it.kind, title: it.title, sub: it.sub, lat: it.lat, lon: it.lon });
  $("#" + which).blur();
  if (which === "from" && !state.to) $("#to").focus();
}

function useGPS(which = "from") {
  if (!navigator.geolocation) { toast("GPS not available in this browser"); return; }
  toast("Finding your location…", 6000);
  navigator.geolocation.getCurrentPosition((pos) => {
    const p = { lat: +pos.coords.latitude.toFixed(5), lon: +pos.coords.longitude.toFixed(5) };
    const acc = Math.round(pos.coords.accuracy);
    const d = describePoint(p);
    const place = { kind: "gps", title: d.short ? `My location (near ${d.short})` : "My location", sub: `±${acc} m · ${d.long || ""}`, lat: p.lat, lon: p.lon, acc };
    showMe(p, acc);
    if (which === "nearby") { renderNearby(p, place.title); return; }
    setPlace(which, place);
    toast(acc > 80 ? `GPS is rough here (±${acc} m). If you know the exit or stop you are at, type it instead.` : "Location set", acc > 80 ? 5000 : 1800);
  }, (err) => {
    toast(err.code === 1 ? "Location permission denied — type where you are instead (e.g. “Shijo exit 6”)." : "Couldn't get a GPS fix. Type the station exit or stop you're at.", 5000);
  }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 20000 });
}
function showMe(p, acc) {
  if (!state.map || !window.maplibregl) return;
  if (state.meMarker) state.meMarker.remove();
  const el = document.createElement("div");
  el.className = "mk me";
  el.title = `You (±${acc} m)`;
  state.meMarker = new maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(state.map);
}

function getWhen() {
  if (state.when.mode === "now") return kyotoNow();
  const v = $("#when-input").value; // "2026-12-14T18:30"
  if (!v) return kyotoNow();
  const [d, t] = v.split("T");
  return { ymd: +d.replace(/-/g, ""), time: +t.slice(0, 2) * 60 + +t.slice(3, 5) };
}

function maybePlan() {
  if (!state.from || !state.to) { if (!state.from && !state.to) renderIntro(); return; }
  if (!state.net) { $("#results").innerHTML = `<div class="loading"><div class="spinner"></div>Loading timetables…</div>`; return; }
  const w = getWhen();
  const t0 = performance.now();
  const res = planMany(state.net, { from: state.from, to: state.to, ymd: w.ymd, time: w.time }, 3);
  res.ms = Math.round(performance.now() - t0);
  res.when = w;
  state.results = res;
  state.open = 0;
  updateHash();
  renderResults();
}

// --------------------------------------------------------------- route steps
function stopLabel(s) {
  return s.en ? `${s.en}` : s.ja;
}
function journeySteps(j) {
  const net = state.net, from = state.from, to = state.to;
  const steps = [];
  let busTip = false;
  const legs = j.legs;
  for (let i = 0; i < legs.length; i++) {
    const L = legs[i];
    if (L.type === "access") {
      const s = net.stops[L.stop];
      if (s.station >= 0) {
        const st = net.stations[s.station], ex = L.exit;
        const near = L.m < 40;
        steps.push({ k: "walk", t: j.leave, h: near ? `Go down into ${st.en} Station` : `Walk to ${st.en} Station (${st.ja}駅)`,
          d: [ex ? `Enter at <b>Exit ${esc(ex.no)}</b> — ${esc(ex.en || ex.ja)}` : "", near ? `about 3 min to the platform` : `${fmtDist(walkMeters(L.m))} · ${L.min} min incl. ~3 min to the platform${headTo(from, ex || s)}`],
          links: near ? [] : walkLinks(from, ex || s), to: ex || s });
      } else {
        steps.push({ k: "walk", t: j.leave, h: `Walk to bus stop ${esc(stopLabel(s))}`,
          d: [`<span class="ja">${esc(s.ja)}</span>${s.code ? ` · wait at <span class="pole">${esc(s.code)}</span> pole` : ""}`, `${fmtDist(walkMeters(L.m))} · ${L.min} min${headTo(from, s)}`],
          links: walkLinks(from, s), to: s });
      }
    } else if (L.type === "ride") {
      const R = net.routes[L.route];
      const a = net.stops[L.fromStop], b = net.stops[L.toStop];
      const nStops = L.via.length - 1;
      let head = L.headEn || L.head;
      if (R.mode === "subway") {
        head = head.replace(/\s*\(.*?\)\s*/g, " ").trim();
        const sa = net.stations[a.station], sb = net.stations[b.station];
        steps.push({ k: "ride", t: L.dep, color: R.color, h: `${R.en} toward ${esc(head)}`, badge: R,
          d: [`<b>${esc(sa.en)}</b> platform ${esc(a.code)} → <b>${esc(sb.en)}</b> (${sb.code})`, `${nStops} stop${nStops > 1 ? "s" : ""} · ${L.arr - L.dep} min · arrives ${fmtTime(L.arr)}`],
          via: L.via, to: b });
      } else {
        const feed = net.feeds[R.feed];
        const tip = !busTip ? `Board through the middle/rear door, pay when you get off (IC card or cash). Most central City Bus rides cost a flat ¥230.` : "";
        busTip = true;
        steps.push({ k: "ride", t: L.dep, color: R.color, h: `${R.feed === 1 ? "City Bus" : feed.en} ${esc(R.short || "")} toward ${esc(head)}`, badge: R,
          d: [`Board at <b>${esc(stopLabel(a))}</b>${a.code ? ` <span class="pole">${esc(a.code)}</span>` : ""} <span class="ja">(${esc(a.ja)})</span>`,
            `Get off at <b>${esc(stopLabel(b))}</b>${b.code ? ` (pole ${esc(b.code)})` : ""} <span class="ja">(${esc(b.ja)})</span>`,
            `${nStops} stop${nStops > 1 ? "s" : ""} · ~${L.arr - L.dep} min · arrives ${fmtTime(L.arr)}`, tip].filter(Boolean),
          via: L.via, to: b, approx: j.approx && R.feed === 2 });
      }
    } else if (L.type === "transfer") {
      const a = net.stops[L.fromStop], b = net.stops[L.toStop];
      const prevArr = legs[i - 1].arr;
      if (a.station >= 0 && b.station >= 0) {
        const sameSt = a.station === b.station;
        steps.push({ k: "walk", t: prevArr, h: sameSt ? `Change to platform ${esc(b.code)}` : `Change to the ${esc(net.stations[b.station].lines.includes("TOZ") ? "Tozai" : "Karasuma")} Line`,
          d: [sameSt ? `Same station · ~${L.min} min` : `Follow the signs inside ${esc(net.stations[a.station].en)} · ~${L.min} min`], to: b });
      } else if (a.station >= 0) {
        const ex = L.exitOut;
        steps.push({ k: "walk", t: prevArr, h: `Leave ${esc(net.stations[a.station].en)} by Exit ${esc(ex?.no || "")}`,
          d: [ex ? esc(ex.en || ex.ja) : "", `Walk to bus stop <b>${esc(stopLabel(b))}</b>${b.code ? ` <span class="pole">${esc(b.code)}</span>` : ""} · ${L.min} min`],
          links: ex ? walkLinks(ex, b) : [], to: b });
      } else if (b.station >= 0) {
        const ex = L.exitIn;
        steps.push({ k: "walk", t: prevArr, h: `Walk to ${esc(net.stations[b.station].en)} Station`,
          d: [ex ? `Enter at <b>Exit ${esc(ex.no)}</b> — ${esc(ex.en || ex.ja)}` : "", `${L.min} min incl. ~3 min to the platform`],
          links: walkLinks(a, ex || b), to: ex || b });
      } else {
        const same = a.ja === b.ja;
        steps.push({ k: "walk", t: prevArr, h: same ? `Walk to pole ${esc(b.code || "")} of the same stop` : `Walk to bus stop ${esc(stopLabel(b))}`,
          d: [`${same ? "" : `<span class="ja">${esc(b.ja)}</span>${b.code ? ` · pole <span class="pole">${esc(b.code)}</span>` : ""} · `}${L.min} min`],
          links: walkLinks(a, b), to: b });
      }
    } else if (L.type === "egress") {
      const s = net.stops[L.stop];
      const prevArr = legs[i - 1].arr;
      const ex = L.exit;
      if (s.station >= 0 && ex) {
        steps.push({ k: "walk", t: prevArr, h: `Leave ${esc(net.stations[s.station].en)} by Exit ${esc(ex.no)}`,
          d: [esc(ex.en || ex.ja), `Then walk ${fmtDist(walkMeters(haversine(ex.lat, ex.lon, to.lat, to.lon)))} to ${esc(to.title)}${headTo(ex, to)} · ${L.min} min incl. ~3 min from the platform`],
          links: walkLinks(ex, to), to });
      } else {
        steps.push({ k: "walk", t: prevArr, h: `Walk to ${esc(to.title)}`,
          d: [`${fmtDist(walkMeters(L.m))} · ${L.min} min${headTo(s, to)}`], links: walkLinks(s, to), to });
      }
    }
  }
  steps.push({ k: "end", t: j.arrive, h: `Arrive · ${esc(to.title)}`, d: [] });
  return steps;
}
function headTo(a, b) {
  if (!a || !b) return "";
  const d = haversine(a.lat, a.lon, b.lat, b.lon);
  if (d < 60) return "";
  return ` · head ${compass(bearing(a.lat, a.lon, b.lat, b.lon))}`;
}
function walkLinks(a, b) {
  if (!a || !b || haversine(a.lat, a.lon, b.lat, b.lon) < 40) return [];
  return [{ href: gmapsWalk(a, b), label: "Walk in Google Maps ↗" }, { href: amapsWalk(a, b), label: "Apple Maps ↗" }];
}

function badgeHTML(R) {
  if (!R) return "";
  const label = R.mode === "subway" ? (R.id === "KAR" ? "Karasuma" : "Tozai") : (R.short || "Bus");
  return `<span class="badge" style="background:${R.color};color:${R.text}">${R.mode === "subway" ? "🚇" : "🚌"} ${esc(label)}</span>`;
}

// --------------------------------------------------------------- rendering
function renderIntro() {
  $("#results").innerHTML = `
    <div class="card note">
      <h4>Where are you, and where to?</h4>
      <p>Type a <b>subway exit</b> (“Shijo exit 6”), a <b>bus stop</b> (“Kawaramachi Sanjo”), a <b>sight</b> (“Kinkakuji”, “bamboo grove”) or a <b>hotel</b>. Japanese works too (四条 6番出口).</p>
      <p>Routes come from the official timetables and are computed on your phone. Each step tells you <b>which exit</b> to use and <b>which bus pole</b> (A, B, C…) to wait at.</p>
    </div>`;
}

function railHints() {
  const out = [];
  if (!state.index) return out;
  for (const [which, p] of [["start", state.from], ["destination", state.to]]) {
    if (!p) continue;
    const near = nearestPlaces(state.index, p.lat, p.lon, ["rail"], 750, haversine, 3);
    for (const { it, m } of near) out.push({ which, name: it.title, ja: it.sub.split(" · ")[0], op: opName(it.extra), min: walkMin(m), m });
  }
  return out;
}

function renderResults() {
  const res = state.results;
  const el = $("#results");
  const net = state.net;
  const w = res.when;
  let html = `<div class="section-title"><span>${esc(state.from.title)} → ${esc(state.to.title)}</span><span>${ymdLabel(w.ymd)} · ${fmtTime(w.time)}</span></div>`;
  const direct = res.direct;
  const walkCard = direct && direct.min <= 35 ? `
    <div class="card note"><h4>🚶 Walk the whole way: ${fmtDur(direct.min)}</h4>
    <p>About ${fmtDist(walkMeters(direct.m))}. ${direct.min <= 15 ? "Probably quicker than any bus." : ""}</p>
    <div class="links">${walkLinks(state.from, state.to).map((l) => `<a class="lnk" target="_blank" rel="noopener" href="${l.href}">${l.label}</a>`).join("")}</div></div>` : "";
  if (direct && direct.min <= 12) html += walkCard;

  if (!res.journeys.length) {
    html += `<div class="card empty"><div class="big">🌙</div><p><b>No subway or bus connection found</b> in the next few hours.</p><p>Late at night Kyoto buses and subway stop around 23:00–23:30. A taxi may be the only option.</p></div>`;
  }
  res.journeys.forEach((j, idx) => {
    const open = idx === state.open;
    const strip = j.legs.map((L) => {
      if (L.type === "ride") return badgeHTML(net.routes[L.route]);
      if (L.min >= 1) return `<span class="badge walk">🚶 ${L.min}</span>`;
      return "";
    }).filter(Boolean).join(`<span class="sep">›</span>`);
    const first = j.legs.find((l) => l.type === "ride");
    const fs = net.stops[first.fromStop];
    const startHint = fs.station >= 0
      ? `${net.stations[fs.station].en}${j.legs[0].exit ? " · Exit " + j.legs[0].exit.no : ""}`
      : `${fs.en || fs.ja}${fs.code ? " · pole " + fs.code : ""}`;
    const tags = (j.tags || []).map((t) => `<span class="tag">${t}</span>`).join("") + (j.approx ? `<span class="tag warn">older timetable</span>` : "");
    html += `<div class="result${open ? " open" : ""}" data-i="${idx}" role="button" tabindex="0" aria-expanded="${open}">
      <div class="r-top"><span class="r-time">${fmtTime(j.leave)} → ${fmtTime(j.arrive)}</span><span class="r-dur">${fmtDur(j.arrive - j.leave)}</span><span class="tags">${tags}</span></div>
      <div class="strip">${strip}</div>
      <div class="r-sub">Leave ${fmtTime(j.leave)}${dayLabel(j.leave)} · ${j.rides === 1 ? "no changes" : j.rides - 1 + " change" + (j.rides > 2 ? "s" : "")} · ${j.walkMin} min walking · first boarding at ${esc(startHint)} ${fmtTime(j.firstDep)}</div>
      ${open ? renderDetail(j) : ""}
    </div>`;
  });
  if (direct && direct.min > 12) html += walkCard;

  const hints = railHints();
  if (hints.length) {
    const byWhich = { start: hints.filter((h) => h.which === "start"), destination: hints.filter((h) => h.which === "destination") };
    html += `<div class="card note"><h4>🚆 Trains this app doesn't have timetables for (yet)</h4>`;
    for (const k of ["start", "destination"]) {
      if (!byWhich[k].length) continue;
      html += `<p>Near your ${k}: ${byWhich[k].map((h) => `<b>${esc(h.name)}</b> (${esc(h.op)}) ${h.min} min walk`).join(", ")}.</p>`;
    }
    html += `<p>If both ends are near the same railway, the train can be faster. Check the station board.</p></div>`;
  }
  if (res.journeys.some((j) => j.approx)) {
    const kb = net.feeds[2];
    html += `<div class="card note warn"><h4>Kyoto Bus times are approximate</h4><p>The newest public Kyoto Bus (京都バス, tan/orange buses) timetable this app has ran ${fmtYmd(kb.start)}–${fmtYmd(kb.end)}. Times are matched by weekday and may differ now. Check the timetable on the pole.</p></div>`;
  }
  html += `<div class="foot">Computed on your phone in ${res.ms} ms from published timetables. Real buses can run late in Kyoto traffic, especially near sights and in the afternoon.</div>`;
  el.innerHTML = html;
  el.querySelectorAll(".result").forEach((card) => {
    card.addEventListener("click", (e) => {
      if (e.target.closest("a, button, details")) return;
      const i = +card.dataset.i;
      if (i === state.open) return;
      state.open = i;
      renderResults();
      card.scrollIntoView({ block: "nearest" });
    });
  });
  el.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", (e) => {
    e.stopPropagation();
    const j = state.results.journeys[state.open];
    if (b.dataset.act === "copy") copyForAI(j);
    if (b.dataset.act === "share") shareLink();
    if (b.dataset.act === "later") { const t = j.leave + 1; setDepartAt(res.when.ymd, t); }
  }));
  if (res.journeys[state.open]) drawJourney(res.journeys[state.open]);
  else drawEndpointsOnly();
}
const fmtYmd = (n) => `${String(n).slice(0, 4)}-${String(n).slice(4, 6)}-${String(n).slice(6, 8)}`;

function renderDetail(j) {
  const steps = journeySteps(j);
  let h = `<div class="detail">`;
  steps.forEach((s, i) => {
    const line = s.k === "ride" ? s.color : s.k === "walk" ? "var(--walk)" : "var(--accent)";
    h += `<div class="step ${s.k}${i === steps.length - 1 ? " last" : ""}" style="--line:${line}">
      <div class="tm">${fmtTime(s.t)}</div>
      <div class="rail"><div class="node"></div></div>
      <div class="body">
        <div class="h">${s.badge ? badgeHTML(s.badge) + " " : ""}${s.h}</div>
        ${s.d.filter(Boolean).map((x) => `<div class="d">${x}</div>`).join("")}
        ${s.approx ? `<div class="d"><span class="tag warn">Kyoto Bus: older timetable, check the pole</span></div>` : ""}
        ${s.via && s.via.length > 2 ? `<details><summary>Show ${s.via.length - 2} stop${s.via.length - 2 > 1 ? "s" : ""} in between</summary><ul class="stops-list">${s.via.map((v) => {
          const st = state.net.stops[v.stop];
          return `<li><span>${fmtTime(v.t)}</span><span>${esc(st.en || st.ja)} <span class="ja">${esc(st.ja)}</span></span></li>`;
        }).join("")}</ul></details>` : ""}
        ${s.links && s.links.length ? `<div class="links">${s.links.map((l) => `<a class="lnk" target="_blank" rel="noopener" href="${l.href}">${l.label}</a>`).join("")}</div>` : ""}
      </div>
    </div>`;
  });
  h += `<div class="actions">
      <button class="btn primary" data-act="copy">Copy for AI chat</button>
      <button class="btn" data-act="share">Share link</button>
      <button class="btn" data-act="later">Later options</button>
    </div></div>`;
  return h;
}

function drawEndpointsOnly() {
  state.routeGeo = null;
  drawRouteLayers();
  clearMarkers();
  if (state.from) addMarker(state.from.lat, state.from.lon, "from");
  if (state.to) addMarker(state.to.lat, state.to.lon, "to");
  fitTo([state.from, state.to].filter(Boolean));
}

function drawJourney(j) {
  const net = state.net;
  const feats = [];
  const pts = [state.from, state.to];
  const line = (coords, k, c) => feats.push({ type: "Feature", properties: { k, c }, geometry: { type: "LineString", coordinates: coords } });
  clearMarkers();
  addMarker(state.from.lat, state.from.lon, "from");
  addMarker(state.to.lat, state.to.lon, "to");
  let cursor = state.from;
  for (const L of j.legs) {
    if (L.type === "ride") {
      const R = net.routes[L.route];
      const coords = L.via.map((v) => [net.stops[v.stop].lon, net.stops[v.stop].lat]);
      line(coords, "ride", R.color);
      L.via.forEach((v) => feats.push({ type: "Feature", properties: { k: "stop", c: R.color }, geometry: { type: "Point", coordinates: [net.stops[v.stop].lon, net.stops[v.stop].lat] } }));
      const a = net.stops[L.fromStop], b = net.stops[L.toStop];
      addMarker(a.lat, a.lon, "", a.station >= 0 ? `🚇 ${net.stations[a.station].en} ${a.code ? "P" + a.code : ""}` : `🚌 ${R.short} · ${a.code ? "pole " + a.code : a.en || a.ja}`);
      pts.push(a, b);
      cursor = b;
    } else {
      let a = cursor, b;
      if (L.type === "access") {
        const s = net.stops[L.stop];
        b = L.exit || s;
        if (L.exit) addMarker(L.exit.lat, L.exit.lon, "", `Exit ${L.exit.no}`);
        line([[a.lon, a.lat], [b.lon, b.lat]], "walk");
        if (L.exit) line([[b.lon, b.lat], [s.lon, s.lat]], "walk");
      } else if (L.type === "transfer") {
        const s1 = net.stops[L.fromStop], s2 = net.stops[L.toStop];
        const mid = L.exitOut || L.exitIn;
        const path = mid ? [s1, mid, s2] : [s1, s2];
        if (mid) addMarker(mid.lat, mid.lon, "", `Exit ${mid.no}`);
        line(path.map((p) => [p.lon, p.lat]), "walk");
      } else if (L.type === "egress") {
        const s = net.stops[L.stop];
        const path = L.exit ? [s, L.exit, state.to] : [s, state.to];
        if (L.exit) addMarker(L.exit.lat, L.exit.lon, "", `Exit ${L.exit.no}`);
        line(path.map((p) => [p.lon, p.lat]), "walk");
      }
    }
  }
  state.routeGeo = { type: "FeatureCollection", features: feats };
  drawRouteLayers();
  fitTo(pts);
}

// ------------------------------------------------------------ copy & share
function journeyText(j) {
  const steps = journeySteps(j);
  const strip = (h) => h.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  const w = state.results.when;
  const lines = [
    `Kyoto route (openo routo, from official timetables) — ${ymdLabel(w.ymd)}`,
    `From: ${state.from.title} (${state.from.lat}, ${state.from.lon})`,
    `To: ${state.to.title} (${state.to.lat}, ${state.to.lon})`,
    `Leave ${fmtTime(j.leave)} → arrive ${fmtTime(j.arrive)} (${j.arrive - j.leave} min, ${j.rides - 1} change(s), ${j.walkMin} min walking)`,
    "",
  ];
  steps.forEach((s, i) => {
    const badge = s.badge ? "" : "";
    lines.push(`${i + 1}. ${fmtTime(s.t)}  ${strip(s.h)}${badge}`);
    s.d.filter(Boolean).forEach((d) => lines.push(`     ${strip(d)}`));
  });
  if (j.approx) lines.push("", "Note: Kyoto Bus times come from an older timetable (Aug–Sep 2026) and may differ.");
  lines.push("", `Open this route: ${location.href}`);
  return lines.join("\n");
}
async function copyForAI(j) {
  const text = journeyText(j);
  try { await navigator.clipboard.writeText(text); toast("Copied. Paste it into Claude, Gemini or ChatGPT."); }
  catch { prompt("Copy this text:", text); }
}
async function shareLink() {
  updateHash();
  const url = location.href;
  if (navigator.share) { try { await navigator.share({ title: "Kyoto route", url }); return; } catch { /* cancelled */ } }
  try { await navigator.clipboard.writeText(url); toast("Link copied"); } catch { prompt("Copy link:", url); }
}

// ------------------------------------------------------------- URL state
const encPlace = (p) => `${p.lat},${p.lon},${encodeURIComponent(p.title)}`;
function decPlace(s) {
  const [lat, lon, ...rest] = s.split(",");
  if (isNaN(+lat) || isNaN(+lon)) return null;
  return { kind: "map", title: decodeURIComponent(rest.join(",")) || "Point", sub: "", lat: +lat, lon: +lon };
}
function updateHash() {
  const p = new URLSearchParams();
  if (state.from) p.set("from", encPlace(state.from));
  if (state.to) p.set("to", encPlace(state.to));
  if (state.when.mode === "at" && $("#when-input").value) p.set("at", $("#when-input").value);
  history.replaceState(null, "", "#" + p.toString().replace(/%2C/g, ","));
}
function restoreFromHash() {
  const h = location.hash.slice(1);
  if (!h) return false;
  const p = new URLSearchParams(h);
  const f = p.get("from") && decPlace(p.get("from"));
  const t = p.get("to") && decPlace(p.get("to"));
  if (p.get("at")) { state.when.mode = "at"; $("#when-input").value = p.get("at"); syncWhenUI(); }
  if (f) setPlace("from", f, false);
  if (t) setPlace("to", t, false);
  if (f || t) { maybePlan(); return true; }
  return false;
}

// -------------------------------------------------------------- when (time)
function syncWhenUI() {
  const at = state.when.mode === "at";
  $("#when-now").setAttribute("aria-pressed", String(!at));
  $("#when-at").setAttribute("aria-pressed", String(at));
  $("#when-input").hidden = !at;
}
function setDepartAt(ymd, min) {
  const d = addDays(ymd, Math.floor(min / 1440));
  const m = ((min % 1440) + 1440) % 1440;
  $("#when-input").value = `${String(d).slice(0, 4)}-${String(d).slice(4, 6)}-${String(d).slice(6, 8)}T${fmtTime(m)}`;
  state.when.mode = "at";
  syncWhenUI();
  maybePlan();
  $("#panel").scrollTo({ top: 0, behavior: "smooth" });
}

// ------------------------------------------------------------------ nearby
function renderNearby(p, label) {
  const net = state.net;
  const el = $("#nearby");
  if (!net) { el.innerHTML = `<div class="loading"><div class="spinner"></div>Loading…</div>`; return; }
  const now = kyotoNow();
  let html = `<div class="section-title"><span>Near ${esc(label)}</span><span>${fmtTime(now.time)}</span></div>`;
  // subway
  const stations = net.stations.map((st) => {
    let best = null, bd = Infinity;
    for (const e of st.exits) { const d = haversine(p.lat, p.lon, e.lat, e.lon); if (d < bd) { bd = d; best = e; } }
    if (!st.exits.length) bd = haversine(p.lat, p.lon, st.lat, st.lon);
    return { st, exit: best, m: bd };
  }).filter((x) => x.m < 1000).sort((a, b) => a.m - b.m).slice(0, 3);
  for (const { st, exit, m } of stations) {
    html += `<div class="card nb"><div class="nb-h">🚇 ${esc(st.en)} <span class="ja" style="font-weight:400;color:var(--muted)">${esc(st.ja)}</span><span class="dist">${fmtDist(walkMeters(m))} · ${walkMin(m)} min</span></div>`;
    if (exit) html += `<div class="d" style="color:var(--muted);font-size:13px;margin:2px 0 6px">Nearest entrance: <b style="color:var(--text)">Exit ${esc(exit.no)}</b> — ${esc(exit.en || exit.ja)} · <a target="_blank" rel="noopener" href="${gmapsWalk(p, exit)}">walk ↗</a></div>`;
    for (const pi of st.platforms) {
      const deps = departures(net, pi, now.ymd, now.time, 60);
      const byHead = new Map();
      deps.forEach((d) => { const k = d.route + "|" + (d.headEn || d.head); if (!byHead.has(k)) byHead.set(k, []); byHead.get(k).push(d); });
      for (const [, list] of byHead) {
        const R = net.routes[list[0].route];
        html += `<div class="dep-row">${badgeHTML(R)}<span class="hs">→ ${esc(list[0].headEn || list[0].head)} · P${esc(net.stops[pi].code)}</span><span class="mins">${list.slice(0, 3).map((d) => fmtTime(d.dep)).join(" ")}</span></div>`;
      }
    }
    html += `</div>`;
  }
  // bus poles
  const poles = [...net.stopsNear(p.lat, p.lon, 450)].map((i) => net.stops[i]).filter((s) => s.station < 0)
    .map((s) => ({ s, m: haversine(p.lat, p.lon, s.lat, s.lon) })).filter((x) => x.m <= 450).sort((a, b) => a.m - b.m).slice(0, 10);
  for (const { s, m } of poles) {
    const deps = departures(net, s.i, now.ymd, now.time, 60);
    const byKey = new Map();
    deps.forEach((d) => { const k = d.route + "|" + (d.headEn || d.head); if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(d); });
    html += `<div class="card nb"><div class="nb-h">🚌 ${esc(s.en || s.ja)} ${s.code ? `<span class="pole">${esc(s.code)}</span>` : ""}<span class="dist">${fmtDist(walkMeters(m))} · ${walkMin(m)} min</span></div>
      <div class="d" style="color:var(--muted);font-size:12.5px;margin:2px 0 6px"><span class="ja">${esc(s.ja)}</span> · ${esc(state.net.feeds[s.feed].en)} · <a target="_blank" rel="noopener" href="${gmapsWalk(p, s)}">walk ↗</a></div>`;
    if (!byKey.size) html += `<div class="dep-row"><span class="hs">No departures in the next hour</span></div>`;
    for (const [, list] of [...byKey].sort((a, b) => a[1][0].dep - b[1][0].dep)) {
      const R = net.routes[list[0].route];
      const mins = list.slice(0, 3).map((d) => d.dep - now.time);
      html += `<div class="dep-row">${badgeHTML(R)}<span class="hs">→ ${esc(list[0].headEn || list[0].head)}</span><span class="mins">${mins[0] <= 0 ? "now" : mins[0] + " min"}${mins.length > 1 ? ` <small>· ${mins.slice(1).map((x) => x + "'").join(" ")}</small>` : ""}${list[0].approx ? " <small>~</small>" : ""}</span></div>`;
    }
    html += `</div>`;
  }
  if (!stations.length && !poles.length) html += `<div class="card empty">No stations or bus stops within walking distance.</div>`;
  el.innerHTML = html;
  if (state.map) { clearMarkers(); addMarker(p.lat, p.lon, "from"); poles.forEach(({ s }) => addMarker(s.lat, s.lon, "", `${s.code || "🚏"}`)); stations.forEach(({ exit }) => exit && addMarker(exit.lat, exit.lon, "", `Exit ${exit.no}`)); state.routeGeo = null; drawRouteLayers(); fitTo([p, ...poles.map((x) => x.s)]); }
}

// ------------------------------------------------------------- data notes
function renderDataNotes() {
  const f = state.net.feeds;
  const parts = f.map((x) => `${x.en}: ${x.version || "timetable"} (valid ${fmtYmd(x.start)} → ${fmtYmd(x.end)})${x.stale ? " — <b>expired, times are approximate</b>" : ""}`);
  $("#data-notes").innerHTML = `Timetables: ${parts.join(" · ")}. Data built ${state.net.built}. Trains run by JR, Keihan, Hankyu, Randen and Eizan are not in the timetable yet; the app points them out when they are close to your start or destination.`;
}
function renderChips() {
  const chips = [
    ["Kyoto Station", "station:Kyoto"], ["Gion", "q:gion"], ["Kinkaku-ji", "q:kinkakuji"], ["Fushimi Inari", "q:fushimi inari taisha"],
    ["Kiyomizu-dera", "q:kiyomizu-dera"], ["Arashiyama Bamboo", "q:bamboo grove"], ["Nijo Castle", "q:nijo castle"], ["Ginkaku-ji", "q:ginkakuji"],
  ];
  $("#chips").innerHTML = chips.map(([t, k]) => `<button class="chip" data-k="${esc(k)}">${esc(t)}</button>`).join("");
  $("#chips").querySelectorAll(".chip").forEach((b) => b.addEventListener("click", () => {
    const [type, q] = b.dataset.k.split(":");
    const it = type === "station" ? state.index.find((x) => x.kind === "station" && x.title.startsWith(q + " ")) : search(state.index, q, 1)[0];
    if (!it) return;
    setPlace(state.from ? "to" : "from", { kind: it.kind, title: it.title, sub: it.sub, lat: it.lat, lon: it.lon });
  }));
}

// -------------------------------------------------------------------- wiring
function bindUI() {
  for (const which of ["from", "to"]) {
    const inp = $("#" + which);
    let timer;
    inp.addEventListener("focus", () => { inp.select(); showSuggest(which); });
    inp.addEventListener("input", () => {
      if (state[which] && inp.value !== state[which].title) state[which] = null;
      clearTimeout(timer); timer = setTimeout(() => showSuggest(which), 90);
    });
    inp.addEventListener("keydown", (e) => {
      const items = [...$("#suggest").querySelectorAll(".sug")];
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (!items.length) return;
        suggestActive = (suggestActive + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        items.forEach((x, i) => x.classList.toggle("active", i === suggestActive));
        items[suggestActive].scrollIntoView({ block: "nearest" });
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (suggestActive >= 0) pickSuggestion(suggestActive);
      } else if (e.key === "Escape") { hideSuggest(); inp.blur(); }
    });
    inp.addEventListener("blur", () => setTimeout(() => { if (document.activeElement?.closest?.("#suggest")) return; hideSuggest(); if (state[which]) inp.value = state[which].title; }, 150));
  }
  $("#gps-btn").addEventListener("click", () => useGPS("from"));
  $("#swap-btn").addEventListener("click", () => {
    const f = state.from, t = state.to;
    state.from = t; state.to = f;
    $("#from").value = t ? t.title : ""; $("#to").value = f ? f.title : "";
    maybePlan();
  });
  $("#clear-btn").addEventListener("click", () => {
    state.from = state.to = null; state.results = null;
    $("#from").value = $("#to").value = "";
    history.replaceState(null, "", location.pathname);
    clearMarkers(); state.routeGeo = null; drawRouteLayers();
    renderIntro();
    $("#from").focus();
  });
  $("#when-now").addEventListener("click", () => { state.when.mode = "now"; syncWhenUI(); maybePlan(); });
  $("#when-at").addEventListener("click", () => {
    state.when.mode = "at";
    if (!$("#when-input").value) { const n = kyotoNow(); setDepartAt(n.ymd, n.time); return; }
    syncWhenUI(); maybePlan();
  });
  $("#when-input").addEventListener("change", () => maybePlan());
  const tab = (name) => {
    $("#view-plan").hidden = name !== "plan";
    $("#view-nearby").hidden = name !== "nearby";
    $("#tab-plan").setAttribute("aria-pressed", String(name === "plan"));
    $("#tab-nearby").setAttribute("aria-pressed", String(name === "nearby"));
    if (name === "plan" && state.results) renderResults();
  };
  $("#tab-plan").addEventListener("click", () => tab("plan"));
  $("#tab-nearby").addEventListener("click", () => tab("nearby"));
  $("#nearby-gps").addEventListener("click", () => useGPS("nearby"));
  $("#nearby-from").addEventListener("click", () => {
    if (!state.from) { toast("Set a “From” place first"); return; }
    renderNearby(state.from, state.from.title);
  });
  window.addEventListener("hashchange", () => restoreFromHash());
}

async function fetchJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + " " + r.status);
  return r.json();
}

async function boot() {
  initTheme();
  bindUI();
  initMap();
  renderIntro();
  try {
    const [T, P] = await Promise.all([fetchJSON("data/transit.json"), fetchJSON("data/places.json")]);
    state.net = createNetwork(T);
    state.index = buildIndex(state.net, P.places);
    renderDataNotes();
    renderChips();
    if (!restoreFromHash()) renderIntro();
    if (suggestFor) showSuggest(suggestFor);
  } catch (e) {
    console.error(e);
    $("#results").innerHTML = `<div class="card note warn"><h4>Couldn't load the Kyoto data</h4><p>${esc(e.message)}. Connect to the internet once; after that it works offline.</p></div>`;
  }
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}
boot();
