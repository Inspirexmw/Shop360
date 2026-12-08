// Shop360 service worker. Cache names are versioned so a deploy replaces every cached file.
//   - Navigations (HTML): network first, cached "/" when offline.
//   - /_next/static/* and /legacy/<build>/* (content-hashed or build-keyed): cache first.
//   - Other /_next/* and all /api/* requests: never cached (business data and build files).
//   - Other same-origin files (/vendor, /icons, manifest): network first, cached copy when offline.
const CACHE = "shop360-shell-v6";
const SHELL = ["/", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/icon.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

function store(request, response) {
  if (response && response.ok) {
    const copy = response.clone();
    caches.open(CACHE).then((cache) => cache.put(request, copy));
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Sessions and business data always go to the network.
  if (url.pathname.startsWith("/api/")) return;
  // Other Next.js internals (dev, RSC payloads) are not cached.
  if (url.pathname.startsWith("/_next/") && !url.pathname.startsWith("/_next/static/")) return;

  // /legacy/<build>/<file> is keyed by build id, so a cached copy never goes stale.
  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/legacy/")) {
    event.respondWith(
      caches.match(request).then((cached) => cached || fetch(request).then((response) => store(request, response))),
    );
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) store("/", response.clone());
          return response;
        })
        .catch(() => caches.match("/")),
    );
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => store(request, response))
      .catch(() => caches.match(request)),
  );
});
