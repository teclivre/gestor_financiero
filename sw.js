// Service Worker — NexoFinance Fase 3 (Offline-First)
// Estratégia:
//   - Assets estáticos (shell): Cache-first (app abre instantaneamente offline)
//   - API: Network-first com fallback para cache (dados frescos quando online)
//   - Fila de sincronização offline é gerenciada pelo app (IndexedDB + evento online)

const CACHE_NAME = "nexofinance-v3";
const ASSETS = [
  "/",
  "/manifest.json",
  "/static/css/style.css",
  "/static/js/app.js",
  "/static/icons/favicon.svg",
  "/static/icons/icon-192.svg",
  "/static/icons/icon-512.svg",
];

// =========================================================================
// Install: coloca assets estáticos em cache
// =========================================================================
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS).catch((err) => {
        console.warn("Alguns assets não foram cacheados:", err);
      });
    })
  );
  self.skipWaiting();
});

// =========================================================================
// Activate: remove caches antigos e assume controle da página
// =========================================================================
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

// =========================================================================
// Fetch: estratégia por tipo de requisição
// =========================================================================
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // 1. API: Network-first com fallback para cache
  if (url.pathname.startsWith("/api/")) {
    event.respondWith(
      fetch(request)
        .then((networkRes) => {
          // Clona e guarda no cache apenas GETs bem-sucedidos
          if (request.method === "GET" && networkRes.ok) {
            const clone = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return networkRes;
        })
        .catch(() => {
          // Sem rede: tenta servir do cache
          return caches.match(request).then((cached) => {
            if (cached) return cached;
            // Resposta offline genérica para POSTs/PUTs falhos
            return new Response(
              JSON.stringify({ error: "offline", message: "Sem conexão. Ação será sincronizada ao voltar online." }),
              { status: 503, headers: { "Content-Type": "application/json" } }
            );
          });
        })
    );
    return;
  }

  // 2. Assets estáticos: Cache-first
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((res) => {
        // Guarda no cache para próximas vezes (apenas GETs)
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return res;
      });
    })
  );
});

// =========================================================================
// Sincronização em background quando volta online (sync event)
// =========================================================================
self.addEventListener("sync", (event) => {
  if (event.tag === "sync-offline-tx") {
    event.waitUntil(
      // Notifica clientes para processar a fila offline
      self.clients.matchAll().then((clients) => {
        clients.forEach((client) => {
          client.postMessage({ type: "SYNC_ONLINE" });
        });
      })
    );
  }
});

// =========================================================================
// Mensagens do cliente (app)
// =========================================================================
self.addEventListener("message", (event) => {
  if (event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});
