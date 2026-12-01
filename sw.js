// GitHub Actions dynamically replaces this placeholder with a unique version tag on every push
const CACHE_NAME = '__BUILD_VERSION__';

const PROTECTED_CACHES = new Set([
  CACHE_NAME,
  'sylva-permanent-license-v1',
  'transformers-cache'
]);

const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './manifest.json',
  './templates.js',
  './compromise.js',
  './sync-history.js',
  './favicon.png',
  './icon-192.png',
  './icon-512.png',
  './icon-512-maskable.png',
  './pinecone.png'
];

// 1. Install Event: Precache all core offline assets
self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      console.log('[Sylva SW] Caching App Shell:', CACHE_NAME);
      return cache.addAll(ASSETS_TO_CACHE);
    })
  );
});

// 2. Activate Event: Clean up stale caches while preserving license & AI model vaults
self.addEventListener('activate', (event) => {
  event.waitUntil(
    Promise.all([
      self.clients.claim(),
      caches.keys().then((cacheNames) =>
        Promise.all(
          cacheNames.map((cacheName) => {
            if (!PROTECTED_CACHES.has(cacheName)) {
              console.log('[Sylva SW] Deleting old cache:', cacheName);
              return caches.delete(cacheName);
            }
          })
        )
      )
    ])
  );
});

// 3. Fetch Event: True Stale-While-Revalidate for same-origin GET requests
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const reqUrl = new URL(event.request.url);
  if (reqUrl.origin !== self.location.origin) return;
  if (reqUrl.pathname === '/health') return;

  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(event.request, { ignoreSearch: true }).then((cachedResponse) => {
        const networkFetch = fetch(event.request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
              cache.put(event.request, networkResponse.clone());
            }
            return networkResponse;
          })
          .catch(() => cachedResponse);

        if (cachedResponse) {
          event.waitUntil(networkFetch);
          return cachedResponse;
        }
        return networkFetch;
      })
    )
  );
});