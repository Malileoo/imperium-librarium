"use strict";
// Panelin sunucu adreslerini tarayıcıda karşılar; kitaplar yalnızca bu cihazda (IndexedDB) durur.
importScripts("db.js");

const BASE = new URL("./", location.href).pathname;
const CSP = "default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; sandbox allow-same-origin";
const TYPES = { xhtml: "application/xhtml+xml", xml: "application/xhtml+xml", html: "text/html", htm: "text/html",
  css: "text/css", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp",
  svg: "image/svg+xml", ttf: "font/ttf", otf: "font/otf", woff: "font/woff", woff2: "font/woff2" };
const SHELL = ["./", "index.html", "style.css", "app.js", "web.js", "db.js", "cinzel.ttf"];

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open("kabuk").then((c) => c.addAll(SHELL)));
});
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

const json = (data) => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
const missing = () => new Response("Bulunamadı", { status: 404 });

async function entry(id, name) {
  const book = await db.get("books", id);
  const file = await db.get("files", id);
  const info = book && file && book.entries[name];
  if (!info) return missing();
  const ext = name.split(".").pop().toLowerCase();
  return new Response(await readEntry(file, info), { headers: {
    "Content-Type": TYPES[ext] || "application/octet-stream",
    "Content-Security-Policy": CSP, "X-Content-Type-Options": "nosniff" } });
}

async function api(request, path) {
  const [first, second, ...rest] = path.split("/");
  if (path === "api/library") {
    const books = await db.all("books");
    books.sort((a, b) => a.info.file.localeCompare(b.info.file, "tr", { numeric: true }));
    return json(books.map((b) => b.info));
  }
  if (path === "api/state" && request.method === "POST") {
    const { id, ...patch } = await request.json();
    await db.merge("state", id, patch);
    return json({ ok: true });
  }
  if (path === "api/state") return json(Object.fromEntries(await db.entries("state")));
  if (path === "api/phone") return json({ url: null });
  if (first === "api" && second === "book") {
    const book = await db.get("books", rest[0]);
    return book ? json(book.detail) : missing();
  }
  if (first === "cover") {
    const book = await db.get("books", second);
    return book && book.info.cover ? entry(second, book.info.cover) : missing();
  }
  return entry(second, rest.join("/")); // book/<id>/<yol>
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || !url.pathname.startsWith(BASE)) return;
  const path = decodeURIComponent(url.pathname.slice(BASE.length));
  if (/^(api|cover|book)\//.test(path)) return e.respondWith(api(e.request, path));
  // Uygulama dosyaları: önce ağ, çevrimdışıysa önbellek
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open("kabuk").then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
