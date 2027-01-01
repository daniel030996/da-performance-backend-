/* Ask Toby offline shell. API and health stay network-only so lookups never go stale. */
const CACHE = 'asktoby-shell-v5';

function isApi(url) {
  return url.pathname === '/health' || url.pathname.indexOf('/api/') === 0;
}

function isHashedAsset(url) {
  return url.pathname.indexOf('/assets/') === 0;
}

function isData(url) {
  return url.pathname.indexOf('/data/') === 0;
}

function isShellJson(url) {
  return url.pathname === '/catalog.json'
    || url.pathname === '/trims.json'
    || url.pathname === '/safety.json'
    || url.pathname === '/legacy-faults.json'
    || url.pathname.indexOf('/obd/') === 0;
}

function isHtml(request, url) {
  if (request.mode === 'navigate') return true;
  const accept = request.headers.get('accept') || '';
  if (accept.indexOf('text/html') >= 0) return true;
  return url.pathname === '/' || /\.html$/.test(url.pathname);
}

function cacheFirst(request, ignoreSearch) {
  return caches.open(CACHE).then(function (cache) {
    return cache.match(request).then(function (hit) {
      if (hit) return hit;
      return fetchAndStore(cache, request).catch(function () {
        if (!ignoreSearch) return Promise.reject();
        return cache.match(request, { ignoreSearch: true }).then(function (loose) {
          if (loose) return loose;
          return Promise.reject();
        });
      });
    });
  });
}

function fetchAndStore(cache, request) {
  return fetch(request).then(function (res) {
    if (res && res.ok) cache.put(request, res.clone());
    return res;
  });
}

function staleWhileRevalidate(request) {
  return caches.open(CACHE).then(function (cache) {
    return cache.match(request).then(function (hit) {
      const refresh = fetch(request).then(function (res) {
        if (res && res.ok) cache.put(request, res.clone());
        return res;
      }).catch(function () { return hit; });
      return hit || refresh;
    });
  });
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return cache.addAll([
        '/',
        '/site.webmanifest',
        '/asktoby-badge.png',
        '/asktoby-badge-header.png?v=h126',
        '/catalog.json',
        '/trims.json',
        '/safety.json',
        '/legacy-faults.json'
      ]).catch(function () {});
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (key) { return key !== CACHE; }).map(function (key) {
        return caches.delete(key);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  const request = event.request;
  if (request.method !== 'GET') return;
  let url;
  try { url = new URL(request.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;
  if (isApi(url)) {
    event.respondWith(fetch(request));
    return;
  }
  if (url.pathname === '/asktoby-badge.png' || url.pathname === '/asktoby-badge-header.png') {
    event.respondWith(cacheFirst(request, true));
    return;
  }
  if (isHashedAsset(url) || isShellJson(url)) {
    event.respondWith(cacheFirst(request, true));
    return;
  }
  if (isData(url)) {
    event.respondWith(staleWhileRevalidate(request));
    return;
  }
  if (isHtml(request, url)) {
    event.respondWith(
      fetch(request).then(function (res) {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(function (cache) { cache.put(request, copy); });
        }
        return res;
      }).catch(function () {
        return caches.open(CACHE).then(function (cache) {
          return cache.match(request).then(function (hit) {
            return hit || cache.match('/');
          });
        });
      })
    );
  }
});
