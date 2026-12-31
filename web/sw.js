"use strict";
// Panelin sunucu adreslerini tarayıcıda karşılar; açılan ve eklenen kitaplar bu cihazda (IndexedDB) durur.
importScripts("db.js");

const BASE = new URL("./", location.href).pathname;
const CSP = "default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; sandbox allow-same-origin";
const TYPES = { xhtml: "application/xhtml+xml", xml: "application/xhtml+xml", html: "text/html", htm: "text/html",
  css: "text/css", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp",
  svg: "image/svg+xml", ttf: "font/ttf", otf: "font/otf", woff: "font/woff", woff2: "font/woff2" };
const SHELL = ["./", "index.html", "style.css", "app.js", "web.js", "db.js", "depo.js", "cinzel.ttf"];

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

// Alıntılar ve günlük sayfa sayıları okuma kayıtlarıyla aynı depoda, kitap kimliği olamayacak bir adla durur
const JOURNAL = "#defter";
const merge = (id, patch) => db.update("state", id, (old) => Object.assign(old || {}, patch));
const changeJournal = (change) => db.update("state", JOURNAL, (old) => {
  const journal = { days: {}, quotes: [], ...old };
  change(journal);
  return journal;
});
const addQuotes = (journal, quotes) => {
  const known = new Set(journal.quotes.map((q) => q.id));
  journal.quotes.push(...quotes.filter((q) => !known.has(q.id)));
};

async function post(path, data) {
  if (path === "api/state") {
    const { id, ...patch } = data;
    await merge(id, patch);
  } else if (path === "api/journal") {
    await changeJournal((j) => {
      if (data.quote) addQuotes(j, [data.quote]);
      else if (data.remove) j.quotes = j.quotes.filter((q) => q.id !== data.remove);
      else j.days[data.day] = (j.days[data.day] || 0) + data.pages;
    });
  } else if (path === "api/import") { // app.js dosyayı denetleyip temizlemiş olur
    for (const [id, patch] of Object.entries(data.state)) await merge(id, patch);
    await changeJournal((j) => {
      for (const [day, pages] of Object.entries(data.days)) j.days[day] = Math.max(j.days[day] || 0, pages);
      addQuotes(j, data.quotes);
    });
  } else return missing();
  return json({ ok: true });
}

// Bu cihazdaki kitaplar ile depo kataloğu tek listede birleşir
async function library() {
  const saved = await db.all("books");
  const remote = new Map((await db.get("state", "#katalog"))?.books.map((b) => [b.id, b]));
  const added = new Set(saved.filter((b) => !b.sha).map((b) => b.info.file)); // elle eklenen kopya öncelikli
  const list = saved.map(({ info }) => {
    const entry = remote.get(info.id);
    remote.delete(info.id);
    return entry ? { ...entry, author: entry.author || info.author, cover: entry.cover || info.cover } : info;
  });
  list.push(...[...remote.values()].filter((b) => !added.has(b.file)));
  return list.sort((a, b) => a.file.localeCompare(b.file, "tr", { numeric: true }));
}

async function api(request, path) {
  const [first, second, ...rest] = path.split("/");
  if (path === "api/library") {
    return json(await library());
  }
  if (request.method === "POST") return post(path, await request.json());
  if (path === "api/state")
    return json(Object.fromEntries((await db.entries("state")).filter(([id]) => !id.startsWith("#"))));
  if (path === "api/journal") return json(await db.get("state", JOURNAL) || {});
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
