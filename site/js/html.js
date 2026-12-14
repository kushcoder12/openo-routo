// openo routo — the ONLY place that writes HTML into the page (see scripts/lint_html.mjs).
// Everything interpolated into html`…` is escaped unless it is itself a SafeHtml built by html`…`.
// Pure module: also imported by Node tests.

export class SafeHtml {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" };
export const esc = (s) => String(s ?? "").replace(/[&<>"'`]/g, (c) => ESC[c]);

function part(v) {
  if (v == null || v === false) return "";
  if (v instanceof SafeHtml) return v.s;
  if (Array.isArray(v)) return v.map(part).join("");
  return esc(v);
}

/** Tagged template: html`<b>${name}</b>` escapes name. Nested html`` and arrays of them stay as HTML. */
export function html(strings, ...vals) {
  let out = strings[0];
  for (let i = 0; i < vals.length; i++) out += part(vals[i]) + strings[i + 1];
  return new SafeHtml(out);
}

/** Join SafeHtml pieces with a SafeHtml (or escaped string) separator. */
export const join = (items, sep = "") => new SafeHtml(items.filter((x) => x != null && x !== "" && x !== false).map(part).join(part(sep)));

const COLOR = /^#[0-9A-Fa-f]{6}$/;
export const safeColor = (c, fallback = "#666666") => (COLOR.test(c) ? c : fallback);

/**
 * Put SafeHtml into an element. Colours cannot go in style="" (the CSP forbids inline styles), so
 * templates write data-bg / data-fg / data-line and they are applied here via CSSOM after checking
 * they are plain #RRGGBB colours (or a known CSS variable).
 */
export function setHTML(el, safe) {
  if (!(safe instanceof SafeHtml)) throw new TypeError("setHTML needs SafeHtml from html``");
  el.innerHTML = safe.s;
  for (const n of el.querySelectorAll("[data-bg],[data-fg],[data-line]")) {
    if (n.dataset.bg) n.style.background = safeColor(n.dataset.bg);
    if (n.dataset.fg) n.style.color = safeColor(n.dataset.fg, "#ffffff");
    if (n.dataset.line) n.style.setProperty("--line", /^var\(--(walk|accent)\)$/.test(n.dataset.line) ? n.dataset.line : safeColor(n.dataset.line));
  }
}

// ------------------------------------------------------------ outbound links
// Hosts the app may link to. Subdomains of a listed host are allowed (maps.google.com…).
export const LINK_HOSTS = [
  "kushcoder12.github.io", "github.com",
  "google.com", "maps.google.com", "maps.apple.com",
  "openstreetmap.org", "openfreemap.org", "maplibre.org",
  "city.kyoto.lg.jp", "kyotobus.jp", "odpt.org",
];

/** Returns the URL string if it is https: and on the allowlist, else null. */
export function safeHref(u) {
  let url;
  try { url = new URL(String(u)); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const h = url.hostname.toLowerCase();
  const ok = LINK_HOSTS.some((d) => h === d || h.endsWith("." + d));
  return ok ? url.href : null;
}

/** <a> to an allowlisted https URL, opened in a new tab without referrer; "" if not allowed. */
export function extLink(href, label, cls = "lnk") {
  const h = safeHref(href);
  if (!h) return "";
  return html`<a class="${cls}" target="_blank" rel="noopener noreferrer" href="${h}">${label}</a>`;
}

// ------------------------------------------------------------ untrusted labels
// C0/C1 controls, bidi embeddings/overrides/isolates, zero-width and BOM characters.
const BAD_CHARS = /[\u0000-\u001F\u007F-\u009F؜​-‏‪-‮⁠-⁩﻿]/g;
const URLISH = /\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S*/gi;

/**
 * Clean a label from a URL fragment, OSM, GTFS or any other untrusted source: remove control and
 * bidi characters and URLs, collapse whitespace, cap at `max` characters (default 80).
 */
export function sanitizeLabel(s, max = 80) {
  let t = String(s ?? "").normalize("NFC").replace(BAD_CHARS, "").replace(URLISH, "").replace(/\s+/g, " ").trim();
  const cps = [...t];
  if (cps.length > max) t = cps.slice(0, max - 1).join("").trimEnd() + "…";
  return t;
}

/** Remove control and bidi characters from longer text (e.g. "Copy for AI chat") without capping it. */
export const stripControls = (s) => String(s ?? "").replace(BAD_CHARS, "");
