// assistant/sessionMap.js — a round's map (media/sessionMap.js, the round viewer's first view): the areas of the code the
// round works on — each with its files —, how they connect, and a place on a small grid. One map per round
// (a session's one map grew with every topic and showed the old picture): a small model draws it from that
// round's steps — the running round's as it goes, a few steps at a time; a finished one once —, only while the view shows
// it; what glows where the session works now is the page's, from the items it has anyway (no tokens). As the ✦ pane's
// timeline (assistant/sessionAside.js): the view asks every few seconds while it shows — that lease is the only thing
// that makes the model work.

import { getConfig } from "../core/config.js";
import { languageName } from "../core/identity.js";
import { DEFAULT_MODELS } from "../core/llm.js";
import { forOwner } from "./claudeReserve.js";
import { indexAfter } from "./sessionAside.js";
import * as sessions from "./sessionHost.js";
import { sessionMapOf, saveSessionMap, dropSessionMap } from "../core/db/sessionMaps.js";

export const COLS = 4, ROWS = 6, MAX_NODES = 12, MAX_EDGES = 24;
const MIN_STEPS = 3;        // file steps since the last read that make the next one due
const SETTLE_MS = 8_000;    // after work: a moment for the session's words about it
const FINAL_MS = 3_000;     // after a turn's end
const GAP_MS = 45_000;      // at most one read this often while it works
const WATCH_MS = 45_000;    // the pane asked within this: it looks
const RETRY_MS = 30_000;
const LIVE_MS = 120_000;
const MAX_STEPS = 80;       // the newest steps a read is given

const fail = (status, message) => Object.assign(new Error(message), { status });
const cut = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const settled = (items) => { let n = items.length; while (n && items[n - 1].streaming) n--; return items.slice(0, n); };

// A path as the map keeps it: relative to the session's folder where it lies inside, forward slashes.
export function relPath(p, cwd) {
  const s = String(p ?? "").replace(/\\/g, "/");
  if (!s) return "";
  const c = String(cwd ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (c && s.toLowerCase().startsWith(`${c.toLowerCase()}/`)) return s.slice(c.length + 1);
  return s.replace(/^\.\//, "");
}

// The steps worth a map: tool calls that touch a file or a folder (what they touch, kept short) and the session's words.
export function stepsOf(items, cwd) {
  const out = [];
  for (const it of items) {
    if (it.kind === "user" && it.text?.trim()) out.push(`Asked: ${cut(it.text, 240)}`);
    else if (it.kind === "text" && it.text?.trim()) out.push(`Said: ${cut(it.text, 240)}`);
    else if (it.kind === "tool") {
      const i = it.input ?? {}, file = i.file_path ?? i.notebook_path ?? i.path;
      const what = file ? relPath(file, cwd) : i.pattern ? `"${cut(i.pattern, 60)}"` : i.command ? cut(i.command, 120) : i.url ?? "";
      if (what) out.push(`${String(it.name).replace(/^mcp__.+?__/, "")} ${what}${it.state === "error" ? " (failed)" : ""}`);
    }
  }
  return out.slice(-MAX_STEPS);
}
// A step that touches files: an edit's or a read's file, a search's folder — or a command that names a file (a session
// that edits by script names its files only there; without it such a session never got its map kept up).
const PATH_IN = /[\w-]\.(?:[cm]?[jt]sx?|json|css|scss|html?|md|cs|csproj|py|go|rs|java|kt|ya?ml|toml|sql|sh|ps1|xml|tf|bicep)\b/;
const fileStep = (it) => it.kind === "tool" && (!!(it.input?.file_path ?? it.input?.notebook_path ?? it.input?.path)
  || ((it.name === "Bash" || it.name === "PowerShell") && PATH_IN.test(String(it.input?.command ?? ""))));

const SYSTEM = () => `You keep the map of one round of a coding session: the areas of the code or the system the round works on, as boxes on a small grid, each with the files that belong to it, and arrows for how the areas use or feed each other. A developer glances at it to see where the round works and how the parts connect: areas are concepts ("Portal start", "Scope config", "Chip rendering"), never one box per file. Every name, description and label is in ${languageName()}, whatever language the session uses.
Answer with one JSON object, nothing else:
{"nodes": [{"id": "short-ascii-id", "name": "2 to 4 words", "about": "what this area does, one sentence of at most 18 words", "files": ["path relative to the session's folder", "a folder/ for everything under it", "a glob like src/ui/*.tsx"], "col": 0-${COLS - 1}, "row": 0-${ROWS - 1}}],
 "edges": [{"from": "id", "to": "id", "label": "1 to 3 words"}]}
Rules: 2 to 10 areas, ${MAX_NODES} at most, only areas the round actually touched or that its words name. Keep every id, name and place of the map you are given unless that area really changed; add an area only for something new; drop one only when it was a mistake. Place areas so most arrows run left to right or top to bottom, one area per place. Files: the ones the steps touch, each in the one area it belongs to.`;

// The model's map made safe to draw: ids, sizes and places checked, places made unique (a taken one moves to the next
// free place), arrows only between areas that exist. Nothing usable: an error.
export function normalizeMap(j, cwd) {
  if (!j || typeof j !== "object" || !Array.isArray(j.nodes)) throw new Error("the map came back unreadable");
  const taken = new Set(), ids = new Set(), nodes = [], idOf = new Map(); // the model's id → the one kept
  for (const n of j.nodes.slice(0, MAX_NODES)) {
    const name = cut(n?.name, 40);
    if (!name) continue;
    let id = String(n?.id ?? "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || `area-${nodes.length + 1}`;
    while (ids.has(id)) id = `${id}-${nodes.length + 1}`;
    ids.add(id);
    let col = Math.min(COLS - 1, Math.max(0, Math.round(Number(n?.col) || 0))), row = Math.min(ROWS - 1, Math.max(0, Math.round(Number(n?.row) || 0)));
    for (let k = row * COLS + col; taken.has(`${col}:${row}`) && k < COLS * ROWS; k++) { col = k % COLS; row = Math.floor(k / COLS); }
    if (taken.has(`${col}:${row}`)) for (let k = 0; k < COLS * ROWS; k++) if (!taken.has(`${k % COLS}:${Math.floor(k / COLS)}`)) { col = k % COLS; row = Math.floor(k / COLS); break; }
    taken.add(`${col}:${row}`);
    const files = [...new Set((Array.isArray(n?.files) ? n.files : []).map((f) => relPath(cut(f, 200), cwd)).filter(Boolean))].slice(0, 30);
    nodes.push({ id, name, about: cut(n?.about, 200), files, col, row });
    if (!idOf.has(String(n?.id ?? ""))) idOf.set(String(n?.id ?? ""), id);
  }
  if (!nodes.length) throw new Error("the map came back without an area");
  const seenEdge = new Set(), edges = [];
  for (const e of Array.isArray(j.edges) ? j.edges : []) {
    const from = idOf.get(String(e?.from ?? "")) ?? null, to = idOf.get(String(e?.to ?? "")) ?? null;
    if (!from || !to || from === to || seenEdge.has(`${from}>${to}`)) continue;
    seenEdge.add(`${from}>${to}`);
    edges.push({ from, to, label: cut(e?.label, 30) });
    if (edges.length >= MAX_EDGES) break;
  }
  return { nodes, edges };
}

// A round's map is kept under its session and its round (or range of rounds, "All"): one table row each.
export const mapKey = (sessionId, { from, to }) => `${sessionId}:${from === to ? from : `${from}-${to}`}`;

// llm: brain/llm.js callBrainLlm's arguments → { json, text }, the owner's; host: the session host's list, roundList,
// roundItemsOf, onChange; store: the maps (core/db/sessionMaps.js: of, save, drop by mapKey); model(): the model that
// keeps them; later(fn, ms): a timer.
export function createSessionMap({ llm, host, store, model, later = (fn, ms) => setTimeout(fn, ms).unref?.(), now = Date.now }) {
  // key → { looked, range (the rounds the view shows), due, running, again, steps, last, tried, error }
  const work = new Map();
  const workOf = (key) => { if (!work.has(key)) work.set(key, { looked: -Infinity, range: null, due: null, running: false, again: false, steps: new Set(), last: 0, tried: 0, error: null }); return work.get(key); };
  const looking = (w) => !!w && !!w.range && now() - w.looked <= WATCH_MS;
  const metaOf = (key) => { const m = host.list().find((x) => x.key === key); if (!m) throw fail(404, "no such session here"); return m; };
  const rangeOf = (q) => {
    const from = Number(q?.from), to = q?.to == null ? from : Number(q.to);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) throw fail(400, "the map: from and to, a round's numbers");
    return { from, to };
  };
  // Whether the view shows the round that runs now: only then do the session's new steps make a read due.
  const showsLive = (key, w) => { const run = host.roundList(key).rounds.find((r) => r.running); return !!run && w.range?.to === run.n; };

  function soon(key, ms, { gap = false } = {}) {
    const w = workOf(key), t = now();
    const at = t + (gap ? Math.max(ms, w.last + GAP_MS - t) : ms);
    if (w.due && w.due <= at) return;
    w.due = at;
    later(() => {
      if (w.due !== at) return;
      w.due = null;
      if (w.running) { w.again = true; return; }
      if (looking(w)) read(key).catch(() => {});
    }, at - t);
  }

  // An item of a session someone looks at, in the round it shows running: a read is due after a few file steps and at
  // a turn's end.
  function seen(key, item) {
    const w = work.get(key);
    if (!looking(w) || !item || item.streaming || !(now() - Date.parse(item.at) < LIVE_MS) || !showsLive(key, w)) return;
    if (item.kind === "result") return soon(key, FINAL_MS);
    if (fileStep(item)) {
      w.steps.add(item.id);
      if (w.steps.size >= MIN_STEPS) soon(key, SETTLE_MS, { gap: true });
    }
  }

  // What the shown round did since its map's last read, into its map. The round before it lends its areas' names, so
  // an area that goes on keeps its name.
  async function read(key) {
    const meta = host.list().find((m) => m.key === key);
    const w = workOf(key), range = w.range;
    if (!meta?.sessionId || !range) return;
    if (w.running) { w.again = true; return; }
    w.running = true;
    w.steps.clear();
    w.last = w.tried = now();
    const id = mapKey(meta.sessionId, range);
    try {
      const before = store.of(id);
      const all = host.roundItemsOf(key, range.from, range.to);
      const fresh = settled(all.slice(indexAfter(all, before?.cursor)));
      if (!fresh.some(fileStep)) return;
      const round = host.roundList(key).rounds.find((r) => r.n === range.from);
      const earlier = range.from > 1 ? store.of(mapKey(meta.sessionId, { from: range.from - 1, to: range.from - 1 })) : null;
      const names = earlier?.map?.nodes?.map((n) => n.name) ?? [];
      const r = await llm({
        caller: "session-map", model: model(), systemInstruction: SYSTEM(), disableThinking: true,
        question: `The session: "${meta.title ?? "untitled"}" in ${meta.cwd ?? "?"}.
${range.from === range.to ? `Round ${range.from}` : `Rounds ${range.from}–${range.to}`}${round?.prompt ? `, asked: ${cut(round.prompt, 300)}` : ""}.${names.length ? `\nThe areas of the round before (reuse a name where the same area comes up): ${names.join(", ")}.` : ""}
${before ? `Its map so far:\n${JSON.stringify(before.map)}\n\nWhat it did since:` : "It has no map yet. What it did:"}
${stepsOf(fresh, meta.cwd).map((s) => `- ${s}`).join("\n")}

The JSON object, names in ${languageName()}.`,
      });
      const map = normalizeMap(r.json, meta.cwd);
      const last = fresh.at(-1);
      store.save(id, { map, cursor: { id: last.id, at: last.at ?? null } });
      w.error = null;
    } catch (e) {
      if (e.message !== w.error) console.warn(`[session-map] the map of "${meta.title ?? key}" (round ${range.from}${range.to !== range.from ? `–${range.to}` : ""}) was not drawn: ${e.message}`);
      w.error = e.message;
    } finally {
      w.running = false;
      if (w.again) { w.again = false; soon(key, SETTLE_MS); }
    }
  }

  return {
    seen, read,
    watch: () => host.onChange((key, event, data) => { if (event === "item") seen(key, data); }),
    // The view asks for the map of the rounds it shows: it looks. Another round than before, just opened, or a read that
    // failed a while ago: what that round left unread is read now.
    state(key, q) {
      const meta = metaOf(key), w = workOf(key), range = rangeOf(q);
      const moved = !w.range || w.range.from !== range.from || w.range.to !== range.to;
      const opened = !looking(w) || moved;
      if (moved) { w.range = range; w.steps.clear(); w.error = null; }
      w.looked = now();
      const kept = meta.sessionId ? store.of(mapKey(meta.sessionId, range)) : null;
      if (meta.sessionId && !w.running && (moved || !w.due) && (opened || (now() - w.tried > RETRY_MS && (w.error || !showsLive(key, w))))) {
        const all = host.roundItemsOf(key, range.from, range.to);
        if (settled(all.slice(indexAfter(all, kept?.cursor))).some(fileStep)) soon(key, 0);
      }
      return { key, ...range, cwd: meta.cwd ?? null, map: kept?.map ?? null, updatedAt: kept?.updatedAt ?? null, pending: w.running || !!w.due, error: w.error };
    },
    // Drawn again from nothing (the view's Redraw): the kept map of those rounds dropped, a read at once.
    redraw(key, q) {
      const meta = metaOf(key), w = workOf(key), range = rangeOf(q);
      if (!meta.sessionId) throw fail(409, "the session has no id yet: nothing to draw");
      store.drop(mapKey(meta.sessionId, range));
      w.range = range;
      w.looked = now();
      w.error = null;
      soon(key, 0);
      return this.state(key, q);
    },
  };
}

export const sessionMap = createSessionMap({
  // Only while the owner looks: never held by the background budget.
  llm: async (args) => { const { callBrainLlm } = await import("../brain/llm.js"); return forOwner(() => callBrainLlm({ ...args, interactive: true })); },
  host: sessions,
  store: { of: sessionMapOf, save: saveSessionMap, drop: dropSessionMap },
  model: () => getConfig().sessions?.mapModel || DEFAULT_MODELS.fast,
});
if (!process.env.NODE_TEST_CONTEXT) sessionMap.watch();
