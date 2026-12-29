// Service Worker básico — PWA da Fase 1
// Atualize CACHE_NAME sempre que fizer alterações nos assets estáticos.
const CACHE_NAME = "nexofinance-v1";
const ASSETS = [
  "/",
  "/manifest.json",
  "/static/css/style.css",
  "/static/js/app.js",
  "/static/icons/favicon.svg",
  "/static/icons/icon-192.svg",
  "/static/icons/icon-512.svg",
];

// Instala e coloca os assets em cache
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

// Ativa e remove caches antigos
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

// Estratégia: cache-first para assets estáticos, rede-first para a API
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // API: tenta rede primeiro, cai no cache se falhar
  if (url.pathname.startsWith("/api/")) {
    event.respondWith(
      fetch(request).catch(() => caches.match(request))
    );
    return;
  }

  // Assets estáticos: cache-first
  event.respondWith(
    caches.match(request).then((cached) => cached || fetch(request))
  );
});
