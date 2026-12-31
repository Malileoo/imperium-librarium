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
let current = null; // { book, spine, sizes, toc, index, counted }
let journal = { days: {}, quotes: [] }; // günlük sayfa sayıları ve alıntılar

const prefs = Object.assign(
  { theme: "dark", size: 19, width: 42, serif: true, lead: 1.7, effect: true, sounds: [], volume: 5 },
  JSON.parse(localStorage.getItem("prefs") || "{}")
);

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

async function post(path, data, keepalive = true) {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
    keepalive,
  });
  if (!res.ok) throw new Error(res.status);
}

function save(id, patch) {
  state[id] = Object.assign(state[id] || {}, patch);
  post("api/state", { id, ...patch })
    .catch(() => { document.title = "⚠ Kaydedilemedi – panel kapalı mı?"; });
}

let toastTimer;
function toast(text) {
  $("#toast").textContent = text;
  $("#toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("#toast").hidden = true; }, 4000);
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  el("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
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

// Kitap listesi olmayan sayfalar
const PAGES = { quotes: "Alıntı defteri", honours: "Şeref kaydı", quiz: "Arşivci sınavı" };
const searching = () => !!$("#search").value.trim();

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
      filter.type === type, pick({ type }), "", ico)),
    navButton(PAGES.quotes, journal.quotes.length, filter.type === "quotes", pick({ type: "quotes" }), "", "quill"),
    navButton("Arşivci sınavı", "", filter.type === "quiz", pick({ type: "quiz" }), "", "crown"));

  $("#tabs").replaceChildren(...[...SHELVES, ["quotes", , , "quill", "Defter"], ["quiz", , , "crown", "Sınav"]].map(([type, , , ico, short]) =>
    el("button", { className: filter.type === type ? "on" : "", onclick: pick({ type }) },
      icon(ico), el("span", { textContent: short }))));

  const r = rank();
  $("#rank").className = filter.type === "honours" ? "on" : "";
  $("#rank").onclick = pick({ type: "honours" });
  $("#rank").replaceChildren(el("i", { className: "insignia" }, icon(r.icon)), el("div", {},
    el("b", { textContent: r.name }), el("small", { textContent: `${r.pages} sayfa · ${streak()} gün nöbet` }),
    progressBar(r.progress)));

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

// Canlı sitede hazır çıkarılmış dosya ("covers/…"); yoksa cover kitabın içindeki yoldur, panelden istenir
const coverUrl = (b) => (b.cover.startsWith("covers/") ? BASE + b.cover : `${BASE}cover/${b.id}`);

function coverImage(b, props = {}) {
  const img = el("img", { alt: "", loading: "lazy", ...props });
  img.onload = () => img.classList.add("loaded");
  img.onerror = () => img.remove();
  img.src = coverUrl(b);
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
  const show = last && filter.type === "all" && !searching();
  $("#hero").hidden = !show;
  if (!show) return;
  const pct = state[last.id].percent || 0;
  const backdrop = el("div", { className: "backdrop" });
  if (last.cover) backdrop.style.backgroundImage = `url("${coverUrl(last)}")`;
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

/* ---------- Sınav ---------- */

// [soru, doğru cevap, yanlış cevaplar, açıklama]
const QUESTIONS = [
  ["Altın Taht'ta oturan, insanlığın hükümdarı kimdir?", "İmparator", ["Horus", "Malcador", "Roboute Guilliman"], "İmparator on bin yıldır Altın Taht'tadır."],
  ["Horus Heresy'yi başlatan Primarch hangisi?", "Horus", ["Sanguinius", "Rogal Dorn", "Leman Russ"], "Savaşbaşı Horus İmparator'a isyan etti."],
  ["Ultramarines'in Primarch'ı kimdir?", "Roboute Guilliman", ["Lion El'Jonson", "Vulkan", "Corvus Corax"], "Guilliman, Ultramar'ın efendisidir."],
  ["Blood Angels'ın Primarch'ı kimdir?", "Sanguinius", ["Ferrus Manus", "Fulgrim", "Jaghatai Khan"], "Kanatlı Primarch Sanguinius, Terra kuşatmasında can verdi."],
  ["Dark Angels'ın Primarch'ı kimdir?", "Lion El'Jonson", ["Perturabo", "Magnus", "Rogal Dorn"], "Aslan, Caliban'da büyüdü."],
  ["Space Wolves'un Primarch'ı kimdir?", "Leman Russ", ["Angron", "Mortarion", "Vulkan"], "Russ, Fenris'in Kurt Kralı'dır."],
  ["Terra'nın surlarını kuşatmaya hazırlayan Primarch hangisi?", "Rogal Dorn", ["Alpharius", "Konrad Curze", "Lorgar"], "Imperial Fists'in efendisi Dorn, Saray'ı kaleye çevirdi."],
  ["Hangisi dört Kaos tanrısından biri DEĞİLDİR?", "Gork", ["Khorne", "Tzeentch", "Nurgle"], "Gork bir Ork tanrısıdır."],
  ["Kan ve savaş tanrısı hangisi?", "Khorne", ["Slaanesh", "Nurgle", "Tzeentch"], "Kan Tanrısı'na kan!"],
  ["Çürüme ve hastalığın tanrısı hangisi?", "Nurgle", ["Khorne", "Tzeentch", "Slaanesh"], "Nurgle Dede armağanlarını cömertçe dağıtır."],
  ["Aeldari'nin çöküşüyle hangi Kaos tanrısı doğdu?", "Slaanesh", ["Khorne", "Nurgle", "Tzeentch"], "Bu olaya Çöküş (The Fall) denir."],
  ["Warp'ta gemilere yol gösteren ruhani fenerin adı nedir?", "Astronomican", ["Astropath", "Auspex", "Vox"], "Astronomican Terra'dan yayılır."],
  ["Gemileri Warp içinde kim yönlendirir?", "Navigator", ["Astropath", "Tech-Priest", "Commissar"], "Navigator'lar üçüncü gözleriyle Warp'ı görür."],
  ["Adeptus Mechanicus'un merkezi neresidir?", "Mars", ["Terra", "Cadia", "Fenris"], "Kızıl gezegen, Makine Tanrısı'nın kalesidir."],
  ["Orkların savaş narası nedir?", "WAAAGH!", ["Fhtagn!", "Exterminatus!", "Ave Dominus Nox!"], "Daha yüksek sesle: WAAAGH!"],
  ["Uykusundan uyanan metal iskelet ırk hangisi?", "Necron", ["Tyranid", "Drukhari", "Kroot"], "Necron'lar mezar dünyalarında uyudu."],
  ["Kovan Zihni ile yönetilen sürü hangisi?", "Tyranid", ["Ork", "Necron", "T'au"], "Tyranid'ler galaksinin dışından geldi."],
  ["'Daha Büyük İyilik' inancı hangi ırka aittir?", "T'au", ["Aeldari", "Necron", "Ork"], "T'au'va: Daha Büyük İyilik."],
  ["Ciaphas Cain romanlarının yazarı kimdir?", "Sandy Mitchell", ["Dan Abnett", "Aaron Dembski-Bowden", "Graham McNeill"], "HERO OF THE IMPERIUM!"],
  ["Eisenhorn üçlemesinin yazarı kimdir?", "Dan Abnett", ["John French", "Guy Haley", "Ian Watson"], "Abnett, Gaunt's Ghosts'un da yazarıdır."],
  ["Gaunt's Ghosts'un yok olan ana dünyası hangisi?", "Tanith", ["Vostroya", "Krieg", "Catachan"], "Alaya 'Tanith'in Birincisi' denir."],
  ["Sigmar'ın efsanevi silahı Ghal Maraz nedir?", "Savaş çekici", ["Kılıç", "Mızrak", "Balta"], "Adı 'Kafatası Kıran' anlamına gelir."],
];
const QUIZ_SIZE = 10;
let quiz = null; // { list, index, score, picked }

const shuffle = (list) => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

function startQuiz() {
  const list = shuffle(QUESTIONS).slice(0, QUIZ_SIZE)
    .map(([text, right, wrong, note]) => ({ text, right, note, options: shuffle([right, ...wrong]) }));
  quiz = { list, index: 0, score: 0, picked: null };
  renderBooks();
}

const verdict = (score) => score === QUIZ_SIZE ? "Büyük Arşivci" : score >= 7 ? "Sadık Kâtip"
  : score >= 4 ? "Aday Kâtip" : "Engizisyon seni bekliyor";

function quizNodes() {
  const best = Number(localStorage.getItem("quizBest")) || 0;
  const main = (textContent, onclick) => el("button", { className: "primary", textContent, onclick });
  const box = (...children) => [el("div", { className: "quiz" }, ...children)];
  if (!quiz) return box(
    el("h3", { textContent: "Arşivci Sınavı" }),
    el("p", { textContent: `${QUIZ_SIZE} soru, tek hak. Bilgin kayda geçsin.` }),
    el("p", { className: "score", textContent: `En iyi sonuç: ${best}/${QUIZ_SIZE}` }),
    main("Sınava başla", startQuiz));
  if (quiz.index === QUIZ_SIZE) return box(
    el("h3", { textContent: verdict(quiz.score) }),
    el("p", { className: "score", textContent: `${quiz.score}/${QUIZ_SIZE} doğru · en iyi ${best}/${QUIZ_SIZE}` }),
    main("Yeniden sına", startQuiz));
  const q = quiz.list[quiz.index];
  const done = quiz.picked !== null;
  const options = q.options.map((option) => el("button", {
    className: "answer" + (!done ? "" : option === q.right ? " right" : option === quiz.picked ? " wrong" : ""),
    textContent: option, disabled: done,
    onclick: () => {
      quiz.picked = option;
      if (option === q.right) quiz.score++;
      renderBooks();
    },
  }));
  const next = () => {
    quiz.index++;
    quiz.picked = null;
    if (quiz.index === QUIZ_SIZE && quiz.score > best) localStorage.setItem("quizBest", quiz.score);
    renderBooks();
  };
  return box(
    el("p", { className: "score", textContent: `Soru ${quiz.index + 1}/${QUIZ_SIZE} · ${quiz.score} doğru` }),
    progressBar(100 * (quiz.index + (done ? 1 : 0)) / QUIZ_SIZE),
    el("h3", { textContent: q.text }),
    el("div", { className: "answers" }, ...options),
    ...(done ? [el("p", { textContent: (quiz.picked === q.right ? "✠ Doğru. " : `✖ Yanlış, cevap: ${q.right}. `) + q.note }),
      main(quiz.index === QUIZ_SIZE - 1 ? "Sonucu gör" : "Sonraki soru", next)] : []));
}

function viewTitle() {
  if (searching()) return "Auspex taraması";
  if (PAGES[filter.type]) return PAGES[filter.type];
  if (filter.type === "universe") return filter.universe;
  if (filter.type === "series") return filter.series;
  return SHELVES.find((s) => s[0] === filter.type)[1];
}

function renderBooks() {
  const page = !searching() && PAGES[filter.type];
  $("#books").hidden = !!page;
  $("#ledger").hidden = !page;
  renderHero();
  renderNextUp();
  if (page) {
    Object.assign($("#viewTitle"), { textContent: page, lang: "tr" });
    $("#count").textContent = filter.type === "quotes" ? `${journal.quotes.length} mühür` : "";
    $("#empty").hidden = $("#more").hidden = true;
    return $("#ledger").replaceChildren(...({ quotes: quoteNodes, honours: honourNodes, quiz: quizNodes })[filter.type]());
  }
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
    lang: searching() || SHELVES.some((s) => s[0] === filter.type) ? "tr" : langOf(title) });
  $("#count").textContent = `${list.length} cilt`;
  $("#empty").hidden = list.length > 0;
  $("#empty").textContent = searching()
    ? "Auspex hiçbir kayıt bulamadı." : "Bu rafta henüz kayıt yok. İmparator korur.";
  $("#more").hidden = list.length <= limit;
}

/* ---------- Okuma sırası ---------- */

// Serideki (biterse aynı evrenin sonraki serilerindeki) okunmamış ilk cilt
function nextBook(book) {
  if (!book.series && !book.number) return null; // sıra bilgisi yok
  const series = [...new Set(books.filter((b) => b.universe === book.universe).map((b) => b.series))];
  const place = (b) => series.indexOf(b.series);
  const number = (b) => (b.number ? Number(b.number) : Infinity);
  const line = books.filter((b) => b.universe === book.universe && place(b) >= place(book))
    .sort((a, b) => place(a) - place(b) || number(a) - number(b) || 0); // numarasızlar arşiv sırasında, sonda
  return line.slice(line.indexOf(book) + 1).find((b) => !state[b.id]?.done) || null;
}

// En son bitirilen kitapların ardından gelen, henüz açılmamış ciltler
function renderNextUp() {
  const seen = (b) => state[b.id].finished || state[b.id].opened || 0;
  const list = searching() || !["all", "done"].includes(filter.type) ? [] : [...new Set(books
    .filter((b) => state[b.id]?.done).sort((a, b) => seen(b) - seen(a)).map(nextBook))]
    .filter((b) => b && !state[b.id]?.opened).slice(0, 3);
  $("#nextUp").hidden = !list.length;
  $("#nextUp").replaceChildren(el("p", { className: "label", textContent: "Sıradaki cilt" }),
    el("div", {}, ...list.map((b) => {
      const button = el("button", { onclick: () => openBook(b) }, el("span", {},
        el("b", { textContent: b.title }),
        el("small", { textContent: [b.series, b.number && `${Number(b.number)}. cilt`].filter(Boolean).join(" · ") })));
      if (b.cover) button.prepend(coverImage(b));
      return button;
    })));
}

/* ---------- Rütbe ve okuma sicili ---------- */

const RANKS = [["Aday", 0, "candle"], ["Kardeş", 100, "sword"], ["Çavuş", 500, "chevron"],
  ["Yüzbaşı", 2000, "laurel"], ["Bölüm Ustası", 6000, "crown"]];
const READ_MS = 3000; // sayfa en az bu kadar ekranda kaldıysa okunmuş sayılır

const pagesRead = () => Object.values(journal.days).reduce((a, b) => a + b, 0);

function rank(pages = pagesRead()) {
  const level = RANKS.findLastIndex(([, from]) => pages >= from);
  const [name, from, ico] = RANKS[level];
  const next = RANKS[level + 1];
  return { level, name, icon: ico, pages, next,
    progress: next ? Math.floor(100 * (pages - from) / (next[1] - from)) : 100 };
}

const dayKey = (d) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");

function dayBefore(key) {
  const d = new Date(key + "T12:00"); // öğlen: yaz saati geçişi günü kaydırmasın
  d.setDate(d.getDate() - 1);
  return dayKey(d);
}

function runLength(key) {
  let n = 0;
  for (; journal.days[key]; key = dayBefore(key)) n++;
  return n;
}

// Bugün henüz okunmadıysa dünkü nöbet hâlâ sürüyor sayılır
const streak = (today = dayKey(new Date())) => runLength(today) || runLength(dayBefore(today));

function bestStreak() {
  let best = 0, n = 0, last = "";
  for (const key of Object.keys(journal.days).filter((k) => journal.days[k]).sort()) {
    n = dayBefore(key) === last ? n + 1 : 1;
    best = Math.max(best, n);
    last = key;
  }
  return best;
}

// İleri çevrilen sayfayı sayar; hızlı geçilen ve bu oturumda zaten sayılan ekranlar sayılmaz
function countPage() {
  const key = `${current.index}/${pager.view}/${pager.views}`;
  if (journal.missing || Date.now() - pager.since < READ_MS || current.counted.has(key)) return;
  current.counted.add(key);
  const before = rank().level;
  const day = dayKey(new Date());
  journal.days[day] = (journal.days[day] || 0) + pager.perView;
  post("api/journal", { day, pages: pager.perView })
    .catch(() => { document.title = "⚠ Kaydedilemedi – panel kapalı mı?"; });
  const now = rank();
  if (now.level > before) toast(`Rütben yükseldi: ${now.name}`);
}

function honourNodes() {
  const r = rank();
  const tile = (value, label) => el("div", {}, el("b", { textContent: value }), el("span", { textContent: label }));
  const fileButton = (ico, label, onclick) =>
    el("button", { onclick }, icon(ico), el("span", { textContent: label }));
  return [
    el("div", { className: "honour" }, el("i", { className: "insignia" }, icon(r.icon)), el("div", {},
      el("p", { className: "eyebrow", textContent: "Rütben" }), el("h3", { textContent: r.name }), progressBar(r.progress),
      el("p", { textContent: r.next ? `${r.next[0]} rütbesine ${r.next[1] - r.pages} sayfa kaldı.`
        : "En yüksek rütbedesin. İmparator korur." }))),
    el("div", { className: "tiles" }, tile(r.pages, "okunan sayfa"),
      tile(books.filter((b) => state[b.id]?.done).length, "tamamlanan yemin"),
      tile(streak(), "gün süren nöbet"), tile(bestStreak(), "gün, en uzun nöbet")),
    el("ol", { className: "ladder" }, ...RANKS.map(([name, from, ico], i) =>
      el("li", { className: i <= r.level ? "on" : "" }, el("i", { className: "insignia" }, icon(ico)),
        el("b", { textContent: name }), el("small", { textContent: `${from} sayfa` })))),
    el("p", { className: "note", textContent: "Bir sayfa, en az 3 saniye açık kalıp ileri çevrilince sayılır. Atlamalar ve aynı sayfayı yeniden çevirmek sayılmaz." }),
    el("p", { className: "label", textContent: "Arşiv yedeği" }),
    el("p", { className: "note", textContent: "Okuma yerlerin, emanetlerin, yeminlerin, alıntıların ve sicilin tek dosyaya yazılır. Başka cihazda yüklersen oradaki kayıtlarla birleşir; kitap dosyaları yedeğe girmez." }),
    el("div", { className: "actions" }, fileButton("chest", "Yedeği indir", exportBackup),
      fileButton("open", "Yedek yükle", () => $("#backupFile").click())),
  ];
}

/* ---------- Arşiv yedeği ---------- */

const BACKUP = "librarium-yedek";
const BACKUP_LIMIT = 4_000_000;

// Kitap kimlikleri sürümden sürüme değişir (yol, dosya boyutu); eşleşme en kesin izden başlar
function traces(b) {
  const base = b.file.split("/").pop();
  return [["kimlik", b.id], ["yol", b.file], ["dosya", base && b.series, base], ["dosya", base],
    ["ad", b.title && b.series, b.title, b.author], ["ad", b.title, b.author]]
    .map((t) => (t[1] ? fold(t.join("|")) : ""));
}

let traceMap;
function findBook(b) {
  if (!traceMap) {
    traceMap = new Map();
    for (const book of books) for (const t of new Set(traces(book)))
      if (t) traceMap.set(t, traceMap.has(t) ? null : book); // null: iki kitaba uyuyor, güvenilmez
  }
  return traces(b).map((t) => traceMap.get(t)).find(Boolean) || null;
}

function exportBackup() {
  const list = books.filter((b) => state[b.id]).map(({ id, file, title, author, series }) =>
    ({ id, file, title, author, series, state: state[id] }));
  const data = { format: BACKUP, version: 1, created: new Date().toISOString(), books: list,
    days: journal.days, quotes: journal.quotes };
  download(new Blob([JSON.stringify(data, null, 1)], { type: "application/json" }), `librarium-${dayKey(new Date())}.json`);
}

// Yedek dosyası güvenilmez girdidir: yalnızca bilinen alanlar, tür ve sınır denetiminden geçerek alınır
const asText = (v, size) => (typeof v === "string" ? v.slice(0, size) : "");
const asNumber = (v, high) => (Number.isFinite(v) ? clamp(v, 0, high) : 0);
const asInt = (v, high) => Math.trunc(asNumber(v, high));
const asList = (v, size) => (Array.isArray(v) ? v.slice(0, size) : []).filter((x) => x && typeof x === "object");

const bookTraces = (b) => ({ id: asText(b.id, 16), file: asText(b.file, 600), title: asText(b.title, 300),
  author: asText(b.author, 300), series: asText(b.series, 600) });

function readBackup(text) {
  const data = JSON.parse(text);
  if (data?.format !== BACKUP) throw new Error("biçim");
  const out = { state: {}, days: {}, quotes: [], found: 0, lost: 0 };
  const now = Date.now();
  for (const item of asList(data.books, 20000)) {
    const book = findBook(bookTraces(item));
    if (!book) { out.lost++; continue; }
    out.found++;
    const s = item.state || {};
    const mine = state[book.id] || {};
    const patch = {};
    // Okuma yeri en son açılan cihazdan gelir; emanet ve yemin işaretleri silinmez, eklenir
    if (asInt(s.opened, now) > (mine.opened || 0)) Object.assign(patch, { opened: asInt(s.opened, now),
      chapter: asInt(s.chapter, 99999), ratio: asNumber(s.ratio, 1), percent: asInt(s.percent, 100) });
    if (s.fav === true && !mine.fav) patch.fav = true;
    if (s.done === true && !mine.done) Object.assign(patch, { done: true, finished: asInt(s.finished, now) });
    if (Object.keys(patch).length) out.state[book.id] = patch;
  }
  for (const [day, pages] of Object.entries(data.days || {}).slice(0, 20000))
    if (/^\d{4}-\d\d-\d\d$/.test(day) && !isNaN(new Date(day + "T12:00")) && dayKey(new Date(day + "T12:00")) === day)
      out.days[day] = asInt(pages, 9999);
  const known = new Set(journal.quotes.map((q) => q.id));
  for (const q of asList(data.quotes, 5000)) {
    const quote = { ...bookTraces(q), id: asText(q.id, 40), text: asText(q.text, QUOTE_LIMIT), book: asText(q.book, 16),
      label: asText(q.label, 300), chapter: asInt(q.chapter, 99999), offset: asInt(q.offset, 2 ** 31),
      length: asInt(q.length, 9999), created: asInt(q.created, now) };
    delete quote.series;
    if (!quote.id || !quote.text.trim() || known.has(quote.id)) continue;
    known.add(quote.id);
    quote.book = quoteBook(quote)?.id || quote.book;
    out.quotes.push(quote);
  }
  return out;
}

async function importBackup(file) {
  let data;
  try {
    if (file.size > BACKUP_LIMIT) throw new Error("boyut");
    data = readBackup(await file.text());
  } catch {
    return alert("Bu dosya geçerli bir Librarium yedeği değil.");
  }
  const { found, lost, ...payload } = data;
  try {
    await post("api/import", payload, false);
    await loadRecords();
  } catch {
    return alert("Yedek kaydedilemedi. Paneli yeniden başlatıp tekrar dene.");
  }
  renderSidebar();
  renderBooks();
  toast(`Yedek işlendi: ${found} kitap, ${payload.quotes.length} yeni alıntı.`
    + (lost ? ` ${lost} kitap bu arşivde yok; kitapları ekleyip yedeği yeniden yükle.` : ""));
}

/* ---------- Alıntı defteri ---------- */

const QUOTE_LIMIT = 1500;
const quoteBook = (q) => findBook({ id: q.book, file: q.file, title: q.title, author: q.author, series: "" });

function quoteNodes() {
  if (!journal.quotes.length) return [el("p", { className: "note",
    textContent: "Defter boş. Okurken bir cümleyi seç ve “Sözü mühürle” düğmesine bas." })];
  return journal.quotes.toSorted((a, b) => b.created - a.created).map((q) => {
    const book = quoteBook(q);
    return el("article", { className: "quote" }, el("blockquote", { textContent: q.text }),
      el("p", {}, el("b", { textContent: q.title }),
        [q.author, q.label !== q.author && q.label, new Date(q.created).toLocaleDateString("tr")].filter(Boolean).map((s) => " · " + s).join("")),
      el("div", { className: "actions" },
        el("button", { textContent: "Kaynağa git", disabled: !book, title: book ? "" : "Kitap bu arşivde yok",
          onclick: () => openBook(book, q) }),
        el("button", { textContent: "Kart indir", onclick: () => quoteCard(q) }),
        el("button", { textContent: "Sil", onclick: () => removeQuote(q) })));
  });
}

async function removeQuote(q) {
  if (!confirm("Bu alıntı defterden silinsin mi?")) return;
  try {
    await post("api/journal", { remove: q.id });
  } catch {
    return toast("Alıntı silinemedi.");
  }
  journal.quotes = journal.quotes.filter((x) => x !== q);
  renderSidebar();
  renderBooks();
}

let picked = null; // okuyucuda seçili metin: { text, offset, length }
function readSelection() {
  const selection = ready && frame.contentWindow.getSelection();
  const text = selection ? selection.toString().replace(/[^\S\n]+/g, " ").replace(/\s*\n\s*/g, "\n").trim() : "";
  picked = null;
  if (text.length > 1) {
    const range = selection.getRangeAt(0);
    const before = frame.contentDocument.createRange();
    before.setStart(frame.contentDocument.body, 0);
    before.setEnd(range.startContainer, range.startOffset);
    picked = { text, offset: before.toString().length, length: range.toString().length };
  }
  $("#seal").hidden = !picked;
}

async function sealQuote() {
  if (!picked) return;
  if (picked.text.length > QUOTE_LIMIT) return toast(`Bir mühür en çok ${QUOTE_LIMIT} karakter alır; daha kısa bir bölüm seç.`);
  const { id: book, file, title, author } = current.book;
  const quote = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 10), ...picked, book, file, title, author,
    chapter: current.index, label: chapterLabel(current.index), created: Date.now() };
  try {
    await post("api/journal", { quote });
  } catch {
    return toast("Mühür kaydedilemedi. Paneli yeniden başlatıp tekrar dene.");
  }
  journal.quotes.push(quote);
  frame.contentWindow?.getSelection()?.removeAllRanges();
  $("#seal").hidden = true;
  paintQuotes();
  toast("Söz mühürlendi. Alıntı defterinde bulabilirsin.");
}

// Metni verilen alana sığan en büyük punto ile satırlara böler
function fitText(g, text, font, width, height, size, least, lead) {
  for (; ; size -= 2) {
    g.font = font(size);
    const lines = [];
    for (const part of text.split("\n")) {
      let line = "";
      for (let word of part.split(" ")) {
        if (line && g.measureText(line + " " + word).width > width) { lines.push(line); line = ""; }
        while (g.measureText(word).width > width) { // satıra sığmayan tek sözcük
          let cut = word.length - 1;
          while (cut > 1 && g.measureText(word.slice(0, cut)).width > width) cut--;
          lines.push(word.slice(0, cut));
          word = word.slice(cut);
        }
        line = line ? line + " " + word : word;
      }
      lines.push(line);
    }
    if (lines.length * size * lead <= height || size <= least) return { lines, size, step: size * lead };
  }
}

function drawIcon(g, name, x, y, scale) {
  g.save();
  g.translate(x, y);
  g.scale(scale, scale);
  for (const node of $("#i-" + name).children) {
    const at = (key) => Number(node.getAttribute(key));
    const path = new Path2D(node.getAttribute("d") || undefined);
    if (node.localName === "circle") path.arc(at("cx"), at("cy"), at("r"), 0, 7);
    g.stroke(path);
  }
  g.restore();
}

async function drawCard(q) {
  await document.fonts.load("700 40px Cinzel").catch(() => {});
  const W = 1080, H = 1350, gold = "#d9b45b";
  const canvas = el("canvas", { width: W, height: H });
  const g = canvas.getContext("2d");
  const glow = g.createRadialGradient(W / 2, H * .42, 80, W / 2, H * .42, H * .72);
  glow.addColorStop(0, "#35120e");
  glow.addColorStop(.6, "#150c0a");
  glow.addColorStop(1, "#080706");
  g.fillStyle = glow;
  g.fillRect(0, 0, W, H);

  const metal = g.createLinearGradient(0, 0, W, H);
  ["#f3dc95", "#b8892f", "#f3dc95", "#8a6420"].forEach((c, i) => metal.addColorStop(i / 3, c));
  g.strokeStyle = metal;
  g.lineCap = g.lineJoin = "round";
  g.lineWidth = 6; g.strokeRect(36, 36, W - 72, H - 72);
  g.lineWidth = 2; g.strokeRect(54, 54, W - 108, H - 108);
  g.fillStyle = "#0a0908";
  for (const [x, y] of [[54, 54], [W - 54, 54], [54, H - 54], [W - 54, H - 54]]) {
    g.beginPath();
    g.moveTo(x, y - 34); g.lineTo(x + 34, y); g.lineTo(x, y + 34); g.lineTo(x - 34, y); g.closePath();
    g.fill(); g.lineWidth = 3; g.stroke();
    g.beginPath(); g.moveTo(x, y - 15); g.lineTo(x, y + 15); g.moveTo(x - 15, y); g.lineTo(x + 15, y); g.stroke();
  }
  g.lineWidth = 1.3;
  drawIcon(g, "skull", W / 2 - 54, 118, 4.5);

  const rule = (y) => {
    g.lineWidth = 2;
    g.beginPath(); g.moveTo(200, y); g.lineTo(W / 2 - 34, y); g.moveTo(W / 2 + 34, y); g.lineTo(W - 200, y); g.stroke();
    g.fillStyle = gold; g.font = "34px serif"; g.fillText("✠", W / 2, y + 12);
  };
  const write = (block, y, color) => { // y: metin bloğunun üst kenarı
    g.fillStyle = color;
    block.lines.forEach((line, i) => g.fillText(line, W / 2, y + block.size + i * block.step));
  };
  g.textAlign = "center";
  rule(276);
  const text = /^["“”„«'‘]/.test(q.text) ? q.text : `“${q.text}”`;
  const body = fitText(g, text, (s) => `italic ${s}px Georgia, "Times New Roman", serif`, 820, 690, 62, 20, 1.42);
  write(body, 320 + (690 - body.lines.length * body.step) / 2, "#efe5cd");
  rule(1050);
  // Başlık büyük harfe çevrilmez: dili bilinmeyen adda i/İ ayrımı yanlış çıkabilir
  const title = fitText(g, q.title, (s) => `600 ${s}px "Palatino Linotype", Palatino, Georgia, serif`, 820, 110, 50, 20, 1.2);
  write(title, 1086 + (110 - title.lines.length * title.step) / 2, "#f3dc95");
  if (q.author) write(fitText(g, q.author, (s) => `${s}px Georgia, serif`, 820, 40, 30, 14, 1.2), 1200, "#c9bd9f");
  g.font = "600 19px Cinzel, Georgia, serif";
  g.fillStyle = "#94886f";
  g.fillText("I M P E R I U M   L I B R A R I U M", W / 2, H - 78);
  return canvas;
}

async function quoteCard(q) {
  const canvas = await drawCard(q);
  const name = fold(q.title).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "librarium";
  canvas.toBlob((blob) => download(blob, `alinti-${name}.png`), "image/png");
}

/* ---------- Ortam sesi ---------- */

// Ses dosyası yok: her ses gürültü ve osilatörlerden üretilir
function noise(ctx, seconds, shape) {
  const buffer = ctx.createBuffer(1, seconds * ctx.sampleRate, ctx.sampleRate);
  shape(buffer.getChannelData(0), ctx.sampleRate);
  const source = ctx.createBufferSource();
  Object.assign(source, { buffer, loop: true });
  source.start();
  return source;
}
const hiss = (data) => { for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1; };

// Rastgele anlarda kısa, sönen çıtırtılar
const pops = (perSecond, decay, level) => (data, rate) => {
  for (let n = (data.length / rate) * perSecond; n > 0; n--) {
    const start = Math.floor(Math.random() * data.length);
    const length = rate * decay * (.3 + Math.random());
    const gain = level * Math.random() ** 3;
    for (let i = 0; i < length * 5; i++) data[(start + i) % data.length] += (Math.random() * 2 - 1) * gain * Math.exp(-i / length);
  }
};

function chain(ctx, source, out, gain, ...filters) {
  let node = source;
  for (const [type, frequency, Q = .7] of filters) {
    const filter = ctx.createBiquadFilter();
    filter.type = type; filter.frequency.value = frequency; filter.Q.value = Q;
    node = node.connect(filter);
  }
  const level = ctx.createGain();
  level.gain.value = gain;
  node.connect(level).connect(out);
  return level;
}

function sway(ctx, param, rate, depth) { // yavaş dalgalanma
  const lfo = ctx.createOscillator(), amount = ctx.createGain();
  lfo.frequency.value = rate; amount.gain.value = depth;
  lfo.connect(amount).connect(param);
  lfo.start();
}

const VOICES = {
  rain(ctx, out) {
    const bed = chain(ctx, noise(ctx, 7, hiss), out, .16, ["highpass", 500], ["lowpass", 5200]);
    sway(ctx, bed.gain, .07, .04);
    chain(ctx, noise(ctx, 5, hiss), out, .5, ["lowpass", 180]);
    chain(ctx, noise(ctx, 11, pops(60, .004, 1)), out, .5, ["bandpass", 2600, .8]);
  },
  candle(ctx, out) {
    chain(ctx, noise(ctx, 23, pops(4, .003, 1.6)), out, .8, ["highpass", 900], ["lowpass", 6500]);
    chain(ctx, noise(ctx, 17, pops(.7, .02, 1.6)), out, 1, ["bandpass", 420, 1]);
    const breath = chain(ctx, noise(ctx, 9, hiss), out, .22, ["lowpass", 260], ["highpass", 60]);
    sway(ctx, breath.gain, .23, .1);
  },
  drone(ctx, out) {
    const hall = ctx.createConvolver();
    const echo = ctx.createBuffer(2, 5 * ctx.sampleRate, ctx.sampleRate);
    for (const side of [0, 1]) {
      const data = echo.getChannelData(side);
      hiss(data);
      for (let i = 0; i < data.length; i++) data[i] *= (1 - i / data.length) ** 3;
    }
    hall.buffer = echo;
    hall.connect(out);
    // La minör org tabanı; koro sesi testere dalganın ünlü bantlarından süzülür
    [[55, .3], [82.41, .16], [110, .2], [164.81, .1], [220, .07], [261.63, .05]].forEach(([frequency, gain], i) => {
      for (const drift of [-4, 5]) {
        const pipe = ctx.createOscillator();
        pipe.type = "triangle"; pipe.frequency.value = frequency; pipe.detune.value = drift;
        pipe.start();
        const level = chain(ctx, pipe, hall, gain, ["lowpass", 900]);
        sway(ctx, level.gain, .03 + i * .013, gain * .4);
        if (i < 2) continue;
        const choir = ctx.createOscillator();
        choir.type = "sawtooth"; choir.frequency.value = frequency; choir.detune.value = drift * 2;
        choir.start();
        const vowel = chain(ctx, choir, hall, gain * .5, ["bandpass", 480, 4]);
        sway(ctx, vowel.gain, .05 + i * .017, gain * .4);
      }
    });
  },
};

let audio = null; // { ctx, out, levels: ad -> GainNode, sleep }
function ambience() {
  const wanted = current && !document.hidden ? prefs.sounds : [];
  if (!audio && !wanted.length) return;
  if (!audio) {
    const ctx = new AudioContext();
    audio = { ctx, levels: {}, out: ctx.createDynamicsCompressor() }; // üç ses üst üste binince patlamasın
    audio.out.connect(ctx.destination);
  }
  const { ctx, levels } = audio;
  for (const name of wanted) {
    if (levels[name] || !VOICES[name]) continue;
    levels[name] = ctx.createGain();
    levels[name].gain.value = 0;
    levels[name].connect(audio.out);
    VOICES[name](ctx, levels[name]);
  }
  for (const [name, level] of Object.entries(levels))
    level.gain.setTargetAtTime(wanted.includes(name) ? (prefs.volume / 10) ** 2 : 0, ctx.currentTime, .4);
  clearTimeout(audio.sleep);
  if (wanted.length) ctx.resume();
  else audio.sleep = setTimeout(() => ctx.suspend(), 2000); // kısılması bitince işlemciyi bırak
}
document.addEventListener("visibilitychange", ambience);

/* ---------- Okuyucu ---------- */

const frame = $("#page");
let restore = null; // yükleme sonrası gidilecek yer: { ratio }, { anchor } veya { offset, length }
let pin = null; // gidilen yer; sayfa çevrilene dek yeniden bölünen metinde de ekranda kalır
let ready = false;
let loaded = null; // bölüm yüklenince çözülecek söz (sayfa efekti bekler)
let turning = null; // süren sayfa çevirme efekti
// Bölüm ekran boyutunda sayfalara bölünür; view: o anki ekran, views: bölümdeki ekran sayısı
const pager = { view: 0, views: 1, perView: 1, step: 0, since: 0 };

const bookUrl = (path) =>
  `${BASE}book/${current.book.id}/${path.split("/").map(encodeURIComponent).join("/")}`;

let opening = 0; // indirme sürerken başka kitap seçilirse yalnızca sonuncusu açılır
async function openBook(book, target) {
  const ticket = ++opening;
  try {
    await window.prepareBook?.(book); // canlı sitede depodaki kitabı indirir
  } catch (err) {
    return alert(err.message);
  }
  if (ticket !== opening) return;
  const res = await fetch(`${BASE}api/book/${book.id}`);
  if (!res.ok) return alert("Makine ruhu direniyor: bu kitap açılamadı.");
  const detail = await res.json();
  if (!detail.spine.length) return alert("Bu kitapta okunacak bölüm yok.");
  const s = state[book.id] || {};
  // Okuyucudan sıradaki cilde geçilince geçmişe ikinci kayıt eklenmez
  if (current) flush();
  else history.pushState({ reading: true }, "");
  ready = false;
  current = { book, ...detail, index: 0, counted: new Set() };
  save(book.id, { opened: Date.now() });
  $("#library").hidden = true;
  $("#reader").hidden = false;
  $("#bookTitle").textContent = book.title;
  $("#chapterTitle").textContent = book.author;
  $("#reader").classList.remove("immersive");
  for (const id of ["#toc", "#find", "#settings", "#finish", "#seal"]) $(id).hidden = true;
  $("#findInput").value = "";
  findInBook();
  drawer(false);
  document.title = book.title;
  $("#done").classList.toggle("on", !!s.done);
  renderToc();
  goTo(Math.min((target || s).chapter || 0, detail.spine.length - 1), target || { ratio: s.ratio || 0 });
  ambience();
}

function closeBook() {
  if (!current) return;
  flush();
  current = null;
  ready = false;
  loaded?.();
  ambience();
  frame.src = "about:blank";
  $("#reader").hidden = true;
  $("#library").hidden = false;
  document.title = "Imperium Librarium";
  renderSidebar();
  renderBooks();
}

function goTo(index, target = { ratio: 0 }) {
  if (!current || index < 0 || index >= current.spine.length) return;
  if (index === current.index && ready) {
    showPage(targetView(target));
    return flush();
  }
  flush();
  ready = false;
  $("#seal").hidden = true;
  current.index = index;
  restore = target;
  const url = bookUrl(current.spine[index]);
  // replace(): bölüm geçişleri tarayıcı geçmişine eklenmesin
  frame.contentWindow.location.replace(url);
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

// Bölüm metninin başından itibaren sayılan karakter aralığı
function rangeAt({ offset, length }) {
  const doc = frame.contentDocument;
  const walker = doc.createTreeWalker(doc.body, TEXT_NODES);
  const range = doc.createRange();
  let at = 0, found = false;
  for (let node; (node = walker.nextNode()); at += node.length) {
    if (!found && offset < at + node.length) {
      range.setStart(node, offset - at);
      found = true;
    }
    if (found && offset + length <= at + node.length) {
      range.setEnd(node, offset + length - at);
      return range;
    }
  }
  return null;
}

// İşaretler metne dokunmadan çizilir (destek yoksa yalnızca renk eksik kalır)
function paint(name, ranges) {
  const { Highlight, CSS } = frame.contentWindow;
  if (Highlight && CSS.highlights) CSS.highlights.set(name, new Highlight(...ranges));
}

function paintQuotes() {
  paint("panel-quote", journal.quotes.filter((q) => q.chapter === current.index && q.book === current.book.id)
    .map(rangeAt).filter(Boolean));
}

function targetView(target) {
  pin = null;
  const node = target.anchor && frame.contentDocument.getElementById(target.anchor);
  if (node) return viewOfNode(node);
  const range = target.length && rangeAt(target);
  const rect = range && [...range.getClientRects()].find((r) => r.width);
  if (!rect) return Math.round((target.ratio || 0) * (pager.views - 1));
  pin = target;
  paint("panel-hit", [range]);
  return viewOf(rect.left);
}

function showPage(view) {
  pager.since = Date.now();
  pager.view = clamp(view, 0, pager.views - 1);
  const body = frame.contentDocument.body;
  body.style.transform = `translateX(${-pager.view * pager.step}px)`;
  showProgress();
}

function repaginate(keep = ratio()) {
  layout();
  countViews();
  showPage(targetView(pin || { ratio: keep }));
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
  mark("#themeBar", prefs.theme);
  $('meta[name="theme-color"]').content = getComputedStyle(document.body).getPropertyValue("--bg").trim();
  mark("#fonts", prefs.serif ? "serif" : "sans");
  mark("#leads", prefs.lead);
  mark("#effects", prefs.effect ? "on" : "off");
  $("#sizeOut").textContent = prefs.size;
  $("#widthOut").textContent = prefs.width;
  $("#volumeOut").textContent = prefs.volume;
  for (const b of $("#sounds").children) {
    const on = prefs.sounds.includes(b.dataset.value);
    b.classList.toggle("on", on);
    b.ariaPressed = on;
  }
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
    ::highlight(panel-quote) { text-decoration:underline 2px ${v("--accent")}; }
    ::highlight(panel-hit) { background-color:${v("--accent")}; color:${v("--bg")}; }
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
  doc.addEventListener("selectionchange", readSelection);
  let selecting = false; // seçimi bırakmak için yapılan tıklama sayfa çevirmesin
  doc.addEventListener("pointerdown", () => { selecting = !!picked; });
  doc.addEventListener("click", (e) => {
    const link = e.target.closest("a");
    const href = link && (link.getAttribute("href") || link.getAttribute("xlink:href"));
    if (!href) {
      // Sol kenar: önceki sayfa, sağ kenar: sonraki, orta: telefonda çubukları gizle/göster
      if (closePanels() || selecting || frame.contentWindow.getSelection().toString()) return;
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
    if (!touch || !ready || picked) return;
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
    layout();
    countViews();
    showPage(targetView(restore || {}));
    paintQuotes();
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
  if (index >= 0) goTo(index, anchor ? { anchor } : { ratio: 0 });
}

/* ---------- Kitap içinde arama ---------- */

const TEXT_NODES = NodeFilter.SHOW_TEXT | NodeFilter.SHOW_CDATA_SECTION;
const BLOCKS = "p,div,li,h1,h2,h3,h4,h5,h6,blockquote,td,th,section,body";

// Harf -> [aksanı korunmuş, aksansız]. "I/İ/ı/i" tek harf sayılır: IMPERIUM, imperium ve İmperium eşleşir
const letters = new Map();
function letter(c) {
  let pair = letters.get(c);
  if (!pair) {
    const exact = c.normalize("NFC").toLocaleLowerCase("tr").replace(/ı/g, "i").replace(/[’‘ʼ]/g, "'").replace(/[“”„]/g, '"');
    const plain = exact.normalize("NFD").replace(/\p{M}/gu, "");
    letters.set(c, pair = [exact, plain.length === exact.length ? plain : exact]);
  }
  return pair;
}

// Aranabilir metin; map her harfin bölüm metnindeki yerini, show özgün yazımını tutar
function foldText(chunks) {
  const exact = [], plain = [], show = [], map = [];
  const put = (e, p, original, at) => {
    for (let i = 0; i < e.length; i++) {
      exact.push(e[i]); plain.push(p[i]); show.push(i ? "" : original); map.push(at);
    }
  };
  for (const [text, at] of chunks) {
    for (const { 0: c, index } of text.matchAll(/\s+|\u00ad|\P{M}\p{M}*/gu)) {
      if (c === "\u00ad") continue; // görünmeyen heceleme işareti
      if (c.trim()) put(...letter(c), c, at + index);
      else if (exact.at(-1) !== " ") put(" ", " ", " ", at + index);
    }
  }
  return { exact: exact.join(""), plain: plain.join(""), show, map };
}

function* textChunks(body) {
  const walker = body.ownerDocument.createTreeWalker(body, TEXT_NODES | NodeFilter.SHOW_ELEMENT);
  let at = 0, block = null;
  for (let node; (node = walker.nextNode());) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      if (node.localName === "br") yield [" ", at];
      continue;
    }
    const parent = node.parentElement;
    if (parent.closest(BLOCKS) !== block) yield [" ", at]; // paragraflar birbirine yapışmasın
    block = parent.closest(BLOCKS);
    if (!parent.closest("style, script")) yield [node.data, at];
    at += node.length;
  }
}

async function chapterText(path) {
  const res = await fetch(bookUrl(path));
  if (!res.ok) return null;
  const type = res.headers.get("Content-Type").includes("xhtml") ? "application/xhtml+xml" : "text/html";
  const { body } = new DOMParser().parseFromString(await res.text(), type);
  return body && foldText(textChunks(body));
}

const FIND_LIMIT = 300;
async function findInBook() {
  const query = $("#findInput").value.trim();
  const book = current;
  const list = $("#findList"), note = $("#findNote");
  list.replaceChildren();
  note.textContent = "";
  if (!query) return;
  const word = foldText([[query, 0]]);
  if (word.exact.length < 2) { note.textContent = "En az iki harf yaz."; return; }
  if (!book.texts) note.textContent = "Kitap taranıyor…";
  book.texts ||= Promise.all(book.spine.map((path) => chapterText(path).catch(() => null)));
  const texts = await book.texts;
  if (current !== book || $("#findInput").value.trim() !== query) return; // bu arada yeni arama yapıldı
  // Aksanlı yazılan sözcük aynen aranır ("kül"); aksansız yazılan ikisini de bulur ("kul")
  const kind = word.exact === word.plain ? "plain" : "exact";
  const nodes = [];
  let total = 0;
  texts.forEach((text, chapter) => {
    if (!text) return;
    let first = true;
    for (let i = -1; (i = text[kind].indexOf(word[kind], i + 1)) >= 0; i += word[kind].length - 1) {
      if (++total > FIND_LIMIT) continue;
      if (first) nodes.push(el("p", { className: "label", textContent: chapterLabel(chapter) }));
      first = false;
      const end = i + word[kind].length;
      const target = { offset: text.map[i], length: text.map[end - 1] + text.show[end - 1].length - text.map[i] };
      const cut = (a, b) => text.show.slice(Math.max(0, a), b).join("");
      const before = i > 40 ? "…" + cut(i - 40, i).replace(/^\S*\s/, "") : cut(0, i); // yarım sözcük gösterme
      const after = end + 60 < text.show.length ? cut(end, end + 60).replace(/\s\S*$/, "") + "…" : cut(end);
      nodes.push(el("button", { onclick: () => {
        if (narrow.matches) $("#find").hidden = true;
        goTo(chapter, target);
      } }, before, el("mark", { textContent: cut(i, end) }), after));
    }
  });
  list.replaceChildren(...nodes);
  note.textContent = !total ? "Auspex bu kitapta iz bulamadı."
    : `${total} iz bulundu` + (total > FIND_LIMIT ? `, ilk ${FIND_LIMIT} tanesi listelendi` : "");
}

function toggleSide(id) {
  const open = $(id).hidden;
  for (const other of ["#toc", "#find", "#settings"]) $(other).hidden = true;
  $(id).hidden = !open;
  if (!open) return;
  if (id === "#toc") $("#tocList .on")?.scrollIntoView({ block: "center" });
  if (id === "#find") $("#findInput").select();
}

/* ---------- Kitabın sonu ---------- */

function markDone(done) {
  save(current.book.id, done ? { done, finished: Date.now() } : { done });
  $("#done").classList.toggle("on", done);
}

function finishBook() {
  const { book } = current;
  if (!state[book.id]?.done) markDone(true);
  closePanels();
  const next = nextBook(book);
  const box = el("div", {}, el("i", { className: "insignia" }, icon("laurel")),
    el("h3", { textContent: "Yemin tamamlandı" }), el("p", { textContent: book.title }));
  if (next) {
    const row = el("div", { className: "next" }, el("span", {}, el("small", { textContent: "Sıradaki cilt" }),
      el("b", { textContent: next.title }),
      el("small", { textContent: [next.series, next.number && `${Number(next.number)}. cilt`].filter(Boolean).join(" · ") })));
    if (next.cover) row.prepend(coverImage(next, { loading: "eager" }));
    box.append(row, el("button", { className: "primary", onclick: () => openBook(next) },
      icon("open"), el("span", { textContent: state[next.id]?.opened ? "Sefere devam et" : "Sefere başla" })));
  }
  box.append(el("div", { className: "actions" },
    el("button", { textContent: "Arşive dön", onclick: () => history.back() }),
    el("button", { textContent: "Yemini geri al", onclick: () => { markDone(false); closePanels(); } }),
    el("button", { textContent: "Kapat", onclick: closePanels })));
  $("#finish").replaceChildren(box);
  $("#finish").hidden = false;
  box.querySelector("button").focus();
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

// Fihristte olmayan bölüm, kendinden önceki başlığa aittir
function chapterLabel(index) {
  for (let i = index; i >= 0; i--) {
    const entry = current.toc.find((t) => t.path === current.spine[i]);
    if (entry) return entry.label;
  }
  return `${index + 1}. bölüm`;
}

function markToc() {
  const path = current.spine[current.index];
  for (const b of $("#tocList").children) b.classList.toggle("on", b.dataset.path === path);
  const entry = current.toc.find((t) => t.path === path);
  $("#chapterTitle").textContent = entry ? entry.label : current.book.author;
}

function closePanels() {
  // Geniş ekranda fihrist ve arama metnin yanında açık kalır
  const open = ["#settings", "#finish", ...(narrow.matches ? ["#toc", "#find"] : [])].filter((id) => !$(id).hidden);
  for (const id of open) $(id).hidden = true;
  return open.length > 0;
}

function turn(dir) {
  if (!ready || !$("#finish").hidden) return;
  if (dir > 0) countPage();
  const edge = dir > 0 ? pager.view === pager.views - 1 : pager.view === 0;
  if (edge && !current.spine[current.index + dir]) return dir > 0 ? finishBook() : undefined;
  pin = null;
  paint("panel-hit", []);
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
  if (!current) return;
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f") {
    e.preventDefault(); // tarayıcının araması yalnızca açık bölümü görür
    if ($("#find").hidden) toggleSide("#find");
    return $("#findInput").select();
  }
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.target === $("#findInput")) {
    if (e.key === "Escape") toggleSide("#find");
    return;
  }
  if (e.key === " " && e.target.closest?.("#toc, #find, #settings, #finish, #seal")) return; // boşluk odaktaki düğmeye basar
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
  ambience();
  if (keep !== null) repaginate(keep);
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

$("#back").onclick = () => history.back();
$("#tocBtn").onclick = () => toggleSide("#toc");
$("#findBtn").onclick = () => toggleSide("#find");
$("#settingsBtn").onclick = () => {
  if (narrow.matches) $("#toc").hidden = $("#find").hidden = true;
  $("#settings").hidden = !$("#settings").hidden;
};
let findTimer;
$("#findInput").oninput = () => { clearTimeout(findTimer); findTimer = setTimeout(findInBook, 250); };
$("#seal").onpointerdown = (e) => e.preventDefault(); // seçim kaybolmasın
$("#seal").onclick = sealQuote;
$("#backupFile").onchange = (e) => {
  const [file] = e.target.files;
  if (file) importBackup(file);
  e.target.value = "";
};
$("#smaller").onclick = () => setPref({ size: clamp(prefs.size - 1, 13, 34) });
$("#bigger").onclick = () => setPref({ size: clamp(prefs.size + 1, 13, 34) });
$("#narrower").onclick = () => setPref({ width: clamp(prefs.width - 4, 26, 70) });
$("#wider").onclick = () => setPref({ width: clamp(prefs.width + 4, 26, 70) });
for (const [group, patch] of [
  ["#themes", (v) => ({ theme: v })],
  ["#themeBar", (v) => ({ theme: v })],
  ["#fonts", (v) => ({ serif: v === "serif" })],
  ["#leads", (v) => ({ lead: Number(v) })],
  ["#effects", (v) => ({ effect: v === "on" })],
]) {
  for (const b of $(group).children) b.onclick = () => setPref(patch(b.dataset.value));
}
for (const b of $("#sounds").children) b.onclick = () => {
  const { value } = b.dataset;
  setPref({ sounds: prefs.sounds.includes(value) ? prefs.sounds.filter((s) => s !== value) : [...prefs.sounds, value] });
};
$("#softer").onclick = () => setPref({ volume: clamp(prefs.volume - 1, 1, 10) });
$("#louder").onclick = () => setPref({ volume: clamp(prefs.volume + 1, 1, 10) });
$("#menuBtn").onclick = () => drawer(true);
$("#drawerScrim").onclick = () => drawer(false);
narrow.addEventListener("change", () => {
  drawer(false);
  $("#reader").classList.remove("immersive");
  applyStyle();
  if (current && ready) repaginate();
});
$("#done").onclick = () => {
  if (!state[current.book.id]?.done) return finishBook();
  markDone(false);
  closePanels();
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

async function loadRecords() {
  const get = (u) => fetch(BASE + u);
  const [s, j] = await Promise.all([get("api/state"), get("api/journal")]);
  state = await s.json();
  // missing: arka planda bu özellikleri tanımayan eski panel çalışıyor
  journal = { days: {}, quotes: [], ...(j.ok ? await j.json() : { missing: true }) };
}

(async function start() {
  applyStyle();
  [books] = await Promise.all([fetch(BASE + "api/library").then((r) => r.json()), loadRecords()]);
  for (const b of books) b.search = fold(`${b.title} ${b.author} ${b.series} ${b.universe}`);
  renderSidebar();
  renderBooks();
  const { url } = await fetch(BASE + "api/phone").then((r) => (r.ok ? r.json() : {}));
  if (url) {
    $("#phone a").textContent = $("#phone a").href = url;
    $("#phone").hidden = false;
  }
})();
