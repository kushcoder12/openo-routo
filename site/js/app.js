// openo routo — Kyoto. UI glue: search, GPS, map, route cards, nearby departures.
// HTML is only ever written through html`…` + setHTML() from html.js (escapes everything).
import {
  createNetwork, planMany, departures, kyotoNow, fmtTime, haversine, walkMin, walkMeters,
  bearing, compass, addDays,
} from "./router.js";
import { buildIndex, search, KIND, nearestPlaces } from "./search.js";
import { html, join, setHTML, extLink, safeColor, sanitizeLabel, stripControls } from "./html.js";
import { parseFragment, buildFragment } from "./fragment.js";
import { journeyFare, paymentNote, yen } from "./fares.js";

const $ = (s, el = document) => el.querySelector(s);
const KYOTO = [135.7681, 35.0116];

const state = {
  net: null, index: null, fares: null, from: null, to: null,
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
const fmtYmd = (n) => `${String(n).slice(0, 4)}-${String(n).slice(4, 6)}-${String(n).slice(6, 8)}`;
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
function dayLabel(min) {
  const d = Math.floor(min / 1440);
  if (d === 1) return " (tomorrow)";
  if (d === -1) return " (yesterday)";
  return "";
}
function ymdLabel(ymd) {
  const d = new Date(Date.UTC(Math.floor(ymd / 10000), Math.floor(ymd / 100) % 100 - 1, ymd % 100));
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
const coord = (x) => +(+x).toFixed(6);
const gmapsWalk = (a, b) => `https://www.google.com/maps/dir/?api=1&origin=${coord(a.lat)},${coord(a.lon)}&destination=${coord(b.lat)},${coord(b.lon)}&travelmode=walking`;
const amapsWalk = (a, b) => `https://maps.apple.com/?saddr=${coord(a.lat)},${coord(a.lon)}&daddr=${coord(b.lat)},${coord(b.lon)}&dirflg=w`;

const OPERATORS = {
  "西日本旅客鉄道": "JR West", "東海旅客鉄道": "JR Central (Shinkansen)", "京阪電気鉄道": "Keihan",
  "阪急電鉄": "Hankyu", "京福電気鉄道": "Randen (Keifuku)", "叡山電鉄": "Eizan", "近畿日本鉄道": "Kintetsu",
  "嵯峨野観光鉄道": "Sagano Scenic Railway", "京阪": "Keihan", "阪急": "Hankyu", "JR西日本": "JR West",
};
const opName = (x) => { for (const k in OPERATORS) if ((x || "").includes(k)) return OPERATORS[k]; return x || "other railway"; };

/** Strip tags and decode the entities esc() produces: SafeHtml → plain text (for clipboard text). */
const toText = (h) => String(h).replace(/<[^>]+>/g, "")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#96;/g, "`").replace(/&amp;/g, "&");

/** Places from search, GPS, the map or a share link: clean labels once, here. */
function cleanPlace(p) {
  return { kind: p.kind, title: sanitizeLabel(p.title) || "Point", sub: sanitizeLabel(p.sub || "", 120), lat: coord(p.lat), lon: coord(p.lon), ...(p.acc ? { acc: p.acc } : {}) };
}

// ------------------------------------------------------------------- theme
const THEME_LABEL = { auto: ["◐", "Auto"], light: ["☀︎", "Light"], dark: ["☾", "Dark"] };
function applyTheme() {
  let t = localStorage.getItem("theme") || "auto";
  if (!THEME_LABEL[t]) t = "auto";
  const dark = t === "dark" || (t === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
  const prev = document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  const btn = $("#theme-btn");
  const lbl = document.createElement("span");
  lbl.className = "lbl";
  lbl.textContent = " " + THEME_LABEL[t][1];
  btn.replaceChildren(document.createTextNode(THEME_LABEL[t][0]), lbl);
  btn.title = `Theme: ${t} (tap to change)`;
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
  const place = cleanPlace({ kind: "map", title: desc.short ? `Near ${desc.short}` : "Point on map", sub: desc.long, lat: p.lat, lon: p.lon });
  if (state.pickMode) {
    setPlace(state.pickMode, place);
    state.pickMode = null;
    return;
  }
  const div = document.createElement("div");
  setHTML(div, html`<div class="pop-t">${place.title}</div><div class="pop-s">${desc.long || ""}</div>
    <div class="pop-actions"><button class="btn" data-a="from">Start here</button><button class="btn primary" data-a="to">Go here</button></div>`);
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
  state[which] = place ? cleanPlace(place) : null;
  $("#" + which).value = state[which] ? state[which].title : "";
  hideSuggest();
  if (state[which]) remember(state[which]);
  if (state[which] && state.map) {
    clearMarkers();
    if (state.from) addMarker(state.from.lat, state.from.lon, "from");
    if (state.to) addMarker(state.to.lat, state.to.lon, "to");
    if (!(state.from && state.to)) state.map.flyTo({ center: [state[which].lon, state[which].lat], zoom: 15 });
  }
  if (run) maybePlan();
}

function loadRecents() {
  try {
    const r = JSON.parse(localStorage.getItem("recents") || "[]");
    return Array.isArray(r) ? r.filter((x) => x && Number.isFinite(x.lat) && Number.isFinite(x.lon)).map(cleanPlace) : [];
  } catch { return []; }
}
function remember(place) {
  if (place.kind === "gps" || place.kind === "map") return;
  const r = loadRecents().filter((x) => x.title !== place.title);
  r.unshift({ kind: place.kind, title: place.title, sub: place.sub, lat: place.lat, lon: place.lon });
  localStorage.setItem("recents", JSON.stringify(r.slice(0, 8)));
}

let suggestFor = null, suggestItems = [], suggestActive = -1;
function showSuggest(which) {
  suggestFor = which;
  const input = $("#" + which);
  const q = input.value.trim();
  const box = $("#suggest");
  suggestItems = [];
  if (!q) {
    suggestItems.push({ special: "gps", kind: "gps", title: "Use my current location", sub: "GPS — best above ground" });
    suggestItems.push({ special: "pick", kind: "map", title: "Pick a point on the map", sub: "Tap the map after choosing this" });
    loadRecents().forEach((r) => suggestItems.push({ ...r, recent: true }));
  } else if (!state.index) {
    setHTML(box, html`<div class="loading"><div class="spinner"></div>Loading Kyoto data…</div>`);
    box.hidden = false;
    return;
  } else {
    suggestItems = search(state.index, q, 10);
  }
  const rows = [];
  let lastHead = null;
  suggestItems.forEach((it, i) => {
    const head = it.recent ? "Recent" : null;
    if (head && head !== lastHead) { rows.push(html`<div class="sug-head">${head}</div>`); lastHead = head; }
    const ic = (KIND[it.kind] || KIND.sight).icon;
    rows.push(html`<button class="sug${i === 0 && q ? " active" : ""}" role="option" data-i="${i}"><span class="ic">${ic}</span><span><div class="t">${sanitizeLabel(it.title)}</div><div class="s">${sanitizeLabel(it.sub || "", 120)}</div></span></button>`);
  });
  const body = q && !suggestItems.length
    ? html`<div class="empty pad">No match. Try the English or Japanese name, a station, or “<i>station</i> exit 3”.</div>`
    : join(rows);
  suggestActive = q && suggestItems.length ? 0 : -1;
  setHTML(box, body);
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

// Location stays on the phone: it is only used for routing here and never sent anywhere.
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
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v);
  if (!m) return kyotoNow();
  return { ymd: +(m[1] + m[2] + m[3]), time: +m[4] * 60 + +m[5] };
}

function maybePlan() {
  if (!state.from || !state.to) { if (!state.from && !state.to) renderIntro(); return; }
  if (!state.net) { setHTML($("#results"), html`<div class="loading"><div class="spinner"></div>Loading timetables…</div>`); return; }
  const w = getWhen();
  const t0 = performance.now();
  const res = planMany(state.net, { from: state.from, to: state.to, ymd: w.ymd, time: w.time }, 3);
  res.ms = Math.round(performance.now() - t0);
  res.when = w;
  for (const j of res.journeys) j.fare = state.fares ? journeyFare(state.fares, state.net, j) : null;
  state.results = res;
  state.open = 0;
  updateHash();
  renderResults();
}

// --------------------------------------------------------------- route steps
const stopLabel = (s) => s.en || s.ja;
const poleTag = (code) => (code ? html` <span class="pole">${code}</span>` : "");

function fareLines(j, legIdx, shownPay) {
  const f = j.fare;
  if (!f) return [];
  const out = [];
  const part = f.parts.find((p) => p.legs.includes(legIdx));
  if (!part) return out;
  if (part.legs[0] !== legIdx) return [html`Included in the subway fare above: stay inside the gates.`];
  const multi = part.legs.length > 1;
  const label = part.operator === "subway" ? (multi ? "Subway fare (one fare for the whole subway trip)" : "Subway fare") : "Fare";
  out.push(part.amount != null
    ? html`<span class="fare">${label} ${yen(part.amount)}</span>${part.note ? html` · ${part.note}` : ""}`
    : html`<span class="fare">${label}: varies</span> · ${part.note}`);
  const pay = paymentNote(state.fares, part);
  const payKey = part.operator + (part.express ? ":x" : part.distance ? ":d" : "");
  if (pay && !shownPay.has(payKey)) { shownPay.add(payKey); out.push(html`<span class="muted">${pay}</span>`); }
  return out;
}

function journeySteps(j) {
  const net = state.net, from = state.from, to = state.to;
  const steps = [];
  const shownPay = new Set();
  const legs = j.legs;
  for (let i = 0; i < legs.length; i++) {
    const L = legs[i];
    if (L.type === "access") {
      const s = net.stops[L.stop];
      if (s.station >= 0) {
        const st = net.stations[s.station], ex = L.exit;
        const near = L.m < 40;
        steps.push({ k: "walk", t: j.leave, h: near ? html`Go down into ${st.en} Station` : html`Walk to ${st.en} Station (${st.ja}駅)`,
          d: [ex ? html`Enter at <b>Exit ${ex.no}</b> — ${ex.en || ex.ja}` : "", near ? html`about 3 min to the platform` : html`${fmtDist(walkMeters(L.m))} · ${L.min} min incl. ~3 min to the platform${headTo(from, ex || s)}`],
          links: near ? [] : walkLinks(from, ex || s), to: ex || s });
      } else {
        steps.push({ k: "walk", t: j.leave, h: html`Walk to bus stop ${stopLabel(s)}`,
          d: [html`<span class="ja">${s.ja}</span>${s.code ? html` · wait at <span class="pole">${s.code}</span> pole` : ""}`, html`${fmtDist(walkMeters(L.m))} · ${L.min} min${headTo(from, s)}`],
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
        steps.push({ k: "ride", t: L.dep, color: R.color, h: html`${R.en} toward ${head}`, badge: R,
          d: [html`<b>${sa.en}</b> platform ${a.code} → <b>${sb.en}</b> (${sb.code})`, html`${plural(nStops, "stop")} · ${L.arr - L.dep} min · arrives ${fmtTime(L.arr)}`, ...fareLines(j, i, shownPay)],
          via: L.via, to: b });
      } else {
        const feed = net.feeds[R.feed];
        steps.push({ k: "ride", t: L.dep, color: R.color, h: html`${R.feed === 1 ? "City Bus" : feed.en} ${R.short || ""} toward ${head}`, badge: R,
          d: [html`Board at <b>${stopLabel(a)}</b>${poleTag(a.code)} <span class="ja">(${a.ja})</span>`,
            html`Get off at <b>${stopLabel(b)}</b>${b.code ? html` (pole ${b.code})` : ""} <span class="ja">(${b.ja})</span>`,
            html`${plural(nStops, "stop")} · ~${L.arr - L.dep} min · arrives ${fmtTime(L.arr)}`, ...fareLines(j, i, shownPay)],
          via: L.via, to: b, approx: j.approx && R.feed === 2 });
      }
    } else if (L.type === "transfer") {
      const a = net.stops[L.fromStop], b = net.stops[L.toStop];
      const prevArr = legs[i - 1].arr;
      if (a.station >= 0 && b.station >= 0) {
        const sameSt = a.station === b.station;
        steps.push({ k: "walk", t: prevArr, h: sameSt ? html`Change to platform ${b.code}` : html`Change to the ${net.stations[b.station].lines.includes("TOZ") ? "Tozai" : "Karasuma"} Line`,
          d: [sameSt ? html`Same station · ~${L.min} min` : html`Follow the signs inside ${net.stations[a.station].en} · ~${L.min} min`], to: b });
      } else if (a.station >= 0) {
        const ex = L.exitOut;
        steps.push({ k: "walk", t: prevArr, h: html`Leave ${net.stations[a.station].en} by Exit ${ex?.no || ""}`,
          d: [ex ? html`${ex.en || ex.ja}` : "", html`Walk to bus stop <b>${stopLabel(b)}</b>${poleTag(b.code)} · ${L.min} min`],
          links: ex ? walkLinks(ex, b) : [], to: b });
      } else if (b.station >= 0) {
        const ex = L.exitIn;
        steps.push({ k: "walk", t: prevArr, h: html`Walk to ${net.stations[b.station].en} Station`,
          d: [ex ? html`Enter at <b>Exit ${ex.no}</b> — ${ex.en || ex.ja}` : "", html`${L.min} min incl. ~3 min to the platform`],
          links: walkLinks(a, ex || b), to: ex || b });
      } else {
        const same = a.ja === b.ja;
        steps.push({ k: "walk", t: prevArr, h: same ? html`Walk to pole ${b.code || ""} of the same stop` : html`Walk to bus stop ${stopLabel(b)}`,
          d: [html`${same ? "" : html`<span class="ja">${b.ja}</span>${b.code ? html` · pole <span class="pole">${b.code}</span>` : ""} · `}${L.min} min`],
          links: walkLinks(a, b), to: b });
      }
    } else if (L.type === "egress") {
      const s = net.stops[L.stop];
      const prevArr = legs[i - 1].arr;
      const ex = L.exit;
      if (s.station >= 0 && ex) {
        steps.push({ k: "walk", t: prevArr, h: html`Leave ${net.stations[s.station].en} by Exit ${ex.no}`,
          d: [html`${ex.en || ex.ja}`, html`Then walk ${fmtDist(walkMeters(haversine(ex.lat, ex.lon, to.lat, to.lon)))} to ${to.title}${headTo(ex, to)} · ${L.min} min incl. ~3 min from the platform`],
          links: walkLinks(ex, to), to });
      } else {
        steps.push({ k: "walk", t: prevArr, h: html`Walk to ${to.title}`,
          d: [html`${fmtDist(walkMeters(L.m))} · ${L.min} min${headTo(s, to)}`], links: walkLinks(s, to), to });
      }
    }
  }
  steps.push({ k: "end", t: j.arrive, h: html`Arrive · ${to.title}`, d: [] });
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
const linksHTML = (links) => (links && links.length ? html`<div class="links">${links.map((l) => extLink(l.href, l.label))}</div>` : "");

function badgeHTML(R) {
  if (!R) return "";
  const label = R.mode === "subway" ? (R.id === "KAR" ? "Karasuma" : "Tozai") : (R.short || "Bus");
  return html`<span class="badge" data-bg="${safeColor(R.color)}" data-fg="${safeColor(R.text, "#ffffff")}">${R.mode === "subway" ? "🚇" : "🚌"} ${label}</span>`;
}
const fareSummary = (f) => (!f || !f.parts.length ? "" : f.complete ? yen(f.total) : f.total ? `${yen(f.total)} + ?` : "fare varies");

// --------------------------------------------------------------- rendering
function renderIntro() {
  setHTML($("#results"), html`
    <div class="card note">
      <h4>Where are you, and where to?</h4>
      <p>Type a <b>subway exit</b> (“Shijo exit 6”), a <b>bus stop</b> (“Kawaramachi Sanjo”), a <b>sight</b> (“Kinkakuji”, “bamboo grove”) or a <b>hotel</b>. Japanese works too (四条 6番出口).</p>
      <p>Routes come from the official timetables and are computed on your phone. Each step tells you <b>which exit</b> to use, <b>which bus pole</b> (A, B, C…) to wait at, and the <b>fare</b>.</p>
    </div>`);
}

function railHints() {
  const out = [];
  if (!state.index) return out;
  for (const [which, p] of [["start", state.from], ["destination", state.to]]) {
    if (!p) continue;
    const near = nearestPlaces(state.index, p.lat, p.lon, ["rail"], 750, haversine, 3);
    for (const { it, m } of near) out.push({ which, name: sanitizeLabel(it.title), op: sanitizeLabel(opName(it.extra)), min: walkMin(m), m });
  }
  return out;
}

function renderResults() {
  const res = state.results;
  const el = $("#results");
  const net = state.net;
  const w = res.when;
  const parts = [html`<div class="section-title"><span>${state.from.title} → ${state.to.title}</span><span>${ymdLabel(w.ymd)} · ${fmtTime(w.time)}</span></div>`];
  const direct = res.direct;
  const walkCard = direct && direct.min <= 35 ? html`
    <div class="card note"><h4>🚶 Walk the whole way: ${fmtDur(direct.min)}</h4>
    <p>About ${fmtDist(walkMeters(direct.m))}. ${direct.min <= 15 ? "Probably quicker than any bus." : ""}</p>
    ${linksHTML(walkLinks(state.from, state.to))}</div>` : "";
  if (direct && direct.min <= 12) parts.push(walkCard);

  if (!res.journeys.length) {
    parts.push(html`<div class="card empty"><div class="big">🌙</div><p><b>No subway or bus connection found</b> in the next few hours.</p><p>Late at night Kyoto buses and subway stop around 23:00–23:30. A taxi may be the only option.</p></div>`);
  }
  res.journeys.forEach((j, idx) => {
    const open = idx === state.open;
    const strip = join(j.legs.map((L) => {
      if (L.type === "ride") return badgeHTML(net.routes[L.route]);
      if (L.min >= 1) return html`<span class="badge walk">🚶 ${L.min}</span>`;
      return "";
    }).filter(Boolean), html`<span class="sep">›</span>`);
    const first = j.legs.find((l) => l.type === "ride");
    const fs = net.stops[first.fromStop];
    const startHint = fs.station >= 0
      ? `${net.stations[fs.station].en}${j.legs[0].exit ? " · Exit " + j.legs[0].exit.no : ""}`
      : `${fs.en || fs.ja}${fs.code ? " · pole " + fs.code : ""}`;
    const tags = [...(j.tags || []).map((t) => html`<span class="tag">${t}</span>`), j.approx ? html`<span class="tag warn">older timetable</span>` : ""];
    const fare = fareSummary(j.fare);
    parts.push(html`<div class="result${open ? " open" : ""}" data-i="${idx}" role="button" tabindex="0" aria-expanded="${String(open)}">
      <div class="r-top"><span class="r-time">${fmtTime(j.leave)} → ${fmtTime(j.arrive)}</span><span class="r-dur">${fmtDur(j.arrive - j.leave)}</span>${fare ? html`<span class="r-fare" title="Adult fare">${fare}</span>` : ""}<span class="tags">${tags}</span></div>
      <div class="strip">${strip}</div>
      <div class="r-sub">Leave ${fmtTime(j.leave)}${dayLabel(j.leave)} · ${j.rides === 1 ? "no changes" : plural(j.rides - 1, "change")} · ${j.walkMin} min walking · first boarding at ${startHint} ${fmtTime(j.firstDep)}</div>
      ${open ? renderDetail(j) : ""}
    </div>`);
  });
  if (direct && direct.min > 12) parts.push(walkCard);

  const hints = railHints();
  if (hints.length) {
    const rows = ["start", "destination"].map((k) => {
      const hs = hints.filter((h) => h.which === k);
      return hs.length ? html`<p>Near your ${k}: ${join(hs.map((h) => html`<b>${h.name}</b> (${h.op}) ${h.min} min walk`), ", ")}.</p>` : "";
    });
    parts.push(html`<div class="card note"><h4>🚆 Trains this app doesn't have timetables for (yet)</h4>${rows}<p>If both ends are near the same railway, the train can be faster. Check the station board.</p></div>`);
  }
  if (res.journeys.some((j) => j.approx)) {
    const kb = net.feeds[2];
    parts.push(html`<div class="card note warn"><h4>Kyoto Bus times are approximate</h4><p>The newest public Kyoto Bus (京都バス, tan/orange buses) timetable this app has ran ${fmtYmd(kb.start)}–${fmtYmd(kb.end)}. Times are matched by weekday and may differ now. Check the timetable on the pole.</p></div>`);
  }
  parts.push(html`<div class="foot">Computed on your phone in ${res.ms} ms from published timetables. Fares are adult fares from the official fare tables (checked ${state.fares ? state.fares.checked : "–"}). Real buses can run late in Kyoto traffic, especially near sights and in the afternoon.</div>`);
  setHTML(el, join(parts));
  el.querySelectorAll(".result").forEach((card) => {
    const openCard = (e) => {
      if (e.target.closest("a, button, details")) return;
      const i = +card.dataset.i;
      if (i === state.open) return;
      state.open = i;
      renderResults();
      $(`.result[data-i="${i}"]`)?.scrollIntoView({ block: "nearest" });
    };
    card.addEventListener("click", openCard);
    card.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target === card) { e.preventDefault(); openCard(e); } });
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

function renderDetail(j) {
  const steps = journeySteps(j);
  const rows = steps.map((s, i) => {
    const line = s.k === "ride" ? safeColor(s.color) : s.k === "walk" ? "var(--walk)" : "var(--accent)";
    const via = s.via && s.via.length > 2 ? html`<details><summary>Show ${plural(s.via.length - 2, "stop")} in between</summary><ul class="stops-list">${s.via.map((v) => {
      const st = state.net.stops[v.stop];
      return html`<li><span>${fmtTime(v.t)}</span><span>${st.en || st.ja} <span class="ja">${st.ja}</span></span></li>`;
    })}</ul></details>` : "";
    return html`<div class="step ${s.k}${i === steps.length - 1 ? " last" : ""}" data-line="${line}">
      <div class="tm">${fmtTime(s.t)}</div>
      <div class="rail"><div class="node"></div></div>
      <div class="body">
        <div class="h">${s.badge ? html`${badgeHTML(s.badge)} ` : ""}${s.h}</div>
        ${s.d.filter(Boolean).map((x) => html`<div class="d">${x}</div>`)}
        ${s.approx ? html`<div class="d"><span class="tag warn">Kyoto Bus: older timetable, check the pole</span></div>` : ""}
        ${via}
        ${linksHTML(s.links)}
      </div>
    </div>`;
  });
  const f = j.fare;
  const total = f && f.parts.length ? html`<div class="fare-total">Total fare: <b>${fareSummary(f)}</b> <span class="muted">(adult${f.parts.length > 1 ? ", sum of each ride; no transfer discounts applied" : ""}${f.complete ? "" : "; one or more fares vary — check on board"})</span></div>` : "";
  return html`<div class="detail">${rows}${total}<div class="actions">
      <button class="btn primary" data-act="copy">Copy for AI chat</button>
      <button class="btn" data-act="share">Share link</button>
      <button class="btn" data-act="later">Later options</button>
    </div></div>`;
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
      const c = safeColor(R.color);
      const coords = L.via.map((v) => [net.stops[v.stop].lon, net.stops[v.stop].lat]);
      line(coords, "ride", c);
      L.via.forEach((v) => feats.push({ type: "Feature", properties: { k: "stop", c }, geometry: { type: "Point", coordinates: [net.stops[v.stop].lon, net.stops[v.stop].lat] } }));
      const a = net.stops[L.fromStop], b = net.stops[L.toStop];
      addMarker(a.lat, a.lon, "", a.station >= 0 ? `🚇 ${net.stations[a.station].en} ${a.code ? "P" + a.code : ""}` : `🚌 ${R.short} · ${a.code ? "pole " + a.code : a.en || a.ja}`);
      pts.push(a, b);
      cursor = b;
    } else {
      const a = cursor;
      if (L.type === "access") {
        const s = net.stops[L.stop];
        const b = L.exit || s;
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
// Plain text for pasting into an AI chat. Labels are already sanitised (cleanPlace); control and
// bidi characters are stripped again per line. Times, poles and fares come only from the data.
function journeyText(j) {
  const steps = journeySteps(j);
  const w = state.results.when;
  const f = j.fare;
  const lines = [
    `Kyoto route (openo routo, from official timetables) — ${ymdLabel(w.ymd)}`,
    `From: ${state.from.title} (${state.from.lat}, ${state.from.lon})`,
    `To: ${state.to.title} (${state.to.lat}, ${state.to.lon})`,
    `Leave ${fmtTime(j.leave)} → arrive ${fmtTime(j.arrive)} (${j.arrive - j.leave} min, ${j.rides - 1} change(s), ${j.walkMin} min walking)`,
  ];
  if (f && f.parts.length) lines.push(`Fare (adult): ${fareSummary(f)}${f.complete ? "" : " (one or more rides: fare varies)"} · fare tables checked ${state.fares.checked}`);
  lines.push("");
  steps.forEach((s, i) => {
    lines.push(`${i + 1}. ${fmtTime(s.t)}  ${toText(s.h)}`);
    s.d.filter(Boolean).forEach((d) => lines.push(`     ${toText(d)}`));
  });
  if (j.approx) {
    const kb = state.net.feeds[2];
    lines.push("", `Note: Kyoto Bus times come from an older timetable (${fmtYmd(kb.start)} to ${fmtYmd(kb.end)}) and may differ.`);
  }
  lines.push("", `Open this route: ${location.href}`);
  return lines.map(stripControls).join("\n");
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
function updateHash() {
  const at = state.when.mode === "at" ? $("#when-input").value : null;
  const h = buildFragment({ from: state.from, to: state.to, at });
  history.replaceState(null, "", h ? "#" + h : location.pathname + location.search);
}
function restoreFromHash() {
  if (!location.hash) return false;
  const p = parseFragment(location.hash, kyotoNow().ymd);
  if (p.rejected.length) toast(p.rejected.includes("at") && p.rejected.length === 1
    ? "Ignored the time in this link (it must be within the next 30 days)."
    : "Part of this link was ignored: places must be in the Kyoto area.", 4000);
  if (p.at) { state.when.mode = "at"; $("#when-input").value = p.at.value; syncWhenUI(); }
  for (const k of ["from", "to"]) {
    if (p[k]) setPlace(k, p[k], false);
    else if (p.rejected.includes(k)) { state[k] = null; $("#" + k).value = ""; } // a rejected part never keeps an old place
  }
  if (p.from || p.to) { maybePlan(); return true; }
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
  if (!net) { setHTML(el, html`<div class="loading"><div class="spinner"></div>Loading…</div>`); return; }
  const now = kyotoNow();
  const parts = [html`<div class="section-title"><span>Near ${sanitizeLabel(label)}</span><span>${fmtTime(now.time)}</span></div>`];
  // subway
  const stations = net.stations.map((st) => {
    let best = null, bd = Infinity;
    for (const e of st.exits) { const d = haversine(p.lat, p.lon, e.lat, e.lon); if (d < bd) { bd = d; best = e; } }
    if (!st.exits.length) bd = haversine(p.lat, p.lon, st.lat, st.lon);
    return { st, exit: best, m: bd };
  }).filter((x) => x.m < 1000).sort((a, b) => a.m - b.m).slice(0, 3);
  for (const { st, exit, m } of stations) {
    const rows = [];
    for (const pi of st.platforms) {
      const deps = departures(net, pi, now.ymd, now.time, 60);
      const byHead = new Map();
      deps.forEach((d) => { const k = d.route + "|" + (d.headEn || d.head); if (!byHead.has(k)) byHead.set(k, []); byHead.get(k).push(d); });
      for (const [, list] of byHead) {
        const R = net.routes[list[0].route];
        rows.push(html`<div class="dep-row">${badgeHTML(R)}<span class="hs">→ ${list[0].headEn || list[0].head} · P${net.stops[pi].code}</span><span class="mins">${list.slice(0, 3).map((d) => fmtTime(d.dep)).join(" ")}</span></div>`);
      }
    }
    parts.push(html`<div class="card nb"><div class="nb-h">🚇 ${st.en} <span class="ja nb-ja">${st.ja}</span><span class="dist">${fmtDist(walkMeters(m))} · ${walkMin(m)} min</span></div>
      ${exit ? html`<div class="d nb-sub">Nearest entrance: <b class="strong">Exit ${exit.no}</b> — ${exit.en || exit.ja} · ${extLink(gmapsWalk(p, exit), "walk ↗", "")}</div>` : ""}
      ${rows}</div>`);
  }
  // bus poles
  const poles = [...net.stopsNear(p.lat, p.lon, 450)].map((i) => net.stops[i]).filter((s) => s.station < 0)
    .map((s) => ({ s, m: haversine(p.lat, p.lon, s.lat, s.lon) })).filter((x) => x.m <= 450).sort((a, b) => a.m - b.m).slice(0, 10);
  for (const { s, m } of poles) {
    const deps = departures(net, s.i, now.ymd, now.time, 60);
    const byKey = new Map();
    deps.forEach((d) => { const k = d.route + "|" + (d.headEn || d.head); if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(d); });
    const rows = [...byKey].sort((a, b) => a[1][0].dep - b[1][0].dep).map(([, list]) => {
      const R = net.routes[list[0].route];
      const mins = list.slice(0, 3).map((d) => d.dep - now.time);
      return html`<div class="dep-row">${badgeHTML(R)}<span class="hs">→ ${list[0].headEn || list[0].head}</span><span class="mins">${mins[0] <= 0 ? "now" : mins[0] + " min"}${mins.length > 1 ? html` <small>· ${mins.slice(1).map((x) => x + "'").join(" ")}</small>` : ""}${list[0].approx ? html` <small>~</small>` : ""}</span></div>`;
    });
    parts.push(html`<div class="card nb"><div class="nb-h">🚌 ${s.en || s.ja}${poleTag(s.code)}<span class="dist">${fmtDist(walkMeters(m))} · ${walkMin(m)} min</span></div>
      <div class="d nb-sub sm"><span class="ja">${s.ja}</span> · ${net.feeds[s.feed].en} · ${extLink(gmapsWalk(p, s), "walk ↗", "")}</div>
      ${rows.length ? rows : html`<div class="dep-row"><span class="hs">No departures in the next hour</span></div>`}</div>`);
  }
  if (!stations.length && !poles.length) parts.push(html`<div class="card empty">No stations or bus stops within walking distance.</div>`);
  setHTML(el, join(parts));
  if (state.map) { clearMarkers(); addMarker(p.lat, p.lon, "from"); poles.forEach(({ s }) => addMarker(s.lat, s.lon, "", `${s.code || "🚏"}`)); stations.forEach(({ exit }) => exit && addMarker(exit.lat, exit.lon, "", `Exit ${exit.no}`)); state.routeGeo = null; drawRouteLayers(); fitTo([p, ...poles.map((x) => x.s)]); }
}

// ------------------------------------------------------------- data notes
function renderDataNotes() {
  const f = state.net.feeds;
  const feeds = join(f.map((x) => html`${x.en}: ${x.version || "timetable"} (valid ${fmtYmd(x.start)} → ${fmtYmd(x.end)})${x.stale ? html` — <b>expired, times are approximate</b>` : ""}`), " · ");
  const planned = (state.fares?.planned || []).filter((p) => p.status === "planned");
  setHTML($("#data-notes"), html`Timetables: ${feeds}. Data built ${state.net.built}. Fares from the operators' fare tables, checked ${state.fares?.checked || "–"}.
    ${planned.map((p) => html` <b>Fare change ahead:</b> ${p.summary}`)}
    Trains run by JR, Keihan, Hankyu, Randen and Eizan are not in the timetable yet; the app points them out when they are close to your start or destination.`);
}
function renderChips() {
  const chips = [
    ["Kyoto Station", "station:Kyoto"], ["Gion", "q:gion"], ["Kinkaku-ji", "q:kinkakuji"], ["Fushimi Inari", "q:fushimi inari taisha"],
    ["Kiyomizu-dera", "q:kiyomizu-dera"], ["Arashiyama Bamboo", "q:bamboo grove"], ["Nijo Castle", "q:nijo castle"], ["Ginkaku-ji", "q:ginkakuji"],
  ];
  setHTML($("#chips"), join(chips.map(([t, k]) => html`<button class="chip" data-k="${k}">${t}</button>`)));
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
    const [T, P, F] = await Promise.all([fetchJSON("data/transit.json"), fetchJSON("data/places.json"), fetchJSON("data/fares.json")]);
    state.net = createNetwork(T);
    state.index = buildIndex(state.net, P.places);
    state.fares = F;
    renderDataNotes();
    renderChips();
    if (!restoreFromHash()) renderIntro();
    if (suggestFor) showSuggest(suggestFor);
  } catch (e) {
    console.error(e);
    setHTML($("#results"), html`<div class="card note warn"><h4>Couldn't load the Kyoto data</h4><p>${String(e.message || e)}. Connect to the internet once; after that it works offline.</p></div>`);
  }
  const local = location.hostname === "localhost" || location.hostname === "127.0.0.1";
  if ("serviceWorker" in navigator && (location.protocol === "https:" || local)) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}
boot();
