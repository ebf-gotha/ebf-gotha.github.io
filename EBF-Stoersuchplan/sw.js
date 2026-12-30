/* Offline-Speicher: App-Dateien zuerst aus dem Cache, daten.json immer zuerst aus dem Netz. */
const CACHE = 'ebf-stoersuche-v41';
const DATEIEN = ['./', 'index.html', 'styles.css', 'app.js', 'vordrucke.js', 'daten.json', 'manifest.webmanifest', 'icon.svg', 'fachschule-gotha-logo.jpg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(DATEIEN)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;

  if (url.pathname.endsWith('/daten.json')) {
    e.respondWith(fetch(e.request).then((antwort) => {
      const kopie = antwort.clone();
      if (antwort.ok) caches.open(CACHE).then((c) => c.put('daten.json', kopie));
      return antwort;
    }).catch(() => caches.match('daten.json')));
    return;
  }

  // PlÃ¤ne und Bilder: einmal angesehen, danach auch ohne Netz da
  if (url.pathname.includes('/plaene/')) {
    e.respondWith(caches.match(e.request).then((treffer) => treffer || fetch(e.request).then((antwort) => {
      if (antwort.ok) { const kopie = antwort.clone(); caches.open(CACHE).then((c) => c.put(e.request, kopie)); }
      return antwort;
    })));
    return;
  }

  // Fotos: zuerst aus dem Netz, damit ein ausgetauschtes Bild gleich erscheint; ohne Netz aus dem Speicher
  if (url.pathname.includes('/fotos/')) {
    e.respondWith(fetch(e.request).then((antwort) => {
      if (antwort.ok) { const kopie = antwort.clone(); caches.open(CACHE).then((c) => c.put(e.request, kopie)); }
      return antwort;
    }).catch(() => caches.match(e.request)));
    return;
  }

  // Seitenaufrufe mit ?raum=â€¦ auf die zwischengespeicherte index.html abbilden
  const schluessel = e.request.mode === 'navigate' && url.pathname.endsWith('/') ? 'index.html' : e.request;
  e.respondWith(caches.match(schluessel, { ignoreSearch: true }).then((treffer) => {
    const netz = fetch(e.request).then((antwort) => {
      if (antwort.ok && DATEIEN.some((d) => url.pathname.endsWith('/' + d.replace('./', '')))) {
        const kopie = antwort.clone();
        caches.open(CACHE).then((c) => c.put(e.request, kopie));
      }
      return antwort;
    }).catch(() => treffer);
    return treffer || netz;
  }));
});
