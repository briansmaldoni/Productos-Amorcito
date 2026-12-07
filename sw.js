var CACHE_NAME = 'presupuesto-amorcito-v10';
var CODE_ASSETS = [
  './index.html',
  './styles.css',
  './calc.js',
  './app.js',
  './manifest.json'
];
var STATIC_ASSETS = [
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png'
];
var SHELL_ASSETS = CODE_ASSETS.concat(STATIC_ASSETS);
var FONT_ASSETS = [
  './fonts/plus-jakarta-sans-latin-wght-normal.woff2',
  './fonts/lora-latin-600-normal.woff2'
];
var refreshInFlight = null;

function isCacheableResponse(res) {
  return Boolean(res && res.status === 200 && res.type === 'basic' && !res.redirected);
}

function refreshCodeShell() {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = Promise.all(
    CODE_ASSETS.map(function (assetUrl) {
      return fetch(new Request(assetUrl, { cache: 'no-cache' })).then(function (res) {
        if (!isCacheableResponse(res)) {
          throw new Error('Asset response not cacheable: ' + assetUrl);
        }
        return res.blob().then(function (blob) {
          return {
            url: assetUrl,
            blob: blob,
            status: res.status,
            statusText: res.statusText,
            headers: res.headers
          };
        });
      });
    })
  ).then(function (items) {
    return caches.open(CACHE_NAME).then(function (cache) {
      var puts = items.map(function (item) {
        var response = new Response(item.blob, {
          status: item.status,
          statusText: item.statusText,
          headers: item.headers
        });
        var ops = [cache.put(item.url, response.clone())];
        if (item.url === './index.html') {
          ops.push(cache.put('./', response));
        }
        return Promise.all(ops);
      });
      return Promise.all(puts);
    });
  }).then(function () {
    refreshInFlight = null;
  }).catch(function () {
    refreshInFlight = null;
  });

  return refreshInFlight;
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      var freshShell = SHELL_ASSETS.map(function (u) {
        return new Request(u, { cache: 'reload' });
      });
      return cache.addAll(freshShell).then(function () {
        return cache.match('./index.html').then(function (idx) {
          return idx ? cache.put('./', idx.clone()) : null;
        });
      }).then(function () {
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
        keys.filter(function (k) {
          return k.indexOf('presupuesto-amorcito-') === 0 && k !== CACHE_NAME;
        }).map(function (k) {
          return caches.delete(k);
        })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('message', function (event) {
  if (event.data && event.data.type === 'REFRESH_SHELL') {
    event.waitUntil(refreshCodeShell());
  }
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;

  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf('.well-known/assetlinks.json') !== -1) return;

  event.respondWith(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.match(req, { ignoreSearch: true }).then(function (cached) {
        if (cached) return cached;

        return fetch(req).then(function (networkRes) {
          if (isCacheableResponse(networkRes)) {
            cache.put(req, networkRes.clone());
          }
          return networkRes;
        }).catch(function () {
          if (req.mode === 'navigate') {
            return cache.match('./index.html').then(function (homeCached) {
              return homeCached || Response.error();
            });
          }
          return Response.error();
        });
      });
    })
  );
});
