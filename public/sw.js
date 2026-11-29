// AXIOM — PWA service worker (Wave 3, Phase I; ADR-28).
//
// OFFLINE POLICY (teacher-facing only):
//  * caches ONLY the signed-in teacher's own endpoints
//    (/api/my-timetable, /api/notifications) and static assets;
//  * never caches mutations (POST/PATCH/PUT/DELETE) — immutable demands
//    cannot be "edited" offline because the app simply never posts offline;
//  * never caches administrative endpoints (the admin overview carries the
//    full configuration snapshot — never stored client-side by this worker);
//  * network-first with a stale-cache fallback: when offline, the last
//    synchronized timetable is served with an "x-axiom-sw: stale" header so
//    the UI can show an honest offline/stale indicator;
//  * static build assets are cache-first (immutable, hashed filenames).
const TEACHER_CACHE_URLS = new Set([
  "/api/my-timetable",
  "/api/notifications",
]);
const CACHE_NAME = "axiom-v1";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return; // mutations are never cached
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // teacher's own data: network-first, stale fallback (honest indicator)
  if (TEACHER_CACHE_URLS.has(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const fresh = await fetch(req);
          if (fresh.ok) cache.put(req, fresh.clone());
          return fresh;
        } catch {
          const stale = await cache.match(req);
          if (stale) {
            const body = await stale.blob();
            return new Response(body, {
              status: 200,
              headers: { ...stale.headers, "x-axiom-sw": "stale" },
            });
          }
          return new Response(JSON.stringify({ error: { code: "OFFLINE" } }), {
            status: 503,
            headers: { "content-type": "application/json" },
          });
        }
      })(),
    );
    return;
  }

  // hashed build assets: cache-first
  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const hit = await cache.match(req);
        if (hit) return hit;
        const fresh = await fetch(req);
        if (fresh.ok) cache.put(req, fresh.clone());
        return fresh;
      })(),
    );
  }
});
