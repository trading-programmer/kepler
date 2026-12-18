// "Assistant live" for one meeting: the live transcript's lines, the assistant's cards — its remarks and the owner's
// commands — and the work behind them, kept in memory while the meeting runs (the pinned cards go to the store for the
// notes). The models, the chat agent, the orbit and the store come in as functions.
//
// A remark takes two stages: a fast call per new piece (no tools) that mostly says nothing, and only for a card that
// needs it a read-only turn of the chat agent that checks it. The analysis runs one at a time and at most every 20 s
// (the pieces are shorter than that); pieces that come meanwhile make one more run on the newest transcript, and a card
// waits a minute after the last one.
import { phrase } from "../../../core/i18n.js";
import { detectCommand, recentLines, remarkSystem, remarkQuestion, parseRemark, checkPrompt, parseChecked, commandPrompt, parseCommandResult, sendPrompt, parseSent } from "./live.js";

const PHRASES = {
  en: { analysis: "The live analysis failed", transcript: "The live transcript failed" },
  de: { analysis: "Die Live-Analyse ist fehlgeschlagen", transcript: "Das Live-Transkript ist fehlgeschlagen" },
};
const CARD_GAP_MS = 60_000;      // at most about one remark a minute
const ANALYSIS_GAP_MS = 20_000;  // the fast call's least gap: a piece lasts 8 to 20 s
const PENDING_MS = 10_000;       // the name alone: the owner's line this soon after it is the command

// meeting: { id, title, attendees, startedAt }; identity: { ownerFirstName, assistantName, languageName };
// analyze(systemInstruction, question) → text (stage 1); agent(prompt, mode) → text, mode "check" (read-only), "command"
// (the owner's tools without the ones that message a person) or "send" (the owner's tools, the draft he tapped);
// emit(type, data) to the orbit; savePins(pins) to the store.
export function createLiveSession({ meeting, identity, analyze, agent, emit = () => {}, savePins = () => {}, now = Date.now, cardGapMs = CARD_GAP_MS, analysisGapMs = ANALYSIS_GAP_MS, log = console }) {
  const lines = [], cards = [];
  let on = false, ended = false, lineSeq = 0, cardSeq = 0, pending = null;
  let analyzing = null, dirty = false, timer = null, analyzedN = 0, lastCardAt = -Infinity, lastAnalysisAt = -Infinity;
  const work = new Set();
  const names = () => ({ owner: identity.ownerFirstName(), assistant: identity.assistantName(), language: identity.languageName() });
  const elapsed = () => Math.max(0, now() - Date.parse(meeting.startedAt));
  const pins = () => cards.filter((c) => c.pinned && !c.dismissed)
    .map((c) => ({ kind: c.kind, title: c.title, points: c.points, result: c.result ?? null, source: c.source ?? null, at: c.at }));
  const track = (p) => { work.add(p); p.then(() => work.delete(p), () => work.delete(p)); return p; };

  function addCard(c) {
    const card = { id: `c${++cardSeq}`, points: [], lines: [], source: null, pinned: false, dismissed: false, seen: false, createdAt: new Date(now()).toISOString(), ...c };
    cards.push(card);
    emit("live-card", { card });
    return card;
  }
  function update(card, patch) {
    Object.assign(card, patch);
    emit("live-card", { card });
    if (card.pinned) savePins(pins());
  }
  const find = (id) => { const c = cards.find((x) => x.id === id); if (!c) throw new Error("that card is gone"); return c; };

  // A failure the owner should see: one card per reason, counted up while it repeats.
  function failure(what, e) {
    const error = String(e?.message ?? e);
    log.warn?.(`[meeting-notes] live ${what} of meeting ${meeting.id}: ${error}`);
    const at = lines.at(-1)?.at ?? elapsed();
    const same = cards.findLast((c) => c.failed === what && c.error === error && !c.dismissed);
    if (same) update(same, { times: (same.times ?? 1) + 1, at, seen: false });
    else addCard({ kind: "remark", state: "failed", failed: what, title: phrase(PHRASES, what), error, at, times: 1 });
    if (what === "analysis") lastCardAt = now();
  }

  // ── the analysis ──
  function schedule() {
    dirty = true;
    if (!on || analyzing || timer) return;
    const wait = Math.max(lastCardAt + cardGapMs, lastAnalysisAt + analysisGapMs) - now();
    if (wait > 0) { timer = setTimeout(() => { timer = null; schedule(); }, wait); timer.unref?.(); return; }
    dirty = false;
    lastAnalysisAt = now();
    analyzing = track(analyzeOnce().catch((e) => failure("analysis", e)).finally(() => { analyzing = null; if (dirty) schedule(); }));
  }

  async function analyzeOnce() {
    if (!lines.some((l) => l.n > analyzedN)) return;
    const recent = recentLines(lines);
    const newFrom = Math.min(...lines.filter((l) => l.n > analyzedN).map((l) => l.n));
    analyzedN = lineSeq;
    const n = names();
    const draft = parseRemark(await analyze(remarkSystem(n), remarkQuestion({ title: meeting.title, attendees: meeting.attendees, owner: n.owner, lines: recent, newFrom, cards: cards.filter((c) => !c.failed && !c.dismissed).slice(-20) })));
    if (!draft.card) return;
    let { title, points } = draft.card, source = null;
    if (draft.card.check) {
      const c = parseChecked(await agent(checkPrompt({ title: meeting.title, owner: n.owner, language: n.language, draft: draft.card, lines: recent }), "check"));
      if (!c.keep) { log.info?.(`[meeting-notes] live: a remark was dropped by its check${c.why ? `: ${c.why}` : ""}`); return; }
      ({ title, points, source } = c);
    }
    const about = draft.card.lines.filter((x) => lines.some((l) => l.n === x));
    const at = Math.max(...lines.filter((l) => about.includes(l.n)).map((l) => l.at), -1);
    addCard({ kind: "remark", state: "shown", title, points, source, lines: about, at: at >= 0 ? at : lines.at(-1).at });
    lastCardAt = now();
  }

  // ── commands ──
  function command(text, { line = null } = {}) {
    if (ended) throw new Error("the meeting is over");
    const said = String(text ?? "").trim();
    if (!said) throw new Error("say what to do");
    const ask = line ? (detectCommand(line, identity.assistantName())?.ask || said) : said;
    const card = addCard({ kind: "task", state: "running", title: ask, command: said, how: line ? "spoken" : "typed", at: line?.at ?? lines.at(-1)?.at ?? elapsed(), lines: line ? [line.n] : [] });
    const n = names();
    track((async () => {
      const r = parseCommandResult(await agent(commandPrompt({ title: meeting.title, owner: n.owner, language: n.language, command: said, spokenAt: line?.at ?? null, lines: recentLines(lines) }), "command"));
      if (r.failed) update(card, { state: "failed", error: r.result });
      // A message for a person is never sent by the turn: it waits for the owner's tap (send).
      else if (r.draft) update(card, { state: "waiting", result: r.result, link: r.link, draft: r.draft });
      else update(card, { state: "done", result: r.result, link: r.link });
    })().catch((e) => update(card, { state: "failed", error: e.message })));
    return card;
  }

  // The owner tapped Send on a waiting draft: the one path by which a command's message goes out.
  function send(cardId) {
    const card = find(cardId);
    if (card.kind !== "task" || card.state !== "waiting" || !card.draft) throw new Error("this card has no message waiting to be sent");
    update(card, { state: "sending" });
    const n = names();
    track((async () => {
      const r = parseSent(await agent(sendPrompt({ title: meeting.title, owner: n.owner, language: n.language, draft: card.draft }), "send"));
      update(card, r.sent ? { state: "done", result: r.result, sentAt: new Date(now()).toISOString() } : { state: "failed", error: r.result });
    })().catch((e) => update(card, { state: "failed", error: e.message })));
    return card;
  }

  // ── the transcript ──
  // lines: [{ at, to, who: "You" | "Others", text, track: "mic" | "system" }] of one piece.
  function addLines(piece) {
    const added = [];
    for (const l of piece) {
      const line = { n: ++lineSeq, at: l.at, to: l.to ?? l.at, who: l.who, text: l.text, track: l.track };
      let i = lines.length;
      while (i > 0 && lines[i - 1].at > line.at) i--;
      lines.splice(i, 0, line);
      added.push(line);
    }
    const commands = [];
    if (on) {
      for (const line of added) {
        if (line.track !== "mic") continue;
        const c = detectCommand(line, identity.assistantName());
        if (c && !c.pending) { line.command = true; pending = null; commands.push([c.text, line]); }
        else if (c?.pending) { line.command = true; pending = { text: c.text, until: line.to + PENDING_MS }; }
        else if (pending && line.at <= pending.until) { line.command = true; commands.push([`${pending.text} ${line.text}`, { ...line, text: `${pending.text} ${line.text}` }]); pending = null; }
      }
    }
    if (added.length) emit("live-lines", { lines: added });
    for (const [text, line] of commands) command(text, { line });
    if (added.length && on) schedule();
    return added;
  }

  return {
    get on() { return on; },
    get ended() { return ended; },
    setOn(v) {
      on = !!v && !ended;
      if (!on) { clearTimeout(timer); timer = null; pending = null; } else if (lines.some((l) => l.n > analyzedN)) schedule();
    },
    // The meeting ended: no more lines and remarks; commands under way and drafts waiting stay.
    end() { ended = true; on = false; clearTimeout(timer); timer = null; },
    addLines,
    command,
    send,
    failure,
    // seen | pin | unpin | dismiss a card, or seen-all.
    cardOp(cardId, op) {
      if (op === "seen-all") { for (const c of cards) if (!c.seen && !c.dismissed) update(c, { seen: true }); return { ok: true }; }
      const c = find(cardId);
      if (op === "seen") update(c, { seen: true });
      else if (op === "pin" || op === "unpin") { c.pinned = op === "pin"; savePins(pins()); emit("live-card", { card: c }); }
      else if (op === "dismiss") { const was = c.pinned; Object.assign(c, { dismissed: true, pinned: false }); emit("live-card", { card: c }); if (was) savePins(pins()); }
      else throw new Error(`no card action "${op}"`);
      return c;
    },
    pins,
    view: () => ({ on, ended, startedAt: meeting.startedAt, lines, cards: cards.filter((c) => !c.dismissed) }),
    busy: () => work.size > 0,
    // Everything under way finished (the tests; the meeting's end).
    async idle() { while (work.size) await Promise.allSettled([...work]); },
  };
}
