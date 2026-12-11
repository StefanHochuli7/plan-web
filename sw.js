// Plan für Windows: Service Worker nur, damit Edge die Seite als App installieren kann.
// Er speichert nichts zwischen: jede Anfrage geht ans Netz, so ist immer die neueste Fassung aktiv.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
