// 離線快取：只放程式，不放圖面。VERSION 由「python -m preprocess.release_app」依檔案內容產生。
const VERSION = 'fc5aea0305';
const FILES = ["./", "app.css", "app.webmanifest", "checklist.json", "icons/180.png", "icons/192.png", "icons/512.png", "js/backup.js", "js/db.js", "js/inspect.js", "js/main.js", "js/pack.js", "js/records.js", "js/sync.js", "js/viewer.js"];
const NAME = 'app-' + VERSION;

self.addEventListener('install', e => e.waitUntil(caches.open(NAME).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('app-') && k !== NAME).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('message', e => { if (e.data === 'update') self.skipWaiting(); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(caches.open(NAME).then(c => c.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreSearch: true })).then(r => r || fetch(e.request)));
});
