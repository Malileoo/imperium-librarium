"use strict";
// Özel (private) GitHub deposundaki kitaplar: katalog depo ağacından çıkar, kitap ilk açılışta iner.
// Anahtar yalnızca bu tarayıcıda durur ve yalnızca api.github.com'a gönderilir.

const GITHUB = "https://api.github.com";
const LINK = "#depo";      // { repo, token, branch }
const CATALOG = "#katalog"; // { books, authorsSha, authors, error }
const FOLDER = "Kitaplarım/";
const AUTO_REPO = "Malileoo/imperium-librarium";

async function autoConnect() {
  const current = await db.get("state", LINK);
  if (current?.repo === AUTO_REPO) return;
  const info = await (await github({ repo: AUTO_REPO }, "")).json();
  await db.update("state", LINK, () => ({
    repo: AUTO_REPO,
    token: "",
    branch: info.default_branch
  }));
  await db.update("state", CATALOG, () => ({ books: [] }));
}

async function github(link, path, raw) {
  const res = await fetch(`${GITHUB}/repos/${link.repo}${path}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(raw ? 300000 : 20000),
    headers: {
      ...(link.token ? { Authorization: `Bearer ${link.token}` } : {}),
      Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json"
    },
  }).catch(() => { throw new Error("GitHub'a ulaşılamadı. Bağlantını kontrol et."); });
  if (res.ok) return res;
  if (res.status === 401) throw new Error("Anahtar geçersiz veya süresi dolmuş.");
  if (res.status === 404) throw new Error("Depo bulunamadı veya anahtarın bu depoya erişimi yok.");
  if (res.status === 403 || res.status === 429) throw new Error("GitHub isteği reddetti (erişim izni veya istek sınırı).");
  throw new Error(`GitHub hatası: ${res.status}`);
}

// Kitap listesini tazeler; ulaşılamazsa son bilinen liste kalır

async function loadCoverIndex() {
  try {
    const response = await fetch(new URL("covers/index.json", document.baseURI), {
      cache: "no-store"
    });
    if (!response.ok) return {};
    return await response.json();
  } catch {
    return {};
  }
}
async function syncCatalog() {
  const link = await db.get("state", LINK);
  if (!link) return;
  const old = await db.get("state", CATALOG) || { books: [] };
  let next;
  try {
    const { tree, truncated } = await (await github(link, `/git/trees/${encodeURIComponent(link.branch)}?recursive=1`)).json();
    if (truncated) throw new Error("Depo tek seferde listelenemeyecek kadar büyük.");
    let { authors = {}, authorsSha } = old;
    const list = tree.find((t) => t.path === FOLDER + "books.json" || t.path === "books.json");
    if (list && list.sha !== authorsSha) {
      try {
        authors = await (await github(link, `/git/blobs/${list.sha}`, true)).json();
        authorsSha = list.sha;
      } catch (err) { console.warn("books.json okunamadı", err); }
    }
    const books = [];
    const covers = await loadCoverIndex();
    for (const item of tree) {
      if (item.type !== "blob" || !/\.epub$/i.test(item.path)) continue;
      // Yerel panelle aynı yol ve kimlik: yedekteki okuma kayıtları eşleşir
      const file = item.path.startsWith(FOLDER) ? item.path : FOLDER + item.path;
      const info = describe(file);
      books.push({ ...info, id: await bookId(file), author: info.author || authors[file] || "",
        cover: covers[await bookId(file)] || null, file, remote: item.sha });
    }
    next = { books, authors, authorsSha };
  } catch (err) {
    next = { ...old, error: err.message };
  }
  await db.update("state", CATALOG, () => next);
}

const downloads = new Map();

// app.js kitabı açmadan önce çağırır; depodaki kitap bu cihazda yoksa indirilir
function prepareBook(book) {
  if (!book.remote) return Promise.resolve();
  if (!downloads.has(book.id))
    downloads.set(book.id, fetchBook(book).finally(() => downloads.delete(book.id)));
  return downloads.get(book.id);
}

async function fetchBook(book) {
  const saved = await db.get("books", book.id);
  if (saved?.sha === book.remote) return;
  const link = await db.get("state", LINK);
  if (!link) {
    if (saved) return;
    throw new Error("Kitap deposu bağlı değil.");
  }
  toast("Kayıt arşivden indiriliyor…");
  let file;
  try {
    file = await (await github(link, `/git/blobs/${book.remote}`, true)).blob();
  } catch (err) {
    if (saved) return; // çevrimdışı: eldeki sürümle devam
    throw err;
  }
  const parsed = await parseBook(file).catch(() => { throw new Error("Bu EPUB dosyası çözümlenemedi."); });
  const { remote, search, ...info } = book;
  info.cover = parsed.cover;
  info.author ||= parsed.author;
  try {
    await db.addBook(book.id, { entries: parsed.entries, detail: parsed.detail, info, sha: remote }, file);
  } catch (err) {
    throw new Error(err?.name === "QuotaExceededError" ? "Tarayıcının depolama alanı doldu." : "Kitap kaydedilemedi.");
  }
  Object.assign(book, { cover: info.cover, author: info.author });
}

async function connect(repo, token) {
  const info = await (await github({ repo, token }, "")).json();
  // Herkese açık depodaki kitaplar herkesçe indirilebilir; panel böyle bir depoya bağlanmaz
  await db.update("state", LINK, () => ({ repo, token, branch: info.default_branch }));
  await db.update("state", CATALOG, () => ({ books: [] }));
}

// Kenar çubuğundaki bağlantı bölümü
async function depoControls() {
  const make = (tag, props) => Object.assign(document.createElement(tag), props);
  const box = make("div", {});
  const note = (text) => {
    const p = make("p", { textContent: text });
    p.style.cssText = "margin:0 12px 10px;font-size:12px;color:var(--dim);overflow-wrap:anywhere";
    return p;
  };
  const field = (props) => {
    const label = make("label", { className: "search" });
    label.style.margin = "0 12px 8px";
    label.append(make("input", { autocomplete: "off", spellcheck: false, ...props }));
    return label;
  };
  const button = (text, onclick) => {
    const b = make("button", { textContent: text, onclick });
    b.style.margin = "0 12px";
    return b;
  };
  box.append(make("p", { className: "label", textContent: "Kitap deposu" }));
  const link = await db.get("state", LINK);
  if (link) {
    const catalog = await db.get("state", CATALOG);
    box.append(note(`${link.repo} · ${catalog?.books.length || 0} kitap`));
    if (catalog?.error) box.append(note("⚠ Liste yenilenemedi: " + catalog.error));
    box.append(button("Bağlantıyı kes", async () => {
      await db.update("state", LINK, () => null);
      await db.update("state", CATALOG, () => null);
      location.reload();
    }));
    return box;
  }
  const repo = field({ placeholder: "sahip/depo", type: "text" });
  const token = field({ placeholder: "Salt-okunur erişim anahtarı", type: "password" });
  const status = note("Private GitHub depondaki kitaplar burada listelenir. Anahtar yalnızca bu tarayıcıda saklanır.");
  const submit = button("Depoyu bağla", async () => {
    const name = repo.firstChild.value.trim(), key = token.firstChild.value.trim();
    if (!/^[\w.-]+\/[\w.-]+$/.test(name)) return void (status.textContent = "Depoyu sahip/depo biçiminde yaz.");
    submit.disabled = true;
    status.textContent = "Bağlanılıyor…";
    try {
      await connect(name, key);
      navigator.storage?.persist?.();
      location.reload();
    } catch (err) {
      status.textContent = err.message;
      submit.disabled = false;
    }
  });
  box.append(repo, token, status, submit);
  return box;
}
