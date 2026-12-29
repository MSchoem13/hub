// Keeps the whole app on the phone, so it opens with no signal. A new version is fetched whole in the background, then takes over.
const CACHE = 'hub-f57558c24d20', FILES = ["./", "app.js", "caprasimo.woff2", "figtree.woff2", "github.js", "icon-180.png", "icon-192.png", "icon-512.png", "index.html", "manifest.webmanifest", "store.js", "style.css"];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('hub-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(async c => (await c.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreSearch: true })) ?? fetch(e.request)));
});
