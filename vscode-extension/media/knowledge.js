// Knowledge: the orbit's Knowledge station (what there is to know about the knowledge net, the facts and the atlas). The net by state and source, what is recalled most; the fact checks — the one being
// researched, what was settled today and how; the atlas's last run and what it sees in the code (bursts, busy areas no
// fact knows, areas one person carries, how the clusters regrouped); the net's care (hygiene, embeddings) and its use by
// the knowledge tools. Read only: the orbit's host polls assistant/knowledgeOverview.js while it shows. Its style:
// media/knowledge.css.
//
// mountKnowledge({ root, active }): root the station's element (a .kn); active() whether it shows. It returns
// { render, receive(overview) }.
function mountKnowledge({ root, active }) {
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (n) => Number(n ?? 0).toLocaleString("en-US");
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)} %` : "–");
const dayKey = (ms) => new Date(ms).toDateString();
const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
// A moment: its time today, its weekday this week, its date before.
function when(ms) {
  if (!ms) return "never";
  const now = Date.now();
  if (dayKey(ms) === dayKey(now)) return time(ms);
  const opts = now - ms > 6 * 86400_000 ? { day: "numeric", month: "short" } : { weekday: "short" };
  return `${new Date(ms).toLocaleDateString([], opts)} ${time(ms)}`;
}
const at = (iso) => when(Date.parse(iso));
let overview = undefined; // undefined: not read yet
let lastHtml = "";

const SOURCES = { "claude-code": "your notes", session: "sessions", chat: "chat", mail: "mail", reflection: "reflection", insight: "insights",
  delegation: "workers", factcheck: "fact checks", oncall: "watchdog", watchdog: "watchdog" };
const KINDS = { person: "people", repo: "repos", ticket: "tickets", pipeline: "pipelines", service: "services", topic: "topics" };
// A settled check: who decided and how (assistant/factChecks.js settleResearch; the owner's card).
const DECIDED = {
  kepler: { true: ["ok", "confirmed"], false: ["bad", "false · archived"], other: ["ice", "corrected"], unknown: ["dim", "kept as it is"] },
  owner: { true: ["ok", "you: true"], false: ["bad", "you: false"], other: ["ice", "your words"], unknown: ["dim", "you: don't know"] },
};
const HYGIENE = { exactDupes: "exact duplicates merged", nearDupes: "near duplicates merged", expired: "facts expired", expiredNotes: "notes expired",
  staleReviews: "stale reviews dropped", phantomEntities: "phantom entities gone", personLinks: "people linked", personMerges: "people merged",
  spellingMerges: "spellings merged", spellingRetags: "spellings retagged", emptyEntities: "empty entities dropped" };
const sec = (k, n, body) => `<section><div class="sec-h"><span class="k">${k}</span><span class="n">${n}</span></div>${body}</section>`;
const empty = (t) => `<div class="kn-empty">${esc(t)}</div>`;

function head(o) {
  const n = o.net, c = o.checks;
  const chips = [
    c.forOwner && `<span class="amber"><b>${c.forOwner}</b> for you</span>`,
    c.checking && `<span><b>${c.checking}</b> being researched</span>`,
    c.queued && `<span title="The assistant checks these against their sources itself — nothing for you"><b>${c.queued}</b> queued for research${c.waitsFor ? ` · waits for ${esc(c.waitsFor)}` : ""}</span>`,
    `<span><b>${c.settledToday}</b> settled today</span>`,
    `<span>decided by the assistant <b>${num(c.byKepler)}</b> · by you <b>${num(c.byOwner)}</b></span>`,
  ].filter(Boolean);
  return `<div class="kn-head"><div class="kn-h">${num(n.live)} facts</div>
    <div class="kn-sub">${num(n.newThisWeek)} new this week · synced ${esc(when(n.lastSyncMs))} · evaluated ${esc(when(n.lastEvalMs))}</div>
    <div class="kn-chips">${chips.join("")}</div></div>`;
}

function net(n) {
  const top = n.bySource[0]?.n ?? 0;
  const sources = n.bySource.map((s) => `<div class="kn-bar"><span class="kn-bl">${esc(SOURCES[s.source] ?? s.source)}</span><span class="kn-bt"><i style="width:${top ? Math.max(2, (s.n / top) * 100) : 0}%"></i></span><b>${num(s.n)}</b></div>`);
  const states = [["confirmed", n.confirmed], ["in review", n.pending], ["outdated", n.outdated], ["never recalled", `${num(n.neverRecalled)} (${pct(n.neverRecalled, n.live)})`], ["archived", n.archived]]
    .map(([k, v]) => `<span>${k} <b>${typeof v === "number" ? num(v) : v}</b></span>`);
  const kinds = n.entities.map((e) => `<span><b>${num(e.n)}</b> ${esc(KINDS[e.kind] ?? e.kind)}</span>`);
  const used = n.mostRecalled.map((m) => `<div class="kn-row"><span class="kn-t" title="${esc(m.text)}">${esc(m.text)}</span><span class="kn-m">×${m.recalls}</span></div>`);
  return sec("NET", `${num(n.live)} live`, `<div class="tpanel kn-pad">
    <div class="kn-chips">${states.join("")}</div>
    <div class="kn-sh">By source</div>${sources.join("") || empty("No facts yet.")}
    ${kinds.length ? `<div class="kn-sh">In it</div><div class="kn-chips">${kinds.join("")}</div>` : ""}
    <div class="kn-sh">Recalled most</div>${used.join("") || empty("Nothing recalled yet.")}</div>`);
}

function checks(c) {
  const row = (s) => {
    const [cls, label] = DECIDED[s.decidedBy === "kepler" ? "kepler" : "owner"][s.answer] ?? ["dim", s.answer];
    return `<div class="kn-ck"><div class="kn-ckh"><span class="kn-pill ${cls}">${esc(label)}</span><span class="kn-m">${esc(SOURCES[s.source] ?? s.source ?? "")}</span><span class="kn-m">${esc(at(s.at))}</span></div>
      <div class="kn-f">${esc(s.fact ?? "(the fact is gone)")}</div>
      ${s.correction ? `<div class="kn-fix">→ ${esc(s.correction)}</div>` : s.answer === "other" && s.reason ? `<div class="kn-fix">→ ${esc(s.reason)}</div>` : ""}
      ${s.evidence ? `<div class="kn-src">${esc(s.evidence)}</div>` : ""}</div>`;
  };
  const now = c.researching ? `<div class="kn-now"><span class="kn-pill run">researching</span><span class="kn-f">${esc(c.researching.fact)}</span></div>` : "";
  // The queue: what the assistant will research itself, and what it waits for — a bare "1 waiting" would read as the
  // owner's to answer.
  const queued = (q) => `<div class="kn-ck"><div class="kn-ckh"><span class="kn-pill">${q.origin === "review" ? "doubted in review" : "recalled often"}</span><span class="kn-m">${esc(SOURCES[q.source] ?? q.source ?? "")}</span><span class="kn-m">since ${esc(at(q.since))}</span></div>
      <div class="kn-f">${esc(q.fact ?? "(the fact is gone)")}</div></div>`;
  const queue = c.queue?.length ? `<div class="kn-ck"><span class="kn-sh">Queued for research${c.waitsFor ? ` — waits for ${esc(c.waitsFor)}` : ""}</span>
      <span class="kn-line">Nothing for you: the assistant researches these itself and settles them.</span></div>${c.queue.map(queued).join("")}` : "";
  return sec("FACT CHECKS", `${c.settledToday} settled today`, `<div class="tpanel">${now}${queue}${c.settled.map(row).join("") || empty("Nothing settled today.")}</div>`);
}

function atlas(a) {
  if (!a) return sec("ATLAS", "", `<div class="tpanel">${empty("No atlas yet: pick its repos in Settings (atlas.repos).")}</div>`);
  const r = a.lastRun, s = r?.stats;
  const run = !r ? empty("No run yet.") : r.error ? `<div class="kn-err">Last run ${esc(at(r.at))} failed: ${esc(r.error)}</div>`
    : `<div class="kn-line">Last run <b>${esc(at(r.at))}</b>${s?.phases?.total ?? s?.seconds?.total ? ` · ${Math.round(s.phases?.total ?? s.seconds.total)} s` : ""}${s?.commits ? ` · ${num(s.commits)} commits read` : ""}${a.running ? ` · <span class="kn-pill run">running</span>` : ""}</div>`;
  const chips = [`<span><b>${num(a.nodes)}</b> units</span>`, `<span><b>${num(a.clusters)}</b> clusters</span>`,
    `<span>described <b>${pct(a.described, a.nodes)}</b> (${num(a.described)})</span>`, `<span><b>${num(a.links)}</b> facts on code</span>`,
    a.backtest?.mrr != null ? `<span>lookup MRR <b>${Number(a.backtest.mrr).toFixed(2)}</b>${a.backtest.queries ? ` on ${num(a.backtest.queries)}` : ""}</span>` : "",
    a.spentToday ? `<span>spent today <b>$${Number(a.spentToday).toFixed(2)}</b></span>` : ""].filter(Boolean);
  const g = a.signals ?? {};
  const list = (title, xs, fn) => (xs?.length ? `<div class="kn-sh">${title}</div>${xs.map(fn).join("")}` : "");
  const signals = list("Busy this week", g.bursts, (b) => `<div class="kn-row"><span class="kn-t">${esc(b.name)}</span><span class="kn-m">${b.week} commits${b.baselinePerWeek ? ` · usually ${b.baselinePerWeek}` : " · new"}</span></div>`)
    + list("Busy, and no fact knows it", g.gaps, (x) => `<div class="kn-row"><span class="kn-t">${esc(x.name)}</span><span class="kn-m">${x.commits} commits · ${x.size} units</span></div>`)
    + list("One person carries it", g.oneHead, (x) => `<div class="kn-row"><span class="kn-t">${esc(x.name)}</span><span class="kn-m">${esc(x.person)} ${Math.round(x.share * 100)} %</span></div>`)
    + list("Regrouped this week", g.events, (e) => `<div class="kn-row"><span class="kn-t">${esc(e.from.join(" + ") || "—")} → ${esc(e.to.join(" + ") || "—")}</span><span class="kn-m">${esc(e.kind)}</span></div>`);
  return sec("ATLAS", `${a.repos} repos`, `<div class="tpanel kn-pad">${run}<div class="kn-chips">${chips.join("")}</div>${signals}</div>`);
}

function care(c) {
  const h = c.hygiene, e = c.embeddings;
  const did = h ? Object.entries(HYGIENE).map(([k, label]) => [Array.isArray(h[k]) ? h[k].length : Number(h[k] ?? 0), label]).filter(([n]) => n > 0) : [];
  const hygiene = !h ? empty("Hygiene has not run yet.")
    : `<div class="kn-line">Hygiene <b>${esc(at(h.ts))}</b>${h.durationMs ? ` · ${Math.round(h.durationMs / 1000)} s` : ""}</div>
      <div class="kn-chips">${did.map(([n, label]) => `<span><b>${num(n)}</b> ${label}</span>`).join("") || "<span>nothing to tidy</span>"}</div>`;
  const vectors = !e ? "" : e.remaining
    ? `<div class="kn-line">Embeddings: <b>${num(e.remaining)}</b> facts still on a local vector (the search finds them worse) · ${num(e.healed)} restored ${esc(at(e.at))}</div>`
    : `<div class="kn-line">Embeddings: every fact has its vector · checked ${esc(at(e.at))}</div>`;
  return sec("CARE", "", `<div class="tpanel kn-pad">${hygiene}${vectors}</div>`);
}

function usage(u) {
  const tools = Object.entries(u.tools).sort((a, b) => b[1].calls - a[1].calls)
    .map(([t, x]) => `<div class="kn-row"><span class="kn-t mono">${esc(t)}</span><span class="kn-m">${num(x.calls)} · ${pct(x.empty, x.calls)} empty${x.failed ? ` · <b class="kn-bad">${num(x.failed)} failed</b>` : ""}</span></div>`);
  const askers = Object.entries(u.askers).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([who, n]) => `<span><b>${num(n)}</b> ${esc(who)}</span>`);
  const asked = (i) => (typeof i === "object" && i ? Object.values(i).find((v) => typeof v === "string") ?? JSON.stringify(i) : String(i ?? ""));
  const recent = u.recent.map((r) => `<div class="kn-row"><span class="kn-t" title="${esc(asked(r.input))}">${esc(asked(r.input))}</span><span class="kn-m">${esc(r.who)} · ${esc(at(r.ts))}${r.empty ? " · empty" : ""}</span></div>`);
  const empties = Object.values(u.tools).reduce((a, x) => a + x.empty, 0);
  return sec("USAGE", `${u.days} days`, `<div class="tpanel kn-pad"><div class="kn-line"><b>${num(u.calls)}</b> calls of the knowledge tools · ${pct(empties, u.calls)} came back empty</div>
    ${tools.join("")}${askers.length ? `<div class="kn-sh">Who asked</div><div class="kn-chips">${askers.join("")}</div>` : ""}
    ${recent.length ? `<div class="kn-sh">Last asked</div>${recent.join("")}` : ""}</div>`);
}

function render() {
  if (!active()) return;
  const o = overview;
  const html = !o ? `<div class="offline">Loading the knowledge net…</div>`
    : `${head(o)}<div class="kngrid"><div>${net(o.net)}${checks(o.checks)}</div><div>${atlas(o.atlas)}${care(o.care)}${usage(o.usage)}</div></div>`;
  if (html !== lastHtml) { lastHtml = html; root.innerHTML = html; }
}

return {
  render,
  receive(o) { overview = o; render(); },
};
}
