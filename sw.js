// Offline support: keeps a copy of the app on the device so it opens and plays without internet.
// - The page: network first (updates arrive whenever online), the saved copy when offline.
// - Map data, coins, icons, fonts: the saved copy right away, refreshed in the background.
// - Recorded reading clips: saved once; the page asks for its voice's whole set to be saved ahead of time.
// - Google voice lines (/api/tts): saved as they are heard, so heard lines work offline (the rest use the device voice).
// - Progress (GET /api/db): network first, the last good copy when offline. Logging in or out clears that copy.
// Writes (PUT /api/db) are never touched here; the page keeps unsent answers until it is back online.
const V = "v1";
const SHELL = `hgt-shell-${V}`, AUDIO = "hgt-audio-1", TTS = "hgt-tts-1", API = "hgt-api-1";
const KEEP = [SHELL, AUDIO, TTS, API];
const TTS_MAX = 400;
const SETS = new Set(["warm", "bright"]);
const PRECACHE = ["/", "/manifest.webmanifest", "/data/states.json", "/data/world.json", "/data/reading.json",
  "/coins/p.png", "/coins/n.png", "/coins/d.png", "/coins/q.png", "/icons/apple-touch-icon.png", "/icons/favicon-32.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => Promise.all(PRECACHE.map((u) => fetch(u).then((r) => (good(r) ? c.put(u, r) : null)).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("hgt-") && !KEEP.includes(k)).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// Only real pages and files: never a redirect to /login or an error.
const good = (r) => r && r.ok && !r.redirected && r.type !== "opaqueredirect";

self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (url.origin === location.origin && (url.pathname === "/api/login" || url.pathname === "/api/logout")) {
    e.respondWith(fetch(req).then((r) => caches.delete(API).then(() => r)));
    return;
  }
  if (req.method !== "GET") return;
  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com") { e.respondWith(fresh(req, SHELL)); return; }
  if (url.origin !== location.origin) return;
  const p = url.pathname;
  if (req.mode === "navigate") { e.respondWith(page(req)); return; }
  if (p === "/api/db") { e.respondWith(data(req)); return; }
  if (p === "/api/tts") { e.respondWith(once(req, TTS, TTS_MAX)); return; }
  if (p.startsWith("/audio/") && p.endsWith(".mp3")) { e.respondWith(once(req, AUDIO)); return; }
  if (p.startsWith("/data/") || p.startsWith("/coins/") || p.startsWith("/icons/") || p.startsWith("/audio/") || p === "/manifest.webmanifest") e.respondWith(fresh(req, SHELL));
});

// The page itself: the network if it answers within 4 seconds, else the saved copy.
async function page(req) {
  const c = await caches.open(SHELL), saved = () => c.match("/");
  const net = fetch(req).then(async (r) => {
    if (good(r) && new URL(r.url).pathname === "/") await c.put("/", r.clone());
    return r;
  });
  const quick = await Promise.race([net.catch(() => null), new Promise((ok) => setTimeout(() => ok("slow"), 4000))]);
  if (quick && quick !== "slow") return quick;
  const s = await saved();
  if (s) return s;
  return net.catch(() => new Response("<p style='font:20px system-ui;padding:40px;text-align:center'>No internet. Open the app once while online, then it works offline. 📡</p>", { headers: { "content-type": "text/html" } }));
}
// Progress: the network, else the last good copy.
async function data(req) {
  const c = await caches.open(API);
  try {
    const r = await fetch(req);
    if (r.ok) await c.put("/api/db", r.clone());
    else if (r.status === 401) await c.delete("/api/db");
    return r;
  } catch {
    return (await c.match("/api/db")) || Response.error();
  }
}
// Files that rarely change: the saved copy right away, refreshed in the background.
async function fresh(req, name) {
  const c = await caches.open(name), hit = await c.match(req);
  const net = fetch(req).then(async (r) => { if (good(r) || r.type === "opaque") await c.put(req, r.clone()); return r; });
  if (hit) { net.catch(() => {}); return hit; }
  return net.catch(() => Response.error());
}
// Files that never change once made (clips, voice lines): saved the first time.
async function once(req, name, max) {
  const c = await caches.open(name), hit = await c.match(req);
  if (hit) return hit;
  try {
    const r = await fetch(req);
    if (good(r)) {
      await c.put(req, r.clone());
      if (max) c.keys().then((ks) => Promise.all(ks.slice(0, Math.max(0, ks.length - max)).map((k) => c.delete(k))));
    }
    return r;
  } catch {
    return Response.error();
  }
}

// The page asks for its reading voice to be saved ahead of time: { type: "cache-audio", set: "warm" }.
self.addEventListener("message", (e) => {
  const m = e.data || {};
  if (m.type === "cache-audio" && SETS.has(m.set)) e.waitUntil(cacheSet(m.set));
});
async function cacheSet(set) {
  const c = await caches.open(AUDIO);
  let ids;
  try { const r = await fetch(`/audio/${set}/index.json`, { cache: "no-store" }); if (!good(r)) return; ids = await r.json(); } catch { return; }
  const todo = [];
  for (const id of ids) if (/^[a-z0-9-]+$/.test(id) && !(await c.match(`/audio/${set}/${id}.mp3`))) todo.push(`/audio/${set}/${id}.mp3`);
  const work = async () => { for (let u; (u = todo.shift());) { try { const r = await fetch(u); if (good(r)) await c.put(u, r); } catch { return; } } };
  await Promise.all([work(), work(), work(), work()]);
}
