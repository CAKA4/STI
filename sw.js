/* Street Tree Inventory — offline service worker.
   © 2026 Chris Gynan. All rights reserved. Proprietary — no license granted.
   Caches the app shell + map libraries so the app opens with no signal after the first
   online visit. Bump CACHE when you change index.html so devices pick up the new build. */
const CACHE = "st-treecard-v304";
const DWG_CACHE = "st-dwg-libredwg-0.9.7";
const SHELL = ["./", "./index.html", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png"];
/* The user guide is cached but is deliberately NOT part of the shell. addAll() is
   all-or-nothing: a deployment that has not got the PDF in it yet would fail the
   whole install and leave the crew with no offline app at all, over a document.
   It is added the same tolerant way the map libraries are. */
const EXTRA = ["./Street-Tree-user-guide.pdf"];
// Map libraries (cross-origin). Cached so the map shell works offline after one online load.
// (Imagery tiles are NOT cached here — those still need a connection.)
const LIBS = [
  "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css",
  "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js",
  "https://unpkg.com/shpjs@4.0.4/dist/shp.min.js"
];

self.addEventListener("install", e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(SHELL).then(() => Promise.all(LIBS.concat(EXTRA).map(u => c.add(u).catch(() => {})))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== DWG_CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // The DWG reader (LibreDWG, ~8 MB, exact version): fetched the first time a DWG is
  // opened, then kept in its own cache that survives app updates — so it is downloaded
  // once, and DWGs open offline after that.
  // v304: the GeoPackage writer (sql.js 1.13.0, pinned) is kept the same way, so Export for
  // ArcGIS works offline after its first use.
  if (url.hostname === "cdn.jsdelivr.net" && (url.pathname.indexOf("/npm/@mlightcad/libredwg-web@") === 0 || url.pathname.indexOf("/npm/sql.js@1.13.0/") === 0)) {
    e.respondWith(
      caches.open(DWG_CACHE).then(c => c.match(req).then(r => r || fetch(req).then(res => {
        if (res && res.ok) c.put(req, res.clone());
        return res;
      })))
    );
    return;
  }

  // Map libraries from the CDNs: cache-first, and cached on first fetch.
  if (url.hostname === "cdnjs.cloudflare.com" || url.hostname === "unpkg.com") {
    e.respondWith(
      caches.match(req).then(r => r || fetch(req).then(res => {
        if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
        return res;
      }).catch(() => caches.match(req)))
    );
    return;
  }

  // Never cache the geocoder or the Apps Script backend — both must be live or fail fast
  // so the app knows to queue the record on the phone.
  if (url.hostname === "nominatim.openstreetmap.org" || url.hostname === "script.google.com") return;

  // Beyond here, only our own same-origin GETs. Cross-origin (map tiles) passes through.
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    // Network-first for the page: fresh when online, cached copy when offline.
    e.respondWith(
      fetch(req).then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put("./index.html", copy));
        return res;
      }).catch(() => caches.match("./index.html").then(r => r || caches.match("./")))
    );
    return;
  }

  e.respondWith(caches.match(req).then(r => r || fetch(req)));
});
