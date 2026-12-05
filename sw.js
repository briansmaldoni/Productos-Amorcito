var CACHE_NAME = 'presupuesto-amorcito-v9';
var SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './calc.js',
  './app.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png'
];
var FONT_ASSETS = [
  './fonts/plus-jakarta-sans-latin-wght-normal.woff2',
  './fonts/lora-latin-600-normal.woff2'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      var freshShell = SHELL_ASSETS.map(function (u) {
        return new Request(u, { cache: 'reload' });
      });
      return cache.addAll(freshShell).then(function () {
        return Promise.allSettled(
          FONT_ASSETS.map(function (f) {
            return cache.add(new Request(f, { cache: 'reload' }));
          })
        );
      });
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.filter(function (k) { return k !== CACHE_NAME; })
          .map(function (k) { return caches.delete(k); })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;

  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf('.well-known/assetlinks.json') !== -1) return;

  // Cache-First para tipografias e iconos inmutables (evita FOUT en movil)
  if (/\.(woff2|png|ico)$/i.test(url.pathname)) {
    event.respondWith(
      caches.match(req, { ignoreSearch: true }).then(function (cached) {
        if (cached) return cached;
        return fetch(req).then(function (networkRes) {
          if (networkRes && networkRes.status === 200 && networkRes.type === 'basic') {
            var copy = networkRes.clone();
            caches.open(CACHE_NAME).then(function (cache) {
              cache.put(req, copy);
            });
          }
          return networkRes;
        }).catch(function () {
          return Response.error();
        });
      })
    );
    return;
  }

  // Network-First para HTML, CSS y JS
  event.respondWith(
    fetch(req).then(function (networkRes) {
      if (networkRes && networkRes.status === 200 && networkRes.type === 'basic') {
        var copy = networkRes.clone();
        caches.open(CACHE_NAME).then(function (cache) {
          cache.put(req, copy);
        });
      }
      return networkRes;
    }).catch(function () {
      return caches.match(req, { ignoreSearch: true }).then(function (cached) {
        if (cached) return cached;
        if (req.mode === 'navigate') {
          return caches.match('./index.html').then(function (homeCached) {
            return homeCached || Response.error();
          });
        }
        return Response.error();
      });
    })
  );
});
