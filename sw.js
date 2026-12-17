/* Guarda la app en el equipo. Si cambias archivos, sube el número de versión. */
const V = 'insp-v2.4';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'docs.js', 'dbx.js', 'admin.js', 'xlsx.full.min.js', 'jszip.min.js', 'jspdf.umd.min.js', 'jspdf.plugin.autotable.min.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== V).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request)));
});
