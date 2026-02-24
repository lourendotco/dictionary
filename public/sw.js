const CACHE_NAME = 'vite-pwa-prototype-v1';

self.addEventListener("install", () => {
  self.skipWaiting();
  console.log("[SW] Installed");
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)),
      );
      await self.clients.claim();
      console.log("[SW] Activated");
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;

  // Only cache GET requests
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // DEV GUARDS
  if (
    url.hostname === "localhost" ||
    url.protocol === "chrome-extension:" ||
    url.pathname.includes("/@vite") ||
    url.pathname.includes("/__vite_ping")
  ) {
    return;
  }

  

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const networkResponse = await fetch(request);
        if (networkResponse.ok) {
          cache.put(request, networkResponse.clone());
        }
        return networkResponse;
      } catch (err) {
        const cachedResponse = await cache.match(request);
        if (cachedResponse) return cachedResponse;

        throw err;
      }
    })(),
  );
});

self.addEventListener("message", (event) => {
  const msg = event.data;

  if (!msg || typeof msg !== "object") return;

  if (msg.type === "DELETE_CACHE") {
    event.waitUntil(
      (async () => {
        await caches.delete(CACHE_NAME);

        if (event.source?.postMessage) {
          event.source.postMessage({ type: "DELETE_CACHE_DONE" });
        }
      })(),
    );
  }
});
