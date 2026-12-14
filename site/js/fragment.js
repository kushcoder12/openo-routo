// openo routo — share-link fragment (#from=lat,lon,label&to=lat,lon,label&at=YYYY-MM-DDTHH:MM).
// Everything in a URL fragment is untrusted input: validate it here and nowhere else.
// Pure module: also imported by Node tests (scripts/test_security.mjs).
import { sanitizeLabel } from "./html.js";

// The OpenStreetMap query box (34.86–35.16 N, 135.58–135.90 E) extended north to 35.30 N, because
// Kyoto Bus serves real stops up there (Hanase, Hirogawara: up to 35.266 N). Documented in
// docs/VERIFIED.md. Anything outside is not Kyoto and is rejected.
export const BBOX = { south: 34.86, north: 35.30, west: 135.58, east: 135.90 };
const NUM = /^-?\d{1,3}(?:\.\d{1,8})?$/;
const AT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const MAX_FRAGMENT = 2000;

export const inBBox = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) &&
  lat >= BBOX.south && lat <= BBOX.north && lon >= BBOX.west && lon <= BBOX.east;

function decodeLabel(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

/** "lat,lon,label" → { kind:"map", title, sub:"", lat, lon } or null if invalid / outside Kyoto. */
export function parsePlace(s) {
  if (typeof s !== "string" || s.length > 400) return null;
  const [la, lo, ...rest] = s.split(",");
  if (!NUM.test(la ?? "") || !NUM.test(lo ?? "")) return null;
  const lat = +la, lon = +lo;
  if (!inBBox(lat, lon)) return null;
  const title = sanitizeLabel(decodeLabel(rest.join(","))) || "Point on map";
  return { kind: "map", title, sub: "", lat: +lat.toFixed(6), lon: +lon.toFixed(6) };
}

export const encodePlace = (p) => `${+p.lat.toFixed(6)},${+p.lon.toFixed(6)},${encodeURIComponent(sanitizeLabel(p.title))}`;

const ymdNum = (y, m, d) => y * 10000 + m * 100 + d;
function addDaysYmd(ymd, n) {
  const d = new Date(Date.UTC(Math.floor(ymd / 10000), Math.floor(ymd / 100) % 100 - 1, ymd % 100) + n * 86400000);
  return ymdNum(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/** "YYYY-MM-DDTHH:MM" (Kyoto time) → { ymd, time, value } if it is a real date between yesterday and +30 days. */
export function parseAt(s, todayYmd) {
  const m = AT.exec(typeof s === "string" ? s : "");
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null; // 2026-02-30 etc.
  const ymd = ymdNum(y, mo, d);
  if (ymd < addDaysYmd(todayYmd, -1) || ymd > addDaysYmd(todayYmd, 30)) return null;
  return { ymd, time: h * 60 + mi, value: s };
}

/**
 * Parse a location.hash. Returns { from, to, at, rejected: [names of parts that were ignored] }.
 * Unknown keys are ignored. Nothing here is ever evaluated or used as a URL.
 */
export function parseFragment(hash, todayYmd) {
  const out = { from: null, to: null, at: null, rejected: [] };
  let h = String(hash || "");
  if (h.startsWith("#")) h = h.slice(1);
  if (!h) return out;
  if (h.length > MAX_FRAGMENT) { out.rejected.push("all"); return out; }
  let p;
  try { p = new URLSearchParams(h); } catch { out.rejected.push("all"); return out; }
  for (const k of ["from", "to"]) {
    if (!p.has(k)) continue;
    out[k] = parsePlace(p.get(k));
    if (!out[k]) out.rejected.push(k);
  }
  if (p.has("at")) {
    out.at = parseAt(p.get("at"), todayYmd);
    if (!out.at) out.rejected.push("at");
  }
  return out;
}

export function buildFragment({ from, to, at }) {
  const parts = [];
  if (from) parts.push("from=" + encodePlace(from));
  if (to) parts.push("to=" + encodePlace(to));
  if (at && AT.test(at)) parts.push("at=" + at);
  return parts.join("&");
}
