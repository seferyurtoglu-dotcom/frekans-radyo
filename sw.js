// Keeps the app itself available offline. Station data is cached by js/app.js; streams always come from the network.
const CACHE = "frekans-v6";
const SHELL = ["./", "app.css", "js/theme.js", "js/app.js", "js/data.js", "js/sources.js", "js/player.js", "js/nowplaying.js", "js/recorder.js", "manifest.webmanifest", "icon.svg", "mark.svg", "icon-192.png", "icon-512.png",
  ...["inter", "space-grotesk", "jetbrains-mono"].flatMap(f => [`fonts/${f}-latin.woff2`, `fonts/${f}-latin-ext.woff2`])];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE && k !== "frekans-data").map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// Network first so updates arrive at once, but a slow connection gets the saved copy after three seconds.
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  const saved = () => caches.match(e.request, { ignoreSearch: true });
  // "no-cache" asks the server whether the file changed, so a refresh really shows the newest version.
  const net = fetch(e.request, { cache: "no-cache" }).then(async r => { if (r.ok && r.status === 200) await (await caches.open(CACHE)).put(e.request, r.clone()); return r; });
  e.waitUntil(net.catch(() => {}));
  e.respondWith(Promise.race([net, new Promise(ok => setTimeout(ok, 3000))]).catch(() => {}).then(async r => r || await saved() || net));
});
