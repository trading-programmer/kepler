// Research: the orbit's Research station, a search box for everything the assistant can reach. A question or a term —
// the hits of every source as they come (the knowledge net, the atlas, the repos' git, and the sources plugins add such
// as Confluence and Jira; one that is not set up says so), Claude's write-up of what is worth knowing beside them, each point with
// its sources ([N1], [A2], … — a click opens the page, the file at its line, or shows the fact), "Dig deeper" for a
// reading run that looks further itself, and the recent ones. assistant/research.js does the work; the orbit's host follows
// it. Its style: media/research.css.
//
// mountResearch({ root, post, active }): root the station's element (an .rs); post(m) to the host — { type:
// "orbit:researchStart", q }, "orbit:researchOpen" { id }, "orbit:researchDeep" { id }, "orbit:openLink" { url },
// "openFile" { path, line }; active() whether it shows. It returns { render, receive(research), list(items), search(q) }.
function mountResearch({ root, post, active }) {
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// A research names its own sources, the active plugins' among them: their order and labels come with it.
const orderOf = (r) => r?.order ?? Object.keys(r?.sources ?? {});
const labelOf = (r, s) => r?.labels?.[s] ?? s;
let cur = null;   // the research shown (pending: started, its id not known yet)
let items = [];   // the recent ones
let lastHtml = "";

root.innerHTML = `<form class="rs-top"><input class="rs-q" name="q" autocomplete="off" placeholder="A term or a question — billing-service, what does the invoice job do, who knows the payment gateway …">
  <button type="submit" class="btn primary">Research</button></form><div class="rs-body"></div>`;
const form = root.querySelector(".rs-top"), input = root.querySelector(".rs-q"), body = root.querySelector(".rs-body");

// The write-up's markdown: headings, bullets, bold, italics, code, links, and the refs as buttons.
function inline(t) {
  return esc(t)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*\w])\*([^*\n]+)\*/g, "$1<i>$2</i>")
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="#" data-url="$2">$1</a>')
    .replace(/\[([NAGCJ]\d+)\]/g, '<button type="button" class="rs-cite" data-ref="$1">$1</button>');
}
function md(src) {
  let html = "", list = false;
  for (const l of String(src ?? "").replace(/\r/g, "").split("\n")) {
    const h = /^(#{1,4})\s+(.*)$/.exec(l), li = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(l);
    if (li) { if (!list) { html += "<ul>"; list = true; } html += `<li>${inline(li[1])}</li>`; continue; }
    if (list) { html += "</ul>"; list = false; }
    if (h) html += `<h4>${inline(h[2])}</h4>`;
    else if (l.trim()) html += `<p>${inline(l)}</p>`;
  }
  return list ? html + "</ul>" : html;
}
const hitsOf = (r) => orderOf(r).flatMap((s) => r.sources?.[s]?.hits ?? []);
const hitByRef = (ref) => (cur ? hitsOf(cur).find((h) => h.ref === ref) : null);

function sourceBlock(r, s, src) {
  const state = src.state === "searching" ? '<span class="rs-wait">searching…</span>'
    : src.state === "unavailable" ? `<span class="rs-off" title="${esc(src.note)}">not set up</span>`
    : src.state === "failed" ? `<span class="rs-err" title="${esc(src.note)}">failed</span>`
    : `<span>${src.hits.length || "no"} hit${src.hits.length === 1 ? "" : "s"}</span>`;
  const hits = src.hits.map((h) => `<button type="button" class="rs-hit" data-ref="${esc(h.ref)}" title="${esc(h.text || h.title)}"><span class="rs-ref">${esc(h.ref)}</span>
    <span class="rs-ht"><b>${esc(h.title)}</b>${h.meta ? `<small>${esc(h.meta)}</small>` : ""}${h.text && s !== "net" ? `<small class="rs-tx">${esc(h.text)}</small>` : ""}</span></button>`).join("");
  return `<section class="rs-src${src.state === "unavailable" ? " off" : ""}"><div class="rs-sh"><b>${esc(labelOf(r, s))}</b>${state}</div>${hits}</section>`;
}
function statusLine(r) {
  if (r.status === "gathering") return "Searching the sources…";
  if (r.status === "writing") return "Writing up what was found…";
  if (r.status === "failed") return `Failed: ${r.error ?? "no reason given"}`;
  const n = hitsOf(r).length;
  return `${n} hit${n === 1 ? "" : "s"} · ${new Date(r.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`;
}
function deepBlock(r) {
  const d = r.deep;
  if (!d) return r.status === "done" ? `<div class="rs-deepbar"><button type="button" class="btn" data-rs-deep>Dig deeper</button><span class="hint">A reading run looks further itself, in the code and the docs — 1 to 3 minutes.</span></div>` : "";
  if (d.state === "running") return `<section class="rs-deep"><h4>Deeper</h4><p class="rs-wait">A reading run looks further, since ${new Date(d.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}…</p></section>`;
  if (d.state === "failed") return `<section class="rs-deep"><h4>Deeper</h4><p class="rs-err">${esc(d.error)}</p><button type="button" class="btn sm" data-rs-deep>Try again</button></section>`;
  return `<section class="rs-deep"><h4>Deeper</h4><div class="rs-md">${md(d.text)}</div></section>`;
}
function recentBlock() {
  if (!items.length) return "";
  return `<section class="rs-src rs-recent"><div class="rs-sh"><b>Recent</b></div>${items.map((i) => `<button type="button" class="rs-hit${cur?.id === i.id ? " on" : ""}" data-rs-open="${esc(i.id)}"><span class="rs-ht"><b>${esc(i.q)}</b><small>${esc(new Date(i.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))}</small></span></button>`).join("")}</section>`;
}

function render() {
  if (!active()) return;
  const r = cur;
  const html = !r ? `<div class="rsgrid"><div class="rs-main"><p class="rs-empty">Ask about a system, a service, a ticket, a person — the assistant looks in every source it can reach and writes what is worth knowing.</p></div><div class="rs-side">${recentBlock()}</div></div>`
    : `<div class="rsgrid"><div class="rs-main"><div class="rs-h">${esc(r.q)}</div><div class="rs-st${r.status === "failed" ? " rs-err" : ""}">${esc(statusLine(r))}</div>
      <div class="rs-md">${md(r.text)}${r.status === "writing" ? '<span class="rs-caret"></span>' : ""}</div>${deepBlock(r)}</div>
      <div class="rs-side">${orderOf(r).filter((s) => r.sources?.[s]).map((s) => sourceBlock(r, s, r.sources[s])).join("")}${recentBlock()}</div></div>`;
  if (html !== lastHtml) { lastHtml = html; body.innerHTML = html; }
}

function search(q) {
  const text = String(q ?? "").trim();
  if (!text) return;
  input.value = text;
  cur = { id: null, pending: true, q: text, at: new Date().toISOString(), status: "gathering", text: "", deep: null,
    sources: {} };
  post({ type: "orbit:researchStart", q: text });
  render();
}
form.addEventListener("submit", (e) => { e.preventDefault(); search(input.value); });
// A ref or a hit: its page, its file at the line, else the hit marked in its list (a fact has no place to open).
function openHit(h, el) {
  if (h?.url) post({ type: "orbit:openLink", url: h.url });
  else if (h?.file) post({ type: "openFile", path: h.file, line: h.line ?? null });
  const row = el?.classList.contains("rs-hit") ? el : body.querySelector(`.rs-hit[data-ref="${CSS.escape(h?.ref ?? "")}"]`);
  if (row) { row.scrollIntoView({ block: "nearest" }); row.classList.remove("flash"); void row.offsetWidth; row.classList.add("flash"); }
}
body.addEventListener("click", (e) => {
  const link = e.target.closest("[data-url]");
  if (link) { e.preventDefault(); post({ type: "orbit:openLink", url: link.dataset.url }); return; }
  const ref = e.target.closest("[data-ref]");
  if (ref) { openHit(hitByRef(ref.dataset.ref), ref); return; }
  const open = e.target.closest("[data-rs-open]");
  if (open) { post({ type: "orbit:researchOpen", id: open.dataset.rsOpen }); return; }
  if (e.target.closest("[data-rs-deep]") && cur?.id) { e.target.closest("[data-rs-deep]").disabled = true; post({ type: "orbit:researchDeep", id: cur.id }); }
});

return {
  render,
  search,
  // A research from the host: the one shown (or the one just started), else it waits in the recent list.
  receive(r) {
    if (!cur || cur.id === r.id || (cur.pending && cur.q === r.q)) { cur = r; if (document.activeElement !== input) input.value = r.q; }
    render();
  },
  list(xs) { items = xs ?? []; render(); },
};
}
