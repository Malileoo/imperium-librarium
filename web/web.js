"use strict";
// Canlı site sürümü: kitap ekleme düğmeleri ve EPUB çözümleme

const clean = (name) => name.replace(/^\d+(\.\d+)?\s*-\s*/, "").replace(/_s /g, "'s ").replace(/_/g, "'");

function resolvePath(base, href) {
  const url = new URL(href, "http://x/" + base.split("/").map(encodeURIComponent).join("/"));
  return decodeURIComponent(url.pathname.slice(1));
}

// Dosya yolundan evren, seri, sıra, ad ve yazar (yerel panelle aynı kurallar)
function describe(path) {
  const parts = path.split("/");
  const stem = parts.at(-1).replace(/\.epub$/i, "");
  const folders = (parts.length > 2 ? parts.slice(1, -1) : parts.slice(0, -1)).map(clean);
  const number = stem.match(/^(\d+(\.\d+)?)\s*-/);
  let title = clean(stem), author = "";
  const cut = title.lastIndexOf(" - ");
  if (cut > 0) [title, author] = [title.slice(0, cut), title.slice(cut + 3)];
  return { title, author, universe: folders[0] || "Kitaplarım",
    series: folders.slice(1).join(" › "), number: number ? number[1] : "" };
}

async function bookId(text) {
  const hash = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

const tags = (node, name) => [...node.getElementsByTagNameNS("*", name)];

async function parseBook(file) {
  const entries = await zipEntries(file);
  const xml = async (name) => new DOMParser().parseFromString(
    new TextDecoder().decode(await readEntry(file, entries[name])), "application/xml");

  const opfPath = tags(await xml("META-INF/container.xml"), "rootfile")[0].getAttribute("full-path");
  const opf = await xml(opfPath);
  const manifest = new Map(tags(opf, "item").map((i) => [i.getAttribute("id"), {
    path: resolvePath(opfPath, i.getAttribute("href")),
    type: i.getAttribute("media-type") || "", props: i.getAttribute("properties") || "" }]));
  const items = [...manifest.values()];
  const spineEl = tags(opf, "spine")[0];
  const spine = tags(spineEl, "itemref").map((r) => manifest.get(r.getAttribute("idref"))?.path).filter(Boolean);

  const toc = [];
  const ncx = manifest.get(spineEl.getAttribute("toc"));
  const nav = items.find((i) => i.props.split(" ").includes("nav"));
  const add = (base, href, label, depth) => {
    const [path, anchor = ""] = href.split("#");
    toc.push({ label: label.trim(), path: path ? resolvePath(base, decodeURIComponent(path)) : base,
      anchor: decodeURIComponent(anchor), depth });
  };
  if (ncx && entries[ncx.path]) {
    const walk = (node, depth) => {
      for (const point of [...node.children].filter((c) => c.localName === "navPoint")) {
        add(ncx.path, tags(point, "content")[0].getAttribute("src"), tags(point, "text")[0]?.textContent || "", depth);
        walk(point, depth + 1);
      }
    };
    const map = tags(await xml(ncx.path), "navMap")[0];
    if (map) walk(map, 0);
  } else if (nav && entries[nav.path]) {
    for (const link of tags(await xml(nav.path), "a"))
      if (link.getAttribute("href")) add(nav.path, link.getAttribute("href"), link.textContent, 0);
  }

  const coverId = tags(opf, "meta").find((m) => m.getAttribute("name") === "cover")?.getAttribute("content");
  const cover = items.find((i) => i.props.includes("cover-image")) || manifest.get(coverId)
    || items.find((i) => i.type.startsWith("image/") && /cover/i.test(i.path));

  return {
    entries,
    title: tags(opf, "title")[0]?.textContent.trim(),
    author: tags(opf, "creator")[0]?.textContent.trim() || "",
    cover: cover && cover.type.startsWith("image/") && entries[cover.path] ? cover.path : null,
    detail: { spine, sizes: spine.map((p) => entries[p]?.length || 0), toc },
  };
}

async function importFiles(files, note) {
  const list = [...files].filter((f) => f.name.toLowerCase().endsWith(".epub"));
  if (!list.length) return;
  navigator.storage?.persist?.();
  const failed = [];
  for (const [i, file] of list.entries()) {
    note.textContent = `${i + 1}/${list.length} ekleniyor…`;
    try {
      const path = file.webkitRelativePath || file.name;
      const book = await parseBook(file);
      const id = await bookId(`${path}|${file.size}`);
      const info = describe(path);
      // "01 - Ad - Yazar.epub" düzeni yoksa ad EPUB'un kendisinden alınır
      if (!info.author) info.title = book.title || info.title;
      await db.addBook(id, {
        entries: book.entries, detail: book.detail,
        info: { ...info, id, author: info.author || book.author, cover: book.cover, file: path },
      }, file);
    } catch (err) {
      console.warn(file.name, err);
      failed.push(file.name);
      if (err?.name === "QuotaExceededError") { alert("Tarayıcının depolama alanı doldu."); break; }
    }
  }
  if (failed.length) alert(`${failed.length} dosya eklenemedi:\n${failed.slice(0, 10).join("\n")}`);
  location.reload();
}

async function addControls() {
  const note = document.createElement("span");
  const picker = (label, folder) => {
    const input = Object.assign(document.createElement("input"), { type: "file", accept: ".epub", multiple: true, hidden: true });
    if (folder) input.webkitdirectory = true;
    input.onchange = () => importFiles(input.files, note);
    const button = Object.assign(document.createElement("button"), { textContent: label, onclick: () => input.click() });
    if (folder) button.className = "desktop";
    return [button, input];
  };
  document.querySelector("#top").append(...picker("+ EPUB ekle"), ...picker("+ Klasör", true), note);

  const about = document.createElement("div");
  about.innerHTML = '<p class="label">Bu cihaz</p><p style="margin:0 12px 10px;font-size:12px;color:var(--dim)">Eklediğin ve açtığın kitaplar bu tarayıcıda saklanır, hiçbir yere yüklenmez.</p>';
  const wipe = Object.assign(document.createElement("button"), { textContent: "Kitaplığı temizle" });
  wipe.style.margin = "0 12px";
  wipe.onclick = async () => {
    if (!confirm("Bu tarayıcıdaki tüm kitaplar, okuma kayıtları, alıntılar ve depo bağlantısı silinsin mi?")) return;
    await db.clear();
    location.reload();
  };
  about.append(wipe);
  document.querySelector("#sidebar").append(await depoControls(), about);

  addEventListener("dragover", (e) => e.preventDefault());
  addEventListener("drop", (e) => { e.preventDefault(); importFiles(e.dataTransfer.files, note); });
}

(async function boot() {
  if (!("serviceWorker" in navigator)) {
    document.body.textContent = "Bu tarayıcı desteklenmiyor. Gizli pencere kullanıyorsan normal pencerede aç.";
    return;
  }
  const changed = new Promise((ok) => navigator.serviceWorker.addEventListener("controllerchange", ok, { once: true }));
  const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const registration = await navigator.serviceWorker.register("sw.js");
  if (!navigator.serviceWorker.controller) await changed;
  else {
    // Güncelleme varsa yeni işçi beklenir; eskisi yeni adresleri tanımaz. Çevrimdışıyken eskisiyle açılır.
    await Promise.race([registration.update().catch(() => {}), wait(3000)]);
    if (registration.installing || registration.waiting) await Promise.race([changed, wait(5000)]);
  }
  await autoConnect().catch((err) => console.warn("Otomatik depo bağlantısı başarısız:", err));
  await syncCatalog().catch((err) => console.warn(err));
  await addControls();
  document.body.append(Object.assign(document.createElement("script"), { src: "app.js" }));
})();
