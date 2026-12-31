"use strict";
const $ = (s) => document.querySelector(s);
const PAGE_SIZE = 120;
const BASE = new URL(".", location.href).pathname; // yerelde "/", canlı sitede alt klasör
// kitap içi adresten arşivdeki yol: BASE + book/<id>/<yol>
const entryPath = (pathname) => decodeURIComponent(pathname.slice(BASE.length).split("/").slice(2).join("/"));

let books = [];
let state = {};
let filter = { type: "all" };
let limit = PAGE_SIZE;
let current = null; // { book, spine, sizes, toc, index }

const prefs = Object.assign(
  { theme: "dark", size: 19, width: 42, serif: true, lead: 1.7, effect: true },
  JSON.parse(localStorage.getItem("prefs") || "{}")
);

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function save(id, patch) {
  state[id] = Object.assign(state[id] || {}, patch);
  fetch(BASE + "api/state", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, ...patch }),
    keepalive: true,
  }).then((r) => { if (!r.ok) throw new Error(r.status); })
    .catch(() => { document.title = "⚠ Kaydedilemedi – panel kapalı mı?"; });
}

/* ---------- Kütüphane ---------- */

const fold = (s) => s.toLocaleLowerCase("tr").normalize("NFD").replace(/\p{M}/gu, "").replace(/ı/g, "i");

const narrow = matchMedia("(max-width: 820px)");

const SHELVES = [
  ["all", "Tüm kayıtlar", () => true, "books", "Arşiv"],
  ["reading", "Süren seferler", (s) => s.opened && !s.done, "sword", "Sefer"],
  ["fav", "Kutsal emanetler", (s) => s.fav, "seal", "Emanetler"],
  ["done", "Tamamlanan yeminler", (s) => s.done, "laurel", "Yeminler"],
];

// Evren klasörünün adına göre cephe simgesi
const SIGILS = [[/40[,.]?000/, "skull"], [/heresy/i, "eye"], [/sigmar/i, "hammer"], [/fantasy/i, "crown"],
  [/horror/i, "moon"], [/necromunda/i, "cog"], [/blood bowl/i, "laurel"]];
const sigil = (name) => SIGILS.find(([re]) => re.test(name))?.[1] || "books";

function visibleBooks() {
  const words = fold($("#search").value).split(/\s+/).filter(Boolean);
  if (words.length) return books.filter((b) => words.every((w) => b.search.includes(w)));
  if (filter.type === "universe") return books.filter((b) => b.universe === filter.universe);
  if (filter.type === "series")
    return books.filter((b) => b.universe === filter.universe && b.series === filter.series);
  const test = SHELVES.find((s) => s[0] === filter.type)[2];
  const list = books.filter((b) => test(state[b.id] || {}));
  if (filter.type === "reading") list.sort((a, b) => state[b.id].opened - state[a.id].opened);
  return list;
}

function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", "#i-" + name);
  svg.append(use);
  return svg;
}

const drawer = (open) => $("#library").classList.toggle("drawer", open);

function setFilter(next) {
  filter = next;
  limit = PAGE_SIZE;
  $("#search").value = "";
  renderSidebar();
  renderBooks();
  $("main").scrollTo({ top: 0, behavior: "instant" });
}

function navButton(label, count, active, onclick, cls = "", ico = "") {
  const b = el("button", { className: cls + (active ? " on" : ""), onclick },
    el("span", { textContent: label }), el("small", { textContent: count }));
  if (ico) b.prepend(icon(ico));
  return b;
}

function renderSidebar() {
  const pick = (next) => () => { setFilter(next); drawer(false); };
  $("#shelves").replaceChildren(...SHELVES.map(([type, label, test, ico]) =>
    navButton(label, books.filter((b) => test(state[b.id] || {})).length,
      filter.type === type, pick({ type }), "", ico)));

  $("#tabs").replaceChildren(...SHELVES.map(([type, , , ico, short]) =>
    el("button", { className: filter.type === type ? "on" : "", onclick: pick({ type }) },
      icon(ico), el("span", { textContent: short }))));

  const tree = new Map();
  for (const b of books) {
    if (!tree.has(b.universe)) tree.set(b.universe, new Map());
    const series = tree.get(b.universe);
    series.set(b.series, (series.get(b.series) || 0) + 1);
  }
  const nodes = [];
  for (const [universe, series] of tree) {
    const total = [...series.values()].reduce((a, b) => a + b, 0);
    const open = filter.universe === universe;
    // Evrene dokununca çekmece açık kalır ki seri seçilebilsin
    nodes.push(navButton(universe, total, open && filter.type === "universe",
      () => setFilter({ type: "universe", universe }), "", sigil(universe)));
    if (!open) continue;
    for (const [name, count] of series) {
      if (!name) continue;
      nodes.push(navButton(name, count, filter.series === name,
        pick({ type: "series", universe, series: name }), "series"));
    }
  }
  $("#tree").replaceChildren(...nodes);
}

function coverImage(b, props = {}) {
  const img = el("img", { alt: "", loading: "lazy", ...props });
  img.onload = () => img.classList.add("loaded");
  img.src = `${BASE}cover/${b.id}`;
  return img;
}

function progressBar(value) {
  const fill = el("i");
  fill.style.width = value + "%";
  return el("div", { className: "bar" }, fill);
}

function card(b) {
  const s = state[b.id] || {};
  const art = el("div", { className: "art" }, el("div", { className: "fallback", textContent: b.title }));
  if (b.cover) art.append(coverImage(b));
  art.append(el("button", {
    className: "star" + (s.fav ? " on" : ""),
    title: s.fav ? "Emanetlerden çıkar" : "Kutsal emanetlere ekle",
    onkeydown: (e) => e.stopPropagation(),
    onclick: (e) => {
      e.stopPropagation();
      save(b.id, { fav: !state[b.id]?.fav });
      renderSidebar();
      renderBooks();
    },
  }, icon("seal")));
  if (s.done) art.append(el("div", { className: "badge", title: "Yemin tamamlandı" }, icon("laurel")));
  else if (s.percent) art.append(progressBar(s.percent));
  return el("div", {
    className: "book", title: b.title, tabIndex: 0, onclick: () => openBook(b),
    onkeydown: (e) => { if (e.key === "Enter") openBook(b); },
  }, art,
    el("b", { textContent: (b.number ? Number(b.number) + ". " : "") + b.title }),
    el("span", { textContent: b.author }));
}

function renderHero() {
  const last = books
    .filter((b) => state[b.id]?.opened && !state[b.id].done)
    .sort((a, b) => state[b.id].opened - state[a.id].opened)[0];
  const show = last && filter.type === "all" && !$("#search").value.trim();
  $("#hero").hidden = !show;
  if (!show) return;
  const pct = state[last.id].percent || 0;
  const backdrop = el("div", { className: "backdrop" });
  if (last.cover) backdrop.style.backgroundImage = `url("${BASE}cover/${last.id}")`;
  const content = el("div", { className: "content" });
  if (last.cover) content.append(coverImage(last, { loading: "eager", onclick: () => openBook(last) }));
  const button = el("button", { className: "primary", onclick: () => openBook(last) },
    icon("open"), el("span", { textContent: "Sefere devam et" }));
  content.append(el("div", { className: "info" },
    el("p", { className: "eyebrow", textContent: "Nöbetin sürüyor" }),
    el("h3", { textContent: last.title }),
    el("p", { className: "by", textContent: `${last.author} · %${pct}` }),
    progressBar(pct), button));
  $("#hero").replaceChildren(backdrop, content);
}

// Klasör adları çoğunlukla İngilizce. Türkçe sayılırsa Cinzel "i" harfini "İ" çizer (CİAPHAS).
const langOf = (name) => (/[çğışöüİ]|Seriler/.test(name) ? "tr" : "en");

function viewTitle() {
  if ($("#search").value.trim()) return "Auspex taraması";
  if (filter.type === "universe") return filter.universe;
  if (filter.type === "series") return filter.series;
  return SHELVES.find((s) => s[0] === filter.type)[1];
}

function renderBooks() {
  const list = visibleBooks();
  const nodes = [];
  let heading = null;
  for (const b of list.slice(0, limit)) {
    const h = [b.universe, b.series].filter(Boolean).join(" › ");
    if (h !== heading && filter.type !== "reading") {
      nodes.push(el("h4", {}, el("span", {}, ...h.split(" › ").flatMap((name, i) =>
        [i ? " › " : "", el("span", { textContent: name, lang: langOf(name) })]))));
      heading = h;
    }
    nodes.push(card(b));
  }
  $("#books").replaceChildren(...nodes);
  const title = viewTitle();
  Object.assign($("#viewTitle"), { textContent: title,
    lang: $("#search").value.trim() || SHELVES.some((s) => s[0] === filter.type) ? "tr" : langOf(title) });
  $("#count").textContent = `${list.length} cilt`;
  $("#empty").hidden = list.length > 0;
  $("#empty").textContent = $("#search").value.trim()
    ? "Auspex hiçbir kayıt bulamadı." : "Bu rafta henüz kayıt yok. İmparator korur.";
  $("#more").hidden = list.length <= limit;
  renderHero();
}

/* ---------- Okuyucu ---------- */

const frame = $("#page");
let restore = null; // yükleme sonrası gidilecek yer: { ratio } veya { anchor }
let ready = false;
let loaded = null; // bölüm yüklenince çözülecek söz (sayfa efekti bekler)
let turning = null; // süren sayfa çevirme efekti
// Bölüm ekran boyutunda sayfalara bölünür; view: o anki ekran, views: bölümdeki ekran sayısı
const pager = { view: 0, views: 1, perView: 1, step: 0 };

const bookUrl = (path) =>
  `${BASE}book/${current.book.id}/${path.split("/").map(encodeURIComponent).join("/")}`;

async function openBook(book) {
  const res = await fetch(`${BASE}api/book/${book.id}`);
  if (!res.ok) return alert("Makine ruhu direniyor: bu kitap açılamadı.");
  const detail = await res.json();
  if (!detail.spine.length) return alert("Bu kitapta okunacak bölüm yok.");
  const s = state[book.id] || {};
  current = { book, ...detail, index: 0 };
  save(book.id, { opened: Date.now() });
  $("#library").hidden = true;
  $("#reader").hidden = false;
  $("#bookTitle").textContent = book.title;
  $("#chapterTitle").textContent = book.author;
  $("#reader").classList.remove("immersive");
  $("#toc").hidden = true;
  $("#settings").hidden = true;
  drawer(false);
  document.title = book.title;
  $("#done").classList.toggle("on", !!s.done);
  renderToc();
  goTo(Math.min(s.chapter || 0, detail.spine.length - 1), { ratio: s.ratio || 0 });
  history.pushState({ reading: true }, "");
}

function closeBook() {
  if (!current) return;
  flush();
  current = null;
  ready = false;
  loaded?.();
  frame.src = "about:blank";
  $("#reader").hidden = true;
  $("#library").hidden = false;
  document.title = "Librarium";
  renderSidebar();
  renderBooks();
}

function goTo(index, target = { ratio: 0 }) {
  if (!current || index < 0 || index >= current.spine.length) return;
  flush();
  ready = false;
  current.index = index;
  restore = target;
  const url = bookUrl(current.spine[index]);
  // replace(): bölüm geçişleri tarayıcı geçmişine eklenmesin
  frame.contentWindow.location.replace(url);
  $("#prev").disabled = index === 0;
  $("#next").disabled = index === current.spine.length - 1;
}

function ratio() {
  return pager.views > 1 ? pager.view / (pager.views - 1) : 0;
}

/* Metni ekrana tam sığan sütunlara böler. Her sütun bir sayfadır; geniş ekranda iki sayfa yan yana. */
function layout() {
  const doc = frame.contentDocument;
  const w = frame.clientWidth;
  const h = frame.clientHeight;
  const mobile = narrow.matches;
  const n = !mobile && w >= 1100 ? 2 : 1;
  const column = Math.floor(Math.min(prefs.width * prefs.size, w / n - (mobile ? 40 : 96)));
  const side = (w / n - column) / 2;
  const top = mobile ? 66 : 36;
  const height = h - top - (mobile ? 64 : 36);
  pager.perView = n;
  pager.step = w;
  let style = doc.getElementById("panel-pages");
  if (!style) {
    style = doc.createElementNS("http://www.w3.org/1999/xhtml", "style");
    style.id = "panel-pages";
    (doc.querySelector("head") || doc.documentElement).append(style);
  }
  style.textContent = `
    html { width:${w}px !important; height:${h}px !important; margin:0 !important; padding:0 !important; overflow:hidden !important; touch-action:pinch-zoom; }
    body { box-sizing:content-box !important; width:${n * column + (n - 1) * 2 * side}px !important; max-width:none !important;
      height:${height}px !important; min-height:0 !important; margin:${top}px 0 0 ${side}px !important; padding:0 !important;
      column-width:${column}px !important; column-gap:${2 * side}px !important; column-fill:auto !important; }
    img, svg { max-width:100% !important; max-height:${height}px !important; object-fit:contain; break-inside:avoid; }
    h1, h2, h3, h4 { break-after:avoid; }
    p { orphans:2; widows:2; }
  `;
}

// Öğenin metnin başından kaçıncı ekrana düştüğü
function viewOf(x) {
  const origin = frame.contentDocument.body.getBoundingClientRect().left;
  const column = Math.floor((x - origin + 2) / (pager.step / pager.perView));
  return Math.max(0, Math.floor(column / pager.perView));
}

function countViews() {
  const doc = frame.contentDocument;
  const range = doc.createRange();
  range.selectNodeContents(doc.body);
  const right = [...range.getClientRects()].reduce((max, r) => r.width ? Math.max(max, r.right) : max, 0);
  pager.views = right ? viewOf(right - 4) + 1 : 1;
}

function showPage(view) {
  pager.view = clamp(view, 0, pager.views - 1);
  const body = frame.contentDocument.body;
  body.style.transform = `translateX(${-pager.view * pager.step}px)`;
  showProgress();
}

function repaginate(keep = ratio()) {
  layout();
  countViews();
  showPage(Math.round(keep * (pager.views - 1)));
}

const viewOfNode = (node) => viewOf(node.getBoundingClientRect().left);

function percent() {
  const total = current.sizes.reduce((a, b) => a + b, 0) || 1;
  const before = current.sizes.slice(0, current.index).reduce((a, b) => a + b, 0);
  return Math.round(100 * (before + current.sizes[current.index] * ratio()) / total);
}

function showProgress() {
  const p = percent();
  $("#progress i").style.width = p + "%";
  $("#percent").textContent = `${pager.view + 1}/${pager.views} · %${p}`;
  $("#prev").disabled = current.index === 0 && pager.view === 0;
  $("#next").disabled = current.index === current.spine.length - 1 && pager.view === pager.views - 1;
}

function flush() {
  if (!current || !ready) return;
  save(current.book.id, { chapter: current.index, ratio: ratio(), percent: percent() });
}

function applyStyle() {
  document.body.dataset.theme = prefs.theme;
  const mark = (group, value) => {
    for (const b of $(group).children) b.classList.toggle("on", b.dataset.value === String(value));
  };
  mark("#themes", prefs.theme);
  mark("#fonts", prefs.serif ? "serif" : "sans");
  mark("#leads", prefs.lead);
  mark("#effects", prefs.effect ? "on" : "off");
  $("#sizeOut").textContent = prefs.size;
  $("#widthOut").textContent = prefs.width;
  const doc = frame.contentDocument;
  if (!doc || !doc.documentElement || !current) return;
  let style = doc.getElementById("panel-style");
  if (!style) {
    style = doc.createElementNS("http://www.w3.org/1999/xhtml", "style");
    style.id = "panel-style";
    (doc.querySelector("head") || doc.documentElement).append(style);
  }
  const css = getComputedStyle(document.body);
  const v = (name) => css.getPropertyValue(name);
  const family = prefs.serif ? 'Georgia, "Times New Roman", serif' : '"Segoe UI", system-ui, sans-serif';
  style.textContent = `
    html { color-scheme:${prefs.theme === "dark" ? "dark" : "light"}; }
    html { background:${v("--bg")} !important; font-size:${prefs.size}px !important; }
    body { background:transparent !important; color:${v("--text")} !important;
      font-family:${family} !important; line-height:${prefs.lead} !important; overflow-wrap:break-word; }
    body * { color:inherit !important; background-color:transparent !important; font-family:inherit !important; }
    p, li, div, blockquote { line-height:${prefs.lead} !important; }
    a { color:${v("--accent")} !important; }
    img, svg { height:auto; }
  `;
}

frame.addEventListener("load", () => {
  const doc = frame.contentDocument;
  if (!current || !doc || frame.contentWindow.location.href === "about:blank") return;
  // Kitap içi bağlantıyla başka bölüme geçildiyse sıra numarasını eşitle
  const path = entryPath(frame.contentWindow.location.pathname);
  const found = current.spine.indexOf(path);
  if (found >= 0) current.index = found;
  applyStyle();

  doc.addEventListener("keydown", onKey);
  doc.addEventListener("click", (e) => {
    const link = e.target.closest("a");
    const href = link && (link.getAttribute("href") || link.getAttribute("xlink:href"));
    if (!href) {
      // Sol kenar: önceki sayfa, sağ kenar: sonraki, orta: telefonda çubukları gizle/göster
      if (closePanels() || frame.contentWindow.getSelection().toString()) return;
      const x = e.clientX / frame.clientWidth;
      if (x < 0.3) turn(-1);
      else if (x > 0.7) turn(1);
      else if (narrow.matches) $("#reader").classList.toggle("immersive");
      return;
    }
    e.preventDefault();
    const url = new URL(href, frame.contentWindow.location.href);
    if (url.origin !== location.origin) return; // dış bağlantılar açılmaz
    const target = entryPath(url.pathname);
    jump(target, decodeURIComponent(url.hash.slice(1)));
  });
  let touch = null;
  doc.addEventListener("touchstart", (e) => {
    touch = e.touches.length === 1 ? e.touches[0] : null;
  }, { passive: true });
  doc.addEventListener("touchend", (e) => {
    if (!touch || !ready) return;
    const dx = e.changedTouches[0].clientX - touch.clientX;
    const dy = e.changedTouches[0].clientY - touch.clientY;
    touch = null;
    // Parmakla çevirmek de sayfa değiştirir
    if (Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy)) {
      e.preventDefault();
      turn(dx < 0 ? 1 : -1);
    }
  });

  let wheelAt = 0;
  doc.addEventListener("wheel", (e) => {
    e.preventDefault();
    const delta = e.deltaY || e.deltaX;
    if (Math.abs(delta) < 10 || Date.now() - wheelAt < 350) return;
    wheelAt = Date.now();
    turn(Math.sign(delta));
  }, { passive: false });
  // Tarayıcının kendi kaydırması (metin seçme, odaklanma) sayfa hizasını bozmasın
  frame.contentWindow.addEventListener("scroll", () => frame.contentWindow.scrollTo(0, 0));

  setTimeout(() => {
    const anchor = restore?.anchor && doc.getElementById(restore.anchor);
    layout();
    countViews();
    showPage(anchor ? viewOfNode(anchor) : Math.round((restore?.ratio || 0) * (pager.views - 1)));
    restore = null;
    ready = true;
    showProgress();
    markToc();
    flush();
    frame.contentWindow.focus();
    loaded?.();
  });
});

function jump(path, anchor) {
  const index = current.spine.indexOf(path);
  if (index < 0) return;
  if (index === current.index && ready) {
    const node = anchor && frame.contentDocument.getElementById(anchor);
    showPage(node ? viewOfNode(node) : 0);
    flush();
  } else {
    goTo(index, anchor ? { anchor } : { ratio: 0 });
  }
}

function renderToc() {
  $("#tocList").replaceChildren(...current.toc.map((t) => {
    const b = el("button", {
      textContent: t.label,
      onclick: () => {
        if (narrow.matches) $("#toc").hidden = true;
        jump(t.path, t.anchor);
      },
    });
    b.style.paddingLeft = 12 + t.depth * 14 + "px";
    b.dataset.path = t.path;
    return b;
  }));
}

function markToc() {
  const path = current.spine[current.index];
  for (const b of $("#tocList").children) b.classList.toggle("on", b.dataset.path === path);
  const entry = current.toc.find((t) => t.path === path);
  $("#chapterTitle").textContent = entry ? entry.label : current.book.author;
}

function closePanels() {
  const open = !$("#settings").hidden || (narrow.matches && !$("#toc").hidden);
  $("#settings").hidden = true;
  if (narrow.matches) $("#toc").hidden = true;
  return open;
}

function turn(dir) {
  if (!ready) return;
  const edge = dir > 0 ? pager.view === pager.views - 1 : pager.view === 0;
  if (edge && !current.spine[current.index + dir]) return; // kitabın başı veya sonu
  const step = () => {
    if (!current || !ready) return;
    const view = pager.view + dir;
    if (view >= 0 && view < pager.views) {
      showPage(view);
      flush();
    } else if (current.spine[current.index + dir]) {
      return new Promise((done) => {
        loaded = done;
        goTo(current.index + dir, { ratio: dir > 0 ? 0 : 1 });
      });
    }
  };
  if (!prefs.effect || !document.startViewTransition) return step();
  const root = document.documentElement;
  root.dataset.turn = dir > 0 ? "next" : "prev";
  root.toggleAttribute("data-spread", pager.perView === 2);
  const transition = document.startViewTransition(step);
  turning = transition;
  transition.ready.catch(() => {}); // art arda basılınca önceki efekt atlanır
  transition.finished.finally(() => { if (turning === transition) delete root.dataset.turn; });
}

function onKey(e) {
  if (!current || e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.key === "Escape") { if (!closePanels()) history.back(); }
  else if (["ArrowRight", "PageDown", " "].includes(e.key) && !e.shiftKey) turn(1);
  else if (["ArrowLeft", "PageUp"].includes(e.key) || (e.key === " " && e.shiftKey)) turn(-1);
  else return;
  e.preventDefault();
}

function setPref(patch) {
  const keep = current && ready ? ratio() : null;
  Object.assign(prefs, patch);
  localStorage.setItem("prefs", JSON.stringify(prefs));
  applyStyle();
  if (keep !== null) repaginate(keep);
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

$("#back").onclick = () => history.back();
$("#tocBtn").onclick = () => {
  $("#settings").hidden = true;
  $("#toc").hidden = !$("#toc").hidden;
  if (!$("#toc").hidden) $("#tocList .on")?.scrollIntoView({ block: "center" });
};
$("#settingsBtn").onclick = () => {
  if (narrow.matches) $("#toc").hidden = true;
  $("#settings").hidden = !$("#settings").hidden;
};
$("#smaller").onclick = () => setPref({ size: clamp(prefs.size - 1, 13, 34) });
$("#bigger").onclick = () => setPref({ size: clamp(prefs.size + 1, 13, 34) });
$("#narrower").onclick = () => setPref({ width: clamp(prefs.width - 4, 26, 70) });
$("#wider").onclick = () => setPref({ width: clamp(prefs.width + 4, 26, 70) });
for (const [group, patch] of [
  ["#themes", (v) => ({ theme: v })],
  ["#fonts", (v) => ({ serif: v === "serif" })],
  ["#leads", (v) => ({ lead: Number(v) })],
  ["#effects", (v) => ({ effect: v === "on" })],
]) {
  for (const b of $(group).children) b.onclick = () => setPref(patch(b.dataset.value));
}
$("#menuBtn").onclick = () => drawer(true);
$("#drawerScrim").onclick = () => drawer(false);
narrow.addEventListener("change", () => {
  drawer(false);
  $("#reader").classList.remove("immersive");
  applyStyle();
  if (current && ready) repaginate();
});
$("#done").onclick = () => {
  const done = !state[current.book.id]?.done;
  save(current.book.id, { done });
  $("#done").classList.toggle("on", done);
};
$("#prev").onclick = () => turn(-1);
$("#next").onclick = () => turn(1);
// Pencere boyutu, ekran yönü veya içindekiler paneli değişince sayfaları yeniden böl
new ResizeObserver(() => { if (current && ready) repaginate(); }).observe(frame);
$("#more").onclick = () => { limit += PAGE_SIZE; renderBooks(); };
$("#search").oninput = () => { limit = PAGE_SIZE; renderBooks(); };

window.addEventListener("keydown", onKey);
window.addEventListener("popstate", closeBook);
window.addEventListener("pagehide", flush);

(async function start() {
  applyStyle();
  [books, state] = await Promise.all(
    ["api/library", "api/state"].map((u) => fetch(BASE + u).then((r) => r.json())));
  for (const b of books) b.search = fold(`${b.title} ${b.author} ${b.series} ${b.universe}`);
  renderSidebar();
  renderBooks();
  const { url } = await fetch(BASE + "api/phone").then((r) => (r.ok ? r.json() : {}));
  if (url) {
    $("#phone a").textContent = $("#phone a").href = url;
    $("#phone").hidden = false;
  }
})();
