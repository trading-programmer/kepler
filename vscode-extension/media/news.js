// News: the orbit's News station — the morning edition (assistant/edition.js) as an old broadsheet: a blackletter
// masthead with the year, the number and the weather in its ears, the contents beside the page, each page set in
// columns with a drop cap. An edition written in two languages has a switch in the masthead's ear (the choice kept in
// this browser); the paper's printed words follow the page's language. Left/right arrows (or a swipe) turn the pages,
// the days before are a click back. Read only: the orbit's host sends the newest edition (orbit:news) and a day asked
// for (orbit:newsDay). Today's edition not out yet though due (`pending`: waiting for the work network, or at the
// press): the paper says so, and the last one is a click away. The teams' pages (from their Jira stories) stand under
// their own heading in the contents. Its style: media/news.css.
//
// mountNews({ root, post, active, changed }): root the station's element (a .nw); post(message) to the host; active()
// whether it shows; changed() after the language was switched (the News widget follows). It returns { render,
// receive(latest), day(message), open(pageKey), lang() }.
function mountNews({ root, post, active, changed = () => {} }) {
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const inline = (t) => esc(t)
  .replace(/`([^`]+)`/g, "<code>$1</code>")
  .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
  .replace(/(^|[^*\w])\*([^*\n]+)\*/g, "$1<i>$2</i>")
  .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="#" data-url="$2">$1</a>');
// A page's markdown: its title (# …) is the masthead's; any other heading a story's (the front page's "## ", a desk's
// "### ").
function md(src) {
  let html = "", list = false;
  for (const l of String(src ?? "").replace(/\r/g, "").split("\n")) {
    const h = /^(#{1,4})\s+(.*)$/.exec(l), li = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(l);
    if (li) { if (!list) { html += "<ul>"; list = true; } html += `<li>${inline(li[1])}</li>`; continue; }
    if (list) { html += "</ul>"; list = false; }
    if (h) { if (h[1].length > 1) html += `<h4>${inline(h[2])}</h4>`; }
    else if (l.trim()) html += `<p>${inline(l)}</p>`;
  }
  return list ? html + "</ul>" : html;
}
// The front page apart: its weather (the "## Weather" section, in the page's language) goes to the masthead's ear, its
// headline story's heading over the page — the rest is the page.
function frontParts(body, headline) {
  const lines = String(body ?? "").replace(/\r/g, "").split("\n");
  let weather = "", out = [], inWeather = false, headlineDropped = false;
  for (const l of lines) {
    const h = /^#{2,4}\s+(.*)$/.exec(l);
    if (h) {
      inWeather = /^(wetter|weather)\b/i.test(h[1].trim());
      if (inWeather) continue;
      if (!headlineDropped && h[1].trim() === headline) { headlineDropped = true; continue; }
    }
    if (inWeather) { if (l.trim() && !weather) weather = l.replace(/\*\*/g, "").trim(); continue; }
    out.push(l);
  }
  return { weather, body: out.join("\n") };
}
// The paper's own printed words in each language it can be written in.
const T = {
  en: { locale: "en-GB", title: "The Morning Orbit", contents: "Contents", quiet: "No news", no: "No.",
    issue: (t) => `Edition ${t}`, since: (t) => `News since ${t}`, world: "Your morning paper", prev: "Previous day", next: "Next day",
    page: (i, n) => `Page ${i} of ${n}`, teams: "From the teams", today: "Today",
    pending: { network: ["Today's edition is waiting for journalistic input.", "It goes to press as soon as the work network is up."],
      press: ["Today's edition is at the press.", "The newsroom is still writing — it will be out shortly."] },
    meanwhile: (d) => `Meanwhile: the edition of ${d} ›` },
  de: { locale: "de-DE", title: "Der Morgenkurier", contents: "Inhalt", quiet: "Ohne Meldung", no: "Nr.",
    issue: (t) => `Ausgabe ${t} Uhr`, since: (t) => `Meldungen seit ${t} Uhr`, world: "Ihre Morgenzeitung", prev: "Vortag", next: "Folgetag",
    page: (i, n) => `Seite ${i} von ${n}`, teams: "Aus den Teams", today: "Heute",
    pending: { network: ["Die heutige Ausgabe wartet auf journalistischen Input.", "Sobald das Arbeitsnetz steht, geht sie in Druck."],
      press: ["Die heutige Ausgabe ist im Druck.", "Die Redaktion schreibt noch — sie liegt gleich bereit."] },
    meanwhile: (d) => `Bis dahin: die Ausgabe vom ${d} ›` },
};
// The station's own words (not the paper's), English.
const UI = { loading: "Fetching the edition…", none: "No edition yet — the first comes with the next morning briefing." };
const LANG_KEY = "kepler.news.lang";
let preferred = null; // the language picked in the switch, or null: each edition's own
try { preferred = localStorage.getItem(LANG_KEY); } catch { /* no storage: each edition's own */ }
// The language an edition is shown in: the one picked when it has it, else the one it was written in.
const langOf = (e) => (e?.langs?.includes(preferred) ? preferred : e?.primary ?? preferred ?? "en");
let lang = "en"; // the language of what is shown now (render sets it)
const t = () => T[lang] ?? T.en;
const at = (date) => new Date(`${date}T12:00:00`);
const longDay = (date) => at(date).toLocaleDateString(t().locale, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const shortDay = (date) => at(date).toLocaleDateString(t().locale, { weekday: "short", day: "numeric", month: "short" });
const clock = (iso) => new Date(iso).toLocaleTimeString(t().locale, { hour: "2-digit", minute: "2-digit" });
const stamp = (iso) => new Date(iso).toLocaleString(t().locale, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
// The issue's number: the day of its year.
const number = (date) => Math.round((at(date) - new Date(`${date.slice(0, 4)}-01-01T12:00:00`)) / 86400_000) + 1;

let latest = undefined;          // { edition, days, pending }: undefined not read yet
let shownDate = null, picked = null, page = 0; // a day asked for (null: the newest) and its edition once here
let readOld = false;             // today's pending: the newest edition read anyway
let lastKey = "";

// No header or footer element: the chat's style (session.html) lays every one out as its bar.
root.innerHTML = `<div class="nw-paper" lang="en"><div class="nw-mast"></div><div class="nwgrid"><nav class="nw-toc"></nav><article class="nw-page"></article></div></div>`;
const $ = (s) => root.querySelector(s);
const paperEl = $(".nw-paper"), mastEl = $(".nw-mast"), tocEl = $(".nw-toc"), pageEl = $(".nw-page");

const edition = () => (shownDate ? picked : latest?.edition) ?? null;
const days = () => latest?.days ?? [];
// The edition in the language it is shown in.
const sideOf = (e) => (e ? e[langOf(e)] ?? null : null);
const pendingShown = () => !!latest?.pending && !shownDate && !readOld;
const TODAY = "today"; // the pending edition's day button
const isoToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

// e: the edition shown, or for a pending day { date, pending }; right: the right ear (the weather, else when it came).
function mast(e, right) {
  const ds = days(), i = e ? ds.indexOf(e.date) : -1;
  // A pending day stands before the newest edition; the newest, while today is pending, has today after it.
  const older = e?.pending ? ds[0] ?? null : i >= 0 && i < ds.length - 1 ? ds[i + 1] : null;
  const newer = e?.pending ? null : i > 0 ? ds[i - 1] : latest?.pending && i === 0 ? TODAY : null;
  const langs = e?.langs ?? [];
  const switcher = langs.length > 1 ? `<span class="nw-lang">${langs.map((l) => `<button type="button" data-lang="${l}" class="${l === lang ? "on" : ""}">${l.toUpperCase()}</button>`).join("")}</span>` : "";
  const place = latest?.paper?.place;
  return `<div class="nw-ears">
      <span>${e ? `${e.date.slice(0, 4)} · ${t().no} ${number(e.date)}${switcher ? " · " : ""}` : ""}${switcher}</span>
      <span>${e ? esc(`${place ? `${place}, ` : ""}${longDay(e.date)}`) : ""}</span>
      <span>${esc(right)}</span>
    </div>
    <h1 class="nw-title">${esc(latest?.paper?.name ?? t().title)}</h1>
    <div class="nw-band">
      <button type="button" data-day="${esc(older ?? "")}" ${older ? "" : "disabled"}>‹ ${esc(older ? shortDay(older) : t().prev)}</button>
      <span>${esc(e?.since ? t().since(stamp(e.since)) : t().world)}</span>
      <button type="button" data-day="${esc(newer ?? "")}" ${newer ? "" : "disabled"}>${esc(newer === TODAY ? t().today : newer ? shortDay(newer) : t().next)} ›</button>
    </div>`;
}

function toc(side) {
  const firstTeam = side.pages.findIndex((p) => p.team);
  const rows = side.pages.map((p, i) => `${i === firstTeam ? `<div class="nw-sub">${esc(t().teams)}</div>` : ""}<button type="button" class="nw-tr${i === page ? " on" : ""}" data-page="${i}">
      <span class="nw-tl"><span class="nw-tk">${esc(p.title)}</span><span class="nw-dots"></span><span class="nw-pg">${i + 1}</span></span>
      <span class="nw-th">${esc(p.headline)}</span></button>`).join("");
  return `<div class="nw-th5">${esc(t().contents)}</div>${rows}${side.quiet.length ? `<div class="nw-quiet"><b>${esc(t().quiet)}</b> ${esc(side.quiet.join(" · "))}</div>` : ""}`;
}

function article(side, p, body) {
  const n = side.pages.length;
  return `<div class="nw-kicker">${esc(p.title)}${p.repos?.length ? ` <span>· ${esc(p.repos.join(" · "))}</span>` : ""}</div>
    <h2 class="nw-head${p.key === "front" ? " lead" : ""}">${esc(p.headline)}</h2>
    <div class="nw-cols">${md(body)}</div>
    <div class="nw-turn">
      <button type="button" data-step="-1" ${page ? "" : "disabled"}>${page ? `‹ ${esc(side.pages[page - 1].title)}` : ""}</button>
      <span>${esc(t().page(page + 1, n))}</span>
      <button type="button" data-step="1" ${page < n - 1 ? "" : "disabled"}>${page < n - 1 ? `${esc(side.pages[page + 1].title)} ›` : ""}</button>
    </div>`;
}

function render() {
  if (!active()) return;
  const e = edition();
  const waiting = latest === undefined || (shownDate && picked === undefined);
  const pend = !waiting && pendingShown() ? latest.pending : null;
  lang = langOf(e ?? latest?.edition);
  const key = `${waiting}|${shownDate}|${page}|${e?.id}|${days().join()}|${lang}|${pend}|${latest?.paper?.name}|${latest?.paper?.place}`;
  if (key === lastKey) return;
  lastKey = key;
  root.classList.toggle("bare", waiting || !e || !!pend);
  const side = sideOf(e);
  paperEl.lang = lang; // hyphenation in the page's language
  tocEl.setAttribute("aria-label", t().contents);
  if (pend) {
    const [head, sub] = t().pending[pend] ?? t().pending.press;
    mastEl.innerHTML = mast({ date: isoToday(), pending: true }, "");
    tocEl.innerHTML = "";
    pageEl.innerHTML = `<div class="nw-pending"><div class="nw-pend-h">${esc(head)}</div><p>${esc(sub)}</p>
      ${days()[0] ? `<button type="button" data-day="${esc(days()[0])}">${esc(t().meanwhile(longDay(days()[0])))}</button>` : ""}</div>`;
    return;
  }
  if (waiting || !e) {
    mastEl.innerHTML = mast(e, "");
    tocEl.innerHTML = "";
    pageEl.innerHTML = `<p class="nw-empty">${esc(waiting ? UI.loading : latest?.next ? `No edition yet — the first comes out ${new Date(latest.next).toLocaleString([], { weekday: "long", hour: "2-digit", minute: "2-digit" })}.` : UI.none)}</p>`;
    return;
  }
  page = Math.min(page, side.pages.length - 1);
  const p = side.pages[page];
  // The weather stands in the ear on every page of the day.
  const front = frontParts(side.pages[0].body, side.pages[0].headline);
  mastEl.innerHTML = mast(e, front.weather || t().issue(clock(e.generatedAt)));
  tocEl.innerHTML = toc(side);
  pageEl.innerHTML = article(side, p, p.key === "front" ? front.body : p.body);
  root.scrollTop = 0;
}

function turn(step) {
  const side = sideOf(edition());
  if (!side) return;
  const next = Math.max(0, Math.min(side.pages.length - 1, page + step));
  if (next !== page) { page = next; render(); }
}
function goDay(date) {
  if (!date) return;
  page = 0;
  if (date === TODAY) { shownDate = null; picked = null; readOld = false; render(); return; }
  if (date === latest?.edition?.date) { shownDate = null; picked = null; readOld = true; render(); return; }
  shownDate = date; picked = undefined;
  post({ type: "orbit:newsDay", date });
  render();
}

root.addEventListener("click", (ev) => {
  const a = ev.target.closest("a[data-url]");
  if (a) { ev.preventDefault(); post({ type: "orbit:openLink", url: a.dataset.url }); return; }
  const b = ev.target.closest("button");
  if (!b || b.disabled) return;
  if (b.dataset.page != null) { page = Number(b.dataset.page); render(); return; }
  // The same page in the other language, by its key.
  if (b.dataset.lang) {
    const key = sideOf(edition())?.pages[page]?.key;
    preferred = b.dataset.lang;
    page = Math.max(0, sideOf(edition())?.pages.findIndex((x) => x.key === key) ?? 0);
    try { localStorage.setItem(LANG_KEY, preferred); } catch { /* kept for this page only */ }
    render();
    changed();
    return;
  }
  if (b.dataset.step) { turn(Number(b.dataset.step)); return; }
  if (b.dataset.day != null) goDay(b.dataset.day);
});
// ← → turn the pages while the station shows and nothing is typed in.
document.addEventListener("keydown", (ev) => {
  if (!active() || ev.altKey || ev.ctrlKey || ev.metaKey || (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight")) return;
  if (ev.target.closest?.("input, textarea, [contenteditable=true]")) return;
  ev.preventDefault();
  turn(ev.key === "ArrowLeft" ? -1 : 1);
});
// A swipe across the page turns it (the phone, the tablet).
let swipe = null;
pageEl.addEventListener("pointerdown", (ev) => { swipe = ev.pointerType === "mouse" ? null : { x: ev.clientX, y: ev.clientY }; });
pageEl.addEventListener("pointerup", (ev) => {
  if (!swipe) return;
  const dx = ev.clientX - swipe.x, dy = ev.clientY - swipe.y;
  swipe = null;
  if (Math.abs(dx) > 60 && Math.abs(dy) < 40) turn(dx < 0 ? 1 : -1);
});

return {
  render,
  receive(data) {
    const was = latest?.edition?.id;
    latest = data ?? { edition: null, days: [], pending: null };
    if (!shownDate && was && was !== latest.edition?.id) { page = 0; readOld = false; } // a new morning: its front page
    render();
  },
  day(m) { if (m.date === shownDate) { picked = m.data?.edition ?? null; render(); } },
  // The page of the newest edition with that key (the widget's rows), else its front page.
  open(key) {
    shownDate = null; picked = null; readOld = true; // the widget's rows are the newest edition's
    const i = sideOf(latest?.edition)?.pages.findIndex((p) => p.key === key) ?? -1;
    page = Math.max(0, i);
    lastKey = "";
    render();
  },
  // The language the newest edition shows in (the News widget's).
  lang: () => langOf(latest?.edition),
};
}
