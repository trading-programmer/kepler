// The Watchdog station: what the watchdog (brain/modules/onCall, the watchdog plugin) is at — a watchdog gone blind must
// not go unseen. Whether it sees the environment, the last day at a glance (rounds, changes, the time it was blind), its
// rounds with their verdicts and the owner's answers, each signal's readings against its usual level, the changes it
// found. Only where the plugin runs: the orbit's host polls its overview (api/brain.js). Its style: media/oncall.css.
//
// mountOncall({ root, post, state, keep, active }): root the station's element (an .oc); post(m) to the host — an ignore
// taken back: { type: "unignore", id }; a change to the plan: { type: "act", action: "retire" | "restore" | "survey",
// body: { id } }; state, keep(patch) the rounds unfolded; active() whether it shows. It returns { render,
// receive(overview) }: the overview, null where the watchdog does not run.
function mountOncall({ root, post, state, keep, active }) {
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const icon = (d, size = 14, width = 1.6) => `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const dayKey = (ms) => new Date(ms).toDateString();
const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
// A moment: its time today, its weekday this week, its date before.
function when(ms) {
  const now = Date.now();
  if (dayKey(ms) === dayKey(now)) return time(ms);
  const opts = now - ms > 6 * 86400_000 ? { day: "numeric", month: "short" } : { weekday: "short" };
  return `${new Date(ms).toLocaleDateString([], opts)} ${time(ms)}`;
}
function ago(iso) {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : s < 86400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
}
let overview = undefined;                    // the module's overview; null: it does not run here; undefined: not yet read
const opened = new Set(state.ocOpen ?? []);  // the rounds unfolded
let allRounds = state.ocAll === true;        // every round listed, not only the latest
let lastHtml = "";

const DAY_MS = 86_400_000;
const CHANGES_SHOWN = 12;
const ROUNDS_SHOWN = 8;
const money = (n) => (n == null ? "" : `$${n.toFixed(2)}`);
// Copilot's premium requests (the model's multiplier makes them fractional).
const reqs = (n) => (n == null ? "" : `${+n.toFixed(2)} request${n === 1 ? "" : "s"}`);
// Today's budget in its unit (tick.js): dollars on Claude, premium requests on Copilot.
const limitOf = (b) => (b.unit === "requests" ? `${reqs(b.limitRequests)} on Copilot` : money(b.limitUsd));
const usedOf = (b) => (b.unit === "requests" ? `<b>${+b.usedRequests.toFixed(2)}</b> of ${reqs(b.limitRequests)}` : `<b>${money(b.spentUsd)}</b> of ${money(b.limitUsd)}`);
const I = {
  check: icon(`<path d="M3.5 8.5l3 3 6-7"/>`, 16, 1.8),
  alert: icon(`<path d="M8 2.5l6 10.5H2z"/><path d="M8 6.8v2.7M8 11.3v.1"/>`, 16, 1.5),
  eye: icon(`<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z"/><circle cx="8" cy="8" r="1.8"/>`, 16, 1.5),
  blind: icon(`<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z"/><path d="M2.5 13.5l11-11"/>`, 16, 1.5),
  run: icon(`<path d="M5 3.5l7 4.5-7 4.5z"/>`, 16, 1.5),
  down: icon(`<path d="M4 6l4 4 4-4"/>`, 12, 1.6),
  x: icon(`<path d="M4 4l8 8M12 4l-8 8"/>`, 13, 1.6),
  undo: icon(`<path d="M5 3.5L2.5 6 5 8.5"/><path d="M2.5 6h7a4 4 0 010 8H6"/>`, 13, 1.6),
};
// A round's state: its dot and its word.
const ROUND = {
  running: ["run", "running"], quiet: ["ok", "quiet"], held: ["alert", "alert held (muted)"], kept: ["alert", "kept while you are away"], alerted: ["alert", "alerted"],
  failed: ["fail", "failed — no verdict"], unreached: ["dim", "sources unreached"],
};
const ANSWER = { right: ["ok", "right"], wrong: ["fail", "wrong"], ignore: ["dim", "ignored"], ok: ["ok", "noted"], other: ["dim", "answered"] };

// What the module is at: the head of the station (head, sub).
const oncallStatus = (o) => {
  const s = o.status;
  if (s.alert) {
    return { cls: "alert", line: `${s.alert.notice ? "notice" : "alert"} · ${s.alert.title}`, right: when(Date.parse(s.alert.alertedAt)), mark: "alert",
      head: s.alert.notice ? "Notice" : "Alert", sub: `${s.alert.scope ? `${s.alert.scope}: ` : ""}${s.alert.title} — answer it on its card.` };
  }
  if (s.round) {
    return { cls: "run", line: `${s.round.kind} round running`, right: `since ${ago(s.round.createdAt)}`, mark: "round",
      head: "Round running", sub: `A ${s.round.kind} round looks into the environment, since ${time(Date.parse(s.round.createdAt))}.` };
  }
  if (s.signals === 0) {
    // What holds the next survey back, or it would look stuck (tick.js: the same holds as for rounds).
    const p = s.planFull, wait = s.budget?.spent ? ` It waits: today's budget of ${limitOf(s.budget)} is spent.`
      : p ? ` It waits: the background budget (${p.window}) is at ${Math.round(p.percentUsed)} %${p.reset ? `, until ${when(Date.parse(p.reset))}` : ""}.` : "";
    return { cls: "blind", line: `nothing to watch${wait ? " · survey waits" : ""}`, right: "no signals", mark: "blind", head: "Nothing to watch",
      sub: `No signal is set up yet: the last survey's round below says what it lacked. The next survey runs when it is due or you ask for one.${wait}` };
  }
  if (!s.reachable) {
    const since = s.reachedAt ? when(Date.parse(s.reachedAt)) : null;
    return { cls: "blind", line: "blind", right: since ? `since ${since}` : "never reached", mark: "blind",
      head: since ? `Blind since ${since}` : "Blind",
      sub: "Its sources do not answer (network or VPN down, machine asleep): no round starts until a pass reaches them again." };
  }
  const next = s.watchAt ? time(Date.parse(s.watchAt) + o.settings.watchEveryMs) : null;
  // What the last pass could not reach while the rest answered.
  const by = Object.entries(s.lastPass?.missedBy ?? {});
  const missed = by.length ? ` Not reached: ${by.map(([src, n]) => `${src} (${n})`).join(", ")}.` : "";
  // Today's budget spent — the watchdog's own, or Kepler's background budget nearly (tick.js): the watcher reads on,
  // rounds wait.
  const own = s.budget?.spent ? s.budget : null, p = s.planFull, f = own || p;
  const held = own ? ` Rounds wait: today's budget of ${limitOf(own)} is spent.` : p ? ` Rounds wait: the background budget is at ${Math.round(p.percentUsed)} %.` : "";
  if (s.passUnderway) return { cls: "ok", line: `watching · reading${f ? " · rounds wait" : ""}`, right: "", mark: "", head: "Watching", sub: `A pass reads its signals now.${missed}${held}` };
  return { cls: "ok", line: `watching${f ? " · rounds wait" : ""}`, right: s.watchAt ? `pass ${time(Date.parse(s.watchAt))}` : "", mark: "",
    head: "Watching", sub: `${s.watchAt ? `Last pass ${time(Date.parse(s.watchAt))}, the next about ${next}.` : "No pass yet."}${missed}${held}` };
};

function head(o, st) {
  const s = o.status, sig = o.signals ?? [];
  const broken = sig.filter((x) => x.state === "broken").length;
  const out = sig.filter((x) => x.out).length;
  const p = s.lastPass;
  const chips = [
    `<span><b>${sig.filter((x) => x.state === "active").length}</b> signals${broken ? ` · <em class="fail">${broken} broken</em>` : ""}${out ? ` · <em class="alert">${out} out</em>` : ""}</span>`,
    `<span${s.budget?.spent || s.planFull ? ' class="alert"' : ""}>rounds today <b>${s.roundsToday}</b>${s.budget ? ` · ${usedOf(s.budget)}` : ""}</span>`,
    p ? `<span title="${esc(`the pass at ${time(Date.parse(p.at))}: ${p.reached} sources answered, ${p.missed} could not be reached, ${p.errors.length} failed`)}">last pass <b>${p.reached}/${p.reached + p.missed}</b> reached</span>` : "",
    `<span>changes 48 h <b>${(o.events ?? []).length}</b></span>`,
  ].filter(Boolean);
  const glyph = { ok: I.eye, run: I.run, blind: I.blind, alert: I.alert }[st.cls];
  return `<section class="oc-head ${st.cls}"><div class="oc-st"><span class="oc-ic">${glyph}</span><div><div class="oc-h">${esc(st.head)}</div><div class="oc-sub">${esc(st.sub)}</div></div></div>
    <div class="oc-chips">${chips.join("")}</div></section>`;
}

// The last day on one line: when it was blind, its rounds, the changes it found; hours on the axis.
function timeline(o) {
  const now = Date.parse(o.now), from = now - DAY_MS;
  const x = (ms) => `${Math.max(0, Math.min(100, ((ms - from) / DAY_MS) * 100)).toFixed(2)}%`;
  const parts = [];
  const s = o.status;
  if (!s.reachable) {
    const start = Math.max(from, s.reachedAt ? Date.parse(s.reachedAt) : from);
    parts.push(`<i class="oc-band" style="left:${x(start)};right:0" title="${esc(`blind since ${s.reachedAt ? when(Date.parse(s.reachedAt)) : "ever"}`)}"></i>`);
  }
  for (let h = new Date(from); h.getTime() <= now; h = new Date(h.getTime() + 3600_000)) {
    h.setMinutes(0, 0, 0);
    if (h.getTime() < from || h.getHours() % 6) continue;
    parts.push(`<i class="oc-hr" style="left:${x(h.getTime())}"></i><span class="oc-hl" style="left:${x(h.getTime())}">${String(h.getHours()).padStart(2, "0")}</span>`);
  }
  for (const e of o.events ?? []) {
    const at = Date.parse(e.at);
    if (at >= from) parts.push(`<i class="oc-ev" style="left:${x(at)}" title="${esc(`${time(at)} ${e.name}: ${e.title ?? ""}`)}"></i>`);
  }
  for (const r of o.rounds ?? []) {
    const at = Date.parse(r.createdAt);
    if (at < from) continue;
    const [cls, word] = ROUND[r.state] ?? ["dim", r.state];
    parts.push(`<button class="oc-dot ${cls}" style="left:${x(at)}" data-oc-round="${r.id}" title="${esc(`${time(at)} ${r.kind} round · ${word}${r.verdict?.title ? ` — ${r.verdict.title}` : ""}`)}"></button>`);
  }
  return `<section><div class="sec-h"><span class="k">LAST 24 H</span><span class="n"><i class="oc-key ok"></i>quiet <i class="oc-key alert"></i>alert <i class="oc-key fail"></i>failed <i class="oc-key ev"></i>change</span></div>
    <div class="oc-line">${parts.join("")}<i class="oc-now" title="now"></i></div></section>`;
}

const took = (ms) => (ms < 60_000 ? "<1 min" : ms < 3600_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3600_000).toFixed(1)} h`);

function roundDetail(r) {
  const v = r.verdict, t = r.trigger;
  const why = [
    t.morning ? "the morning round" : "",
    ...t.outliers.map((o) => `${o.name}${o.scope ? ` [${o.scope}]` : ""}: ${o.value} where ${o.usual} is usual${o.threshold != null ? ` (from ${o.threshold} on)` : ""}`),
    ...t.events.map((e) => `${e.name}: ${e.title ?? "a change"}${e.at ? ` (${when(Date.parse(e.at))})` : ""}`),
    t.eventCount > t.events.length ? `and ${t.eventCount - t.events.length} more changes` : "",
  ].filter(Boolean);
  const list = (title, xs) => (xs?.length ? `<div class="oc-dk">${title}</div><ul>${xs.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "");
  return `<div class="oc-rd">
    ${v?.message ? `<p>${esc(v.message)}</p>` : ""}
    ${v?.check ? `<p class="oc-check"><b>Check:</b> ${esc(v.check)}</p>` : ""}
    ${list("Why it ran", why)}
    ${list("Evidence", v?.evidence)}
    ${list("Could not reach", v?.unreached)}
    ${list("Plan changes", v?.planDone)}
    ${list("Gaps", v?.gaps)}
    ${r.reason ? `<div class="oc-dk">Your answer</div><p>${esc(r.reason)}</p>` : ""}
    <div class="oc-meta">round ${r.id} · ${esc(r.kind)}${v ? ` · ${esc(v.confidence)} confidence` : ""}${r.finishedAt ? ` · took ${took(Date.parse(r.finishedAt) - Date.parse(r.createdAt))}` : ""}${r.costUsd != null ? ` · ${money(r.costUsd)}` : ""}${r.requests != null ? ` · ${reqs(r.requests)}` : ""}</div>
  </div>`;
}

function rounds(o) {
  const rs = o.rounds ?? [];
  // The week's count and cost come whole from the module: the list holds only the latest rounds.
  const week = o.week;
  const cost = [week.costUsd ? money(week.costUsd) : "", week.requests ? reqs(week.requests) : ""].filter(Boolean).join(" · ");
  const rows = (allRounds ? rs : rs.slice(0, ROUNDS_SHOWN)).map((r) => {
    const [cls, word] = ROUND[r.state] ?? ["dim", r.state];
    const ans = r.answer ? ANSWER[r.answer] : null;
    const open = opened.has(r.id);
    const title = r.verdict?.title || word;
    return `<div class="oc-r${open ? " open" : ""}" data-oc-id="${r.id}"><button class="oc-rh" data-oc-round="${r.id}" aria-expanded="${open}">
      <i class="oc-dot ${cls}"></i><span class="oc-rt">${esc(when(Date.parse(r.createdAt)))}</span>
      <span class="oc-rx"><span class="oc-kind">${esc(r.kind)}</span> ${esc(title)}</span>
      <span class="oc-rr">${ans ? `<span class="oc-ans ${ans[0]}">${ans[1]}</span>` : ""}${I.down}</span></button>
      ${open ? roundDetail(r) : ""}</div>`;
  });
  return `<section><div class="sec-h"><span class="k">ROUNDS</span><span class="n">${week.rounds} this week${cost ? ` · ${cost}` : ""}</span></div>
    <div class="tpanel">${rows.join("") || `<div class="oc-empty">No round yet.</div>`}${rs.length > ROUNDS_SHOWN ? `<button class="oc-more" data-oc-all>${allRounds ? "Show the latest only" : `Show all ${rs.length}`}</button>` : ""}</div></section>`;
}

// A health signal's readings as a line, its usual level dashed; amber when the last one breaks with it.
function spark(sig) {
  const vals = sig.series.map((p) => p.value);
  if (vals.length < 2) return `<span class="oc-sp"></span>`;
  const top = Math.max(1, ...vals, sig.usual ?? 0) * 1.15;
  const y = (v) => (22 - (v / top) * 20 - 1).toFixed(1);
  const pts = vals.map((v, i) => `${((i / (vals.length - 1)) * 100).toFixed(1)},${y(v)}`).join(" ");
  const usual = sig.usual != null ? `<line x1="0" x2="100" y1="${y(sig.usual)}" y2="${y(sig.usual)}" class="u"/>` : "";
  return `<svg class="oc-sp" viewBox="0 0 100 22" preserveAspectRatio="none" aria-hidden="true">${usual}<polyline points="${pts}"/></svg>`;
}

// Takes a signal out of the plan (a round or the owner can bring it back).
const retireBtn = (sig) => `<button class="ib bare oc-sx" data-oc-retire="${sig.id}" aria-label="Stop watching it" title="Stop watching it">${I.x}</button>`;

function signalRow(sig) {
  const cls = sig.state === "broken" ? "fail" : sig.out ? "alert" : "";
  if (sig.kind === "change") {
    const tip = `${sig.source}${sig.why ? ` — ${sig.why}` : ""}${sig.lastError ? `\nlast error: ${sig.lastError}` : ""}`;
    return `<div class="oc-sg ${cls}" title="${esc(tip)}"><span class="oc-sn">${esc(sig.name)}</span>
      <span class="oc-se">${sig.lastEvent ? esc(sig.lastEvent.title ?? "") : "—"}</span><span class="oc-sv">${sig.events}</span>${retireBtn(sig)}</div>`;
  }
  const tip = `${sig.source}${sig.why ? ` — ${sig.why}` : ""}\n${sig.last ? `last ${sig.last.value} at ${when(Date.parse(sig.last.at))}` : "no reading yet"}`
    + `${sig.usual != null ? ` · usual ${sig.usual}${sig.threshold != null ? `, alert from ${sig.threshold}` : ""}` : " · too few readings to judge"} · factor ${sig.factor}`
    + `${sig.lastError ? `\nlast error: ${sig.lastError}` : ""}`;
  return `<div class="oc-sg ${cls}" title="${esc(tip)}"><span class="oc-sn">${esc(sig.name)}</span>${spark(sig)}
    <span class="oc-sv">${sig.last ? esc(String(sig.last.value)) : "—"}${sig.usual != null ? `<small> / ${esc(String(sig.usual))}</small>` : ""}</span>${retireBtn(sig)}</div>`;
}

function signals(o) {
  const sig = o.signals ?? [];
  const groups = new Map();
  for (const s of sig.filter((x) => x.kind === "health")) {
    const k = s.scope || "(no scope)";
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  const changes = sig.filter((x) => x.kind === "change");
  // The scope is the survey's free label, often a sentence: one line, all of it on hover.
  const block = (title, rows, note = "") => `<div class="oc-g"><div class="oc-gh"><span title="${esc(title)}">${esc(title)}</span><span>${note}</span></div>${rows.join("")}</div>`;
  const html = [...groups].map(([k, xs]) => block(k, xs.map(signalRow)));
  if (changes.length) html.push(block("Changes", changes.map(signalRow), "48 h"));
  const surveying = o.rounds?.some((r) => r.kind === "survey" && r.state === "running");
  return `<section><div class="sec-h"><span class="k">SIGNALS</span><span class="n">read every ${Math.round(o.settings.watchEveryMs / 60_000)} min · last / usual
    <button class="oc-more oc-inline" data-oc-survey${surveying ? " disabled" : ""} title="A survey looks at the tools again and updates the plan">${surveying ? "Surveying…" : "Survey again"}</button></span></div>
    <div class="tpanel oc-sig">${html.join("") || `<div class="oc-empty">No watch plan yet: a survey round makes one.</div>`}</div></section>`;
}

// The signals taken out of the plan lately, by a round or the owner; ↺ brings one back.
function retired(o) {
  const xs = o.retired ?? [];
  if (!xs.length) return "";
  const rows = xs.map((s) => `<div class="oc-ig"><span class="oc-igw"><span class="oc-igt" title="${esc(s.source)}">${esc(s.name)}${s.scope ? ` <small>[${esc(s.scope)}]</small>` : ""}</span>${s.why ? `<small>${esc(s.why)}</small>` : ""}</span>
    <span class="oc-igu"></span>
    <button class="ib bare" data-oc-restore="${s.id}" aria-label="Watch it again" title="Watch it again">${I.undo}</button></div>`);
  return `<section><div class="sec-h"><span class="k">RETIRED</span><span class="n">${xs.length} · not watched</span></div>
    <div class="tpanel">${rows.join("")}</div></section>`;
}

// What the owner answered with Ignore: no round alerts on it, for good or until its date; × takes it back.
function ignored(o) {
  const xs = o.ignores ?? [];
  if (!xs.length) return "";
  const day = (iso) => new Date(iso).toLocaleDateString([], { day: "numeric", month: "short" }); // a date ahead: when() reads it as this week
  const rows = xs.map((i) => `<div class="oc-ig"><span class="oc-igw"><span class="oc-igt" title="${esc(i.what)}">${esc(i.what)}</span>${i.reason ? `<small>${esc(i.reason)}</small>` : ""}</span>
    <span class="oc-igu">${i.until ? `until ${esc(day(i.until))}` : "for good"}</span>
    <button class="ib bare" data-oc-unignore="${i.id}" aria-label="Alert on it again" title="Alert on it again">${I.x}</button></div>`);
  return `<section><div class="sec-h"><span class="k">IGNORED</span><span class="n">${xs.length} · no round alerts on these</span></div>
    <div class="tpanel">${rows.join("")}</div></section>`;
}

function changes(o) {
  const evs = (o.events ?? []).slice(0, CHANGES_SHOWN);
  const rows = evs.map((e) => {
    const r = e.roundId ? (o.rounds ?? []).find((x) => x.id === e.roundId) : null;
    const to = e.roundId ? `<button class="oc-to" data-oc-round="${e.roundId}">round ${e.roundId}${r ? ` · ${ROUND[r.state]?.[1] ?? r.state}` : ""}</button>` : `<span class="oc-to open">open</span>`;
    return `<div class="oc-c"><span class="oc-rt">${esc(when(Date.parse(e.at)))}</span><span class="oc-cx"><b>${esc(e.name)}</b> ${esc(e.title ?? "")}</span>${to}</div>`;
  });
  const more = (o.events ?? []).length - evs.length;
  return `<section><div class="sec-h"><span class="k">CHANGES</span><span class="n">48 h${more > 0 ? ` · ${more} more` : ""}</span></div>
    <div class="tpanel">${rows.join("") || `<div class="oc-empty">Nothing changed.</div>`}</div></section>`;
}

function render() {
  if (!active()) return;
  const o = overview;
  let html;
  if (o === null) html = `<div class="offline">The watchdog does not run here.</div>`;
  else if (!o?.rounds) html = `<div class="offline">Loading the watchdog…</div>`;
  else {
    html = `<div class="ocgrid"><div class="oc-l">${head(o, oncallStatus(o))}${timeline(o)}${rounds(o)}</div><div class="oc-rcol">${ignored(o)}${signals(o)}${retired(o)}${changes(o)}</div></div>`;
  }
  if (html !== lastHtml) { lastHtml = html; root.innerHTML = html; }
}

root.addEventListener("click", (ev) => {
  const un = ev.target.closest("[data-oc-unignore]");
  if (un) { post({ type: "unignore", id: Number(un.dataset.ocUnignore) }); return; }
  const out = ev.target.closest("[data-oc-retire]");
  if (out) { post({ type: "act", action: "retire", body: { id: Number(out.dataset.ocRetire) } }); return; }
  const back = ev.target.closest("[data-oc-restore]");
  if (back) { post({ type: "act", action: "restore", body: { id: Number(back.dataset.ocRestore) } }); return; }
  const survey = ev.target.closest("[data-oc-survey]");
  if (survey) { if (!survey.disabled) { survey.disabled = true; survey.textContent = "Survey asked for"; post({ type: "act", action: "survey", body: {} }); } return; }
  if (ev.target.closest("[data-oc-all]")) { allRounds = !allRounds; keep({ ocAll: allRounds }); render(); return; }
  const el = ev.target.closest("[data-oc-round]");
  if (!el) return;
  const id = Number(el.dataset.ocRound);
  // From the day's line or a change: that round unfolded and in sight; its own row: folded or unfolded.
  if (el.classList.contains("oc-rh")) { if (opened.has(id)) opened.delete(id); else opened.add(id); }
  else { opened.add(id); if (!(overview.rounds ?? []).slice(0, ROUNDS_SHOWN).some((r) => r.id === id)) { allRounds = true; keep({ ocAll: true }); } }
  keep({ ocOpen: [...opened] });
  render();
  if (!el.classList.contains("oc-rh")) root.querySelector(`[data-oc-id="${id}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
});

// The overview as the host read it; { running: false } or none: the watchdog does not run here.
function receive(o) {
  overview = o?.status ? o : null;
  render();
}

return { render, receive };
}
