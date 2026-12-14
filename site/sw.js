// openo routo service worker: app + timetables offline, map tiles cached as you browse.
// Caches only same-origin files and OpenFreeMap (map styles, tiles, fonts, sprites). Nothing else.
const VERSION = "2026-12-14-205b4a8d";
const SHELL = "shell-" + VERSION;
const TILES = "tiles-v1";
const GUIDE = "guide-v1";
const FILES = [
  "./", "index.html", "css/app.css", "js/theme-init.js", "js/app.js", "js/router.js", "js/search.js",
  "js/html.js", "js/fragment.js", "js/fares.js",
  "vendor/maplibre-gl.js", "vendor/maplibre-gl.css", "data/transit.json", "data/places.json", "data/fares.json",
  "manifest.webmanifest", "icons/icon.svg", "icons/icon-192.png", "icons/icon-180.png", "llms.txt",
];
const MAX_TILES = 4000;

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith("shell-") && k !== SHELL) await caches.delete(k);
    await self.clients.claim();
  })());
});

async function trim(cacheName, max) {
  const c = await caches.open(cacheName);
  const keys = await c.keys();
  for (let i = 0; i < keys.length - max; i++) await c.delete(keys[i]);
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Map tiles, styles, fonts and sprites from OpenFreeMap: cache first.
  if (url.hostname.endsWith("openfreemap.org")) {
    e.respondWith((async () => {
      const c = await caches.open(TILES);
      const hit = await c.match(req);
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res.ok) { c.put(req, res.clone()); if (Math.random() < 0.02) trim(TILES, MAX_TILES); }
        return res;
      } catch (err) {
        return hit || Response.error();
      }
    })());
    return;
  }
  if (url.origin !== location.origin) return;

  // Guide pages: network first, fall back to cache.
  if (url.pathname.includes("/guide/")) {
    e.respondWith((async () => {
      const c = await caches.open(GUIDE);
      try { const res = await fetch(req); if (res.ok) c.put(req, res.clone()); return res; }
      catch { return (await c.match(req)) || Response.error(); }
    })());
    return;
  }

  // App shell + data: cache first (works offline), refresh in the background.
  e.respondWith((async () => {
    const c = await caches.open(SHELL);
    const hit = await c.match(req, { ignoreSearch: true });
    const net = fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }).catch(() => null);
    if (hit) { e.waitUntil(net); return hit; }
    return (await net) || (await c.match("index.html")) || Response.error();
  })());
});
