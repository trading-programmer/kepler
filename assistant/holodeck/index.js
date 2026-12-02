// assistant/holodeck/index.js — the Holodeck: a fast 3D renderer for a subject the owner names. A hologram is streamed,
// so something shows within seconds instead of after one large JSON answer: Claude writes one JSON line per part
// (schema.js), each is checked as it arrives and drawn at once by the orbit's Holodeck station (media/holodeck.js,
// followed by assistant/orbitHost.js). The owner's own systems are drawn from what the assistant knows (context.js: the
// atlas, the knowledge net). Started from the station's widget or by voice and chat (the holodeck tool); the last ones
// are kept (core/db/holodeck.js).

import { randomUUID } from "node:crypto";
import { dispatchChat } from "../../core/llm.js";
import { getConfig, patchConfig } from "../../core/config.js";
import { assistantName } from "../../core/identity.js";
import { saveHologram, readHologram, listHolograms, deleteHologram } from "../../core/db.js";
import { createLineParser, standingLines } from "./schema.js";
import { holodeckPrompt, LENSES, questionFor, changeQuestionFor } from "./prompt.js";
import { gatherContext } from "./context.js";
import { MODELS, THINKING_LABELS, DEFAULT_MODEL, DEFAULT_THINKING, settingsError, designContext, copilotModels } from "./models.js";
import { copilotModelsNow } from "../agents/copilotModels.js";

const REJECTED_KEPT = 40;
const KNOWN_KEPT = 12_000;
const LIVE_AFTER_MS = 60_000; // a finished one stays in memory this long for the pollers, then comes from the store
const CHANGES_KEPT = 30;
const CHANGE_REFUSALS_KEPT = 10;
const BRIEF_MAX = 8000; // what a session knows from the code, passed with a build or a change
const refused = (why) => Object.assign(new Error(`${why[0].toUpperCase()}${why.slice(1)}.`), { status: 400 }); // a pair models.js turns down
const status = (message, code) => Object.assign(new Error(message), { status: code });
function briefOf(brief) {
  const b = brief == null ? "" : String(brief).trim();
  if (b.length > BRIEF_MAX) throw status(`A brief of at most ${BRIEF_MAX} characters.`, 400);
  return b || null;
}

const live = new Map(); // id → a hologram being built or changed, and a while after
const startedListeners = new Set();
let shownId = null; // where a change goes when none is named: the hologram a station opened, or built or changed last

const busy = (h) => h.status === "gathering" || h.status === "writing";
// Out of memory LIVE_AFTER_MS after it ended — not while a change has it again.
function retire(h) {
  setTimeout(() => { if (live.get(h.id) === h && !busy(h)) live.delete(h.id); }, LIVE_AFTER_MS).unref?.();
}

// Every build and change, wherever it was started: the orbit hosts open their station for it and follow it
// (api/holodeck.js /holodeck/events). from: the lines it had before — 0 for a build.
export function onHologramStarted(fn) {
  startedListeners.add(fn);
  return () => startedListeners.delete(fn);
}
function tell(event) {
  for (const fn of startedListeners) {
    try { fn(event); } catch (e) { console.warn(`[holodeck] a start listener failed: ${e.message}`); }
  }
}

// The designer's text, each line as soon as it is whole.
async function streamLines(write, question, how, take, onText) {
  let buf = "";
  await write(question, (delta) => {
    onText(delta);
    buf += delta;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      take(buf.slice(0, i));
      buf = buf.slice(i + 1);
    }
  }, how);
  if (buf.trim()) take(buf);
}

// The model and thinking a build takes when it names none (models.js), with what the station's pickers offer — Claude's,
// then Copilot's as far as they are known (api/holodeck.js reads them first) — and the name the station calls the
// assistant by.
export function holodeckSettings() {
  const c = getConfig().holodeck ?? {};
  const model = c.model ?? DEFAULT_MODEL, models = [...MODELS, ...copilotModels(copilotModelsNow())];
  // A saved Copilot model stays offered while Copilot's list is not read (signed out, slow, failed): the picker would
  // show it blank.
  if (model.startsWith("copilot:") && !models.some((m) => m.id === model)) {
    const id = model.slice("copilot:".length);
    models.push(...copilotModels([{ id, label: id }]));
  }
  return { model, thinking: c.thinking ?? DEFAULT_THINKING, models, thinkingLabels: THINKING_LABELS, assistantName: assistantName() };
}

// The station's pickers: both saved at once, a pair that does not go refused (400).
export function saveHolodeckSettings({ model, thinking } = {}) {
  const why = settingsError(model, thinking);
  if (why) throw refused(why);
  patchConfig({ holodeck: { model, thinking } });
  return holodeckSettings();
}

// The designer's call, streaming its text to onDelta. The owner starts every build (the station, their voice):
// interactive, never held for Claude's reserve. The system prompt is static and the call bare (no CLAUDE.md chain); one warm key —
// the pool keeps a process for the last model and thinking used, a change starts once cold.
async function design(question, onDelta, { model, thinking }) {
  await dispatchChat({
    useCase: "holodeck",
    caller: "holodeck",
    interactive: true,
    question,
    systemInstruction: holodeckPrompt(),
    claudeContext: { ...designContext(model, thinking), maxTurns: 1, warmKey: "holodeck", bare: true, onTextDelta: onDelta },
  });
}

// → the hologram at once ({ id, … }); it builds behind. model and thinking: the station's picks, else the saved ones;
// brief: what a Claude Code session knows from the code (mcp/knowledge-server.mjs holodeck_build). write and gather:
// the tests' own.
export function startHologram(subject, { lens = "auto", model, thinking, brief, write = design, gather = gatherContext } = {}) {
  subject = String(subject ?? "").trim();
  if (!subject) throw Object.assign(new Error("Say what to build."), { status: 400 });
  if (subject.length > 160) throw Object.assign(new Error("A subject of at most 160 characters."), { status: 400 });
  if (!LENSES.includes(lens)) throw Object.assign(new Error(`No lens "${lens}" (${LENSES.join(", ")}).`), { status: 400 });
  const saved = holodeckSettings();
  model ??= saved.model;
  thinking ??= saved.thinking;
  const why = settingsError(model, thinking);
  if (why) throw refused(why);
  brief = briefOf(brief);
  const h = {
    id: randomUUID(),
    subject,
    lens,
    model,
    thinking,
    brief,                         // what a session passed from the code, or null
    createdAt: new Date().toISOString(),
    status: "gathering",          // gathering → writing → done | failed
    title: null,
    lensUsed: null,                // the header's lens, as the designer decided it
    lines: [],                     // what passed schema.js, in order
    rejected: [],                  // [{ error, raw }]
    context: null,                 // { units, facts, note, known }
    timings: { gathered: null, firstText: null, firstPart: null, done: null }, // ms after the start
    error: null,
  };
  live.set(h.id, h);
  shownId = h.id;
  tell({ id: h.id, subject: h.subject, from: 0 });
  build(h, { write, gather })
    .catch((e) => {
      h.status = "failed";
      h.error = e.message;
      console.warn(`[holodeck] "${subject}" failed: ${e.message}`);
    })
    .finally(() => {
      saveHologram(h);
      retire(h);
    });
  return h;
}

async function build(h, { write, gather }) {
  const t0 = Date.now();
  const known = await gather(h.subject);
  h.context = { units: known.units, facts: known.facts, note: known.note, known: known.text?.slice(0, KNOWN_KEPT) ?? null };
  h.timings.gathered = Date.now() - t0;
  h.status = "writing";
  const parse = createLineParser();
  const take = (raw) => {
    const r = parse(raw);
    if (r.skip) return;
    if (r.error) {
      if (h.rejected.length < REJECTED_KEPT) h.rejected.push({ error: r.error, raw: r.raw.slice(0, 300) });
      return;
    }
    const line = r.line;
    if (line.t === "obj") { h.title = line.title; h.lensUsed = line.lens ?? "object"; }
    if (line.t === "part" && h.timings.firstPart == null) h.timings.firstPart = Date.now() - t0;
    h.lines.push(line);
  };
  await streamLines(write, questionFor(h.subject, h.lens, known.text, h.brief), { model: h.model, thinking: h.thinking }, take, (delta) => {
    if (h.timings.firstText == null && delta.trim()) h.timings.firstText = Date.now() - t0;
  });
  h.timings.done = Date.now() - t0;
  if (!h.lines.some((l) => l.t === "part")) throw new Error(h.rejected[0] ? `no part came through (first refusal: ${h.rejected[0].error})` : "Claude wrote no part");
  h.status = "done";
  console.log(`[holodeck] "${h.subject}" → ${h.title} (${h.lensUsed}, ${h.model}, thinking ${h.thinking}): ${h.lines.length} lines, ${h.rejected.length} rejected, first part ${h.timings.firstPart} ms, done ${h.timings.done} ms; knew ${h.context.units} units, ${h.context.facts} facts`);
}

// The hologram a change without an id goes to: the one a station shows, else the newest.
export function shownHologramId() {
  return shownId ?? listHolograms(1)[0]?.id ?? null;
}

// A station shows this one now: a change without a hologram named goes to it.
export function markShown(id) {
  if (!live.has(id) && !readHologram(id)) throw status(`No hologram ${id}.`, 404);
  shownId = id;
}

// The owner's change to a finished hologram ("add components", "connect A with B"): the designer
// sees its lines and writes only what to add — parts, groups, links between what is there and what comes — checked as
// if they followed on, streamed into the same hologram, so the station draws them where it stands; nothing is built
// again. id null: the one shown. → { id, title, from } at once (from: its lines before); the change runs behind.
export function changeHologram(id, text, { model, thinking, brief, write = design, gather = gatherContext } = {}) {
  text = String(text ?? "").trim();
  if (!text) throw status("Say what to add or connect.", 400);
  if (text.length > 400) throw status("A change of at most 400 characters.", 400);
  id ??= shownHologramId();
  if (!id) throw status("There is no hologram to change — build one first.", 404);
  const h = finishedHologram(id);
  const saved = holodeckSettings();
  model ??= saved.model;
  thinking ??= saved.thinking;
  const why = settingsError(model, thinking);
  if (why) throw refused(why);
  brief = briefOf(brief);
  const change = {
    text, brief, model, thinking, at: new Date().toISOString(), status: "writing", from: h.lines.length,
    added: [], removed: [], refused: [], timings: { firstText: null, firstLine: null, done: null }, error: null,
  };
  h.changes = [...(h.changes ?? []), change].slice(-CHANGES_KEPT);
  h.status = "writing";
  shownId = h.id;
  tell({ id: h.id, subject: h.subject, from: change.from });
  amend(h, change, { write, gather })
    .catch((e) => {
      change.status = "failed";
      change.error = e.message;
      console.warn(`[holodeck] change "${text}" to "${h.title}" failed: ${e.message}`);
    })
    .finally(() => {
      h.status = "done";
      saveHologram(h);
      retire(h);
    });
  return { id: h.id, title: h.title, from: change.from };
}

async function amend(h, change, { write, gather }) {
  const t0 = Date.now();
  const parse = createLineParser();
  for (const line of h.lines) parse(JSON.stringify(line)); // the hologram as it stands: its ids, groups and budgets
  // What the assistant knows of what the change names ("add the billing service"), without the semantic search: a
  // "connect the two" would only find what is near its words.
  const known = await gather(change.text, { semantic: false });
  const take = (raw) => {
    const r = parse(raw);
    if (r.skip) return;
    if (r.error) {
      if (change.refused.length < CHANGE_REFUSALS_KEPT) change.refused.push({ error: r.error, raw: r.raw.slice(0, 300) });
      return;
    }
    if (change.timings.firstLine == null) change.timings.firstLine = Date.now() - t0;
    if (r.removed) change.removed.push(...r.removed);
    else if (r.line.t !== "info") change.added.push({ t: r.line.t, id: r.line.id ?? null, name: r.line.name ?? r.line.label ?? null });
    h.lines.push(r.line);
  };
  await streamLines(write, changeQuestionFor(h, change, known.text), { model: change.model, thinking: change.thinking }, take, (delta) => {
    if (change.timings.firstText == null && delta.trim()) change.timings.firstText = Date.now() - t0;
  });
  change.timings.done = Date.now() - t0;
  change.status = "done";
  console.log(`[holodeck] change "${change.text}" to "${h.title}" (${change.model}, thinking ${change.thinking}): ${change.added.length} added, ${change.removed.length} removed, ${change.refused.length} refused, done ${change.timings.done} ms`);
}

// A finished hologram to change: the one in memory, else the stored one (kept in memory while it changes).
function finishedHologram(id) {
  let h = live.get(id);
  if (!h) {
    h = readHologram(id);
    if (!h) throw status(`No hologram ${id}.`, 404);
    live.set(h.id, h);
  }
  if (busy(h)) throw status("It is still being built.", 409);
  if (h.status !== "done") throw status("Only a hologram that came through takes changes.", 409);
  return h;
}

// Remove on a part's card: a "del" line goes onto the hologram at once, no designer asked — the part or group with all
// that sits in it, and the links and infos to any of it, are gone from it as it stands; the stations draw it as any
// other line. A change's designer can write one too ("remove the cache"). → { id, title, from, removed }.
export function removeFromHologram(id, partId) {
  const h = finishedHologram(id);
  const before = standingLines(h.lines).filter((l) => l.t === "grp" || l.t === "part");
  const target = before.find((l) => l.id === partId);
  if (!target) throw status(`No part or group "${partId}" in "${h.title}".`, 404);
  const del = { t: "del", id: partId };
  const left = new Set(standingLines([...h.lines, del]).filter((l) => l.t === "grp" || l.t === "part").map((l) => l.id));
  const removed = before.filter((l) => !left.has(l.id)).map((l) => l.id);
  const from = h.lines.length;
  h.lines.push(del);
  h.changes = [...(h.changes ?? []), {
    text: `remove ${target.name}`, model: null, thinking: null, at: new Date().toISOString(), status: "done", from,
    added: [], removed, refused: [], timings: { firstText: null, firstLine: null, done: null }, error: null,
  }].slice(-CHANGES_KEPT);
  shownId = h.id;
  saveHologram(h);
  retire(h);
  tell({ id: h.id, subject: h.subject, from });
  return { id: h.id, title: h.title, from, removed };
}

// since: how many lines the reader has; only the rest comes.
export function getHologram(id, since = 0) {
  const h = live.get(id) ?? readHologram(id);
  if (!h) throw Object.assign(new Error(`No hologram ${id}.`), { status: 404 });
  const from = Number.isInteger(since) && since > 0 ? since : 0;
  return { ...h, from, lines: h.lines.slice(from), next: h.lines.length };
}

// × on one in the station's list: gone from the store. One still being built is refused (409) —
// its build would save it again when it ends.
export function removeHologram(id) {
  const h = live.get(id);
  if (h && busy(h)) throw status("It is still being built.", 409);
  live.delete(id);
  if (shownId === id) shownId = null;
  if (!deleteHologram(id) && !h) throw status(`No hologram ${id}.`, 404);
}

// The newest first, the ones being built among them; parts as each stands (a removal took some).
export function recentHolograms(limit = 12) {
  const partsOf = (lines) => standingLines(lines).filter((l) => l.t === "part").length;
  const stored = listHolograms(limit).map(({ lines, ...s }) => ({ ...s, parts: partsOf(JSON.parse(lines ?? "[]")) }));
  const building = [...live.values()].filter((h) => !stored.some((s) => s.id === h.id))
    .map((h) => ({ id: h.id, subject: h.subject, title: h.title, lens: h.lensUsed ?? h.lens, status: h.status, createdAt: h.createdAt, parts: partsOf(h.lines) }));
  return [...building, ...stored].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
}
