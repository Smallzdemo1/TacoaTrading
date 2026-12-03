/* Tacoa Admin service worker: installable app shell and push alerts.
   Registered with scope "/admin", so it never touches the public website. */
'use strict';

var CACHE = 'tacoa-admin-v2';
var SHELL = ['/admin.html', '/admin-guide.html', '/css/admin.css', '/js/admin.js', '/js/admin-help.js', '/js/supabase-config.js',
  '/assets/icons/icon-192.png', '/assets/logo/favicon.svg'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf('tacoa-admin-') === 0 && k !== CACHE; })
      .map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

// Network first so updates show straight away; the cached copy is only used offline.
// Data requests (Supabase) are cross-origin and never cached.
self.addEventListener('fetch', function (e) {
  var req = e.request;
  var url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  var path = url.pathname;
  var shell = path === '/admin.html' || path === '/admin' || SHELL.indexOf(path) > -1;
  if (!shell) return;
  e.respondWith(fetch(req).then(function (res) {
    if (res.ok) {
      var copy = res.clone();
      caches.open(CACHE).then(function (c) { c.put(path === '/admin' ? '/admin.html' : path, copy); });
    }
    return res;
  }).catch(function () {
    return caches.match(path === '/admin' ? '/admin.html' : path);
  }));
});

self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data && e.data.text() }; }
  var title = d.title || 'Tacoa Admin';
  e.waitUntil(Promise.all([
    self.registration.showNotification(title, {
      body: d.body || 'You have a new enquiry.',
      icon: '/assets/icons/icon-192.png',
      badge: '/assets/icons/badge-96.png',
      tag: d.tag || 'tacoa',
      renotify: true,
      data: { url: d.url || 'admin.html#leads' }
    }),
    // App icon badge (installed app on Android, Windows, macOS and iOS)
    self.navigator && self.navigator.setAppBadge ? self.navigator.setAppBadge().catch(function () {}) : null,
    // Tell any open admin window to refresh its enquiry count
    self.clients.matchAll({ type: 'window' }).then(function (list) {
      list.forEach(function (c) { c.postMessage({ type: 'new-lead' }); });
    })
  ]));
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var target = new URL((e.notification.data && e.notification.data.url) || 'admin.html#leads', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (new URL(c.url).pathname.indexOf('/admin') === 0) {
        return c.focus().then(function (fc) { return fc.navigate ? fc.navigate(target) : fc; });
      }
    }
    return self.clients.openWindow(target);
  }));
});
