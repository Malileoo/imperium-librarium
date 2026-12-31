"use strict";
// Sayfa ve service worker'ın ortak kullandığı depo ve ZIP okuyucu
const db = (() => {
  let opening;
  const open = () => opening || (opening = new Promise((ok, fail) => {
    const req = indexedDB.open("okuma-paneli", 1);
    req.onupgradeneeded = () => ["books", "files", "state"].forEach((s) => req.result.createObjectStore(s));
    req.onsuccess = () => ok(req.result);
    req.onerror = () => fail(req.error);
  }));
  const run = async (stores, mode, work) => {
    const tx = (await open()).transaction(stores, mode);
    const result = work(tx);
    return new Promise((ok, fail) => {
      tx.oncomplete = () => ok(result && result.result);
      tx.onerror = tx.onabort = () => fail(tx.error);
    });
  };
  return {
    get: (store, key) => run(store, "readonly", (tx) => tx.objectStore(store).get(key)),
    all: (store) => run(store, "readonly", (tx) => tx.objectStore(store).getAll()),
    entries: async (store) => {
      let keys, values;
      await run(store, "readonly", (tx) => {
        keys = tx.objectStore(store).getAllKeys();
        values = tx.objectStore(store).getAll();
      });
      return keys.result.map((k, i) => [k, values.result[i]]);
    },
    addBook: (id, book, file) => run(["books", "files"], "readwrite", (tx) => {
      tx.objectStore("books").put(book, id);
      tx.objectStore("files").put(file, id);
    }),
    // Oku-değiştir-yaz tek işlemde yapılır; art arda gelen kayıtlar birbirini ezmez
    update: (store, key, change) => run(store, "readwrite", (tx) => {
      const s = tx.objectStore(store);
      const req = s.get(key);
      req.onsuccess = () => s.put(change(req.result), key);
    }),
    clear: () => run(["books", "files", "state"], "readwrite",
      (tx) => ["books", "files", "state"].forEach((s) => tx.objectStore(s).clear())),
  };
})();

// ZIP merkez dizinini okur: ad -> { offset, size, method }
async function zipEntries(file) {
  const tailStart = Math.max(0, file.size - 65557);
  const tail = new DataView(await file.slice(tailStart).arrayBuffer());
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("ZIP değil");
  const count = tail.getUint16(end + 10, true);
  const length = tail.getUint32(end + 12, true);
  const start = tail.getUint32(end + 16, true);
  const dir = new DataView(await file.slice(start, start + length).arrayBuffer());
  const entries = {};
  for (let i = 0, p = 0; i < count; i++) {
    const nameLength = dir.getUint16(p + 28, true);
    const name = new TextDecoder().decode(new Uint8Array(dir.buffer, p + 46, nameLength));
    entries[name] = { method: dir.getUint16(p + 10, true), size: dir.getUint32(p + 20, true),
      length: dir.getUint32(p + 24, true), offset: dir.getUint32(p + 42, true) };
    p += 46 + nameLength + dir.getUint16(p + 30, true) + dir.getUint16(p + 32, true);
  }
  return entries;
}

async function readEntry(file, { offset, size, method }) {
  const head = new DataView(await file.slice(offset, offset + 30).arrayBuffer());
  const start = offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const data = file.slice(start, start + size);
  if (method === 0) return data.arrayBuffer();
  return new Response(data.stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer();
}
