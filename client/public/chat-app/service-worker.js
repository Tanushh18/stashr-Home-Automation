/* Stashr Chat-only PWA worker. Scoped to /chat-app/; never caches API traffic or user conversations. */
const VERSION = "stashr-chat-v1";
const SHELL = VERSION + "-shell";
const ASSETS = VERSION + "-assets";
const APP_URL = "/chat-app/";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL)
      .then((cache) => cache.addAll([APP_URL, "/chat-app.webmanifest"]).catch(() => undefined))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith("stashr-chat-") && key !== SHELL && key !== ASSETS).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate" && url.pathname.startsWith("/chat-app")) {
    event.respondWith(
      fetch(request).then((response) => {
        if (response.ok) caches.open(SHELL).then((cache) => cache.put(APP_URL, response.clone()));
        return response;
      }).catch(async () => (await caches.open(SHELL)).match(APP_URL) || Response.error())
    );
    return;
  }

  // Cache only built static assets. API requests and chat data are never cached.
  if (url.pathname.startsWith("/assets/") || /\\.(?:css|js|woff2?|png|svg|webp|ico)$/.test(url.pathname)) {
    event.respondWith(
      caches.open(ASSETS).then(async (cache) => {
        const cached = await cache.match(request);
        const fresh = fetch(request).then((response) => {
          if (response.ok && response.type === "basic") cache.put(request, response.clone());
          return response;
        }).catch(() => cached);
        return cached || fresh;
      })
    );
  }
});
