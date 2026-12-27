// assistant/sessionAcp.js — a session tab's session on an ACP agent (GitHub Copilot; the owner: Copilot's models
// in the same picker, Opus among them). What the agent streams (session/update) becomes the items a Claude session's
// messages do (assistant/sessionHost.js), its permission requests the same questions. One prompt runs at a time; a
// message sent meanwhile waits for the turn. Copilot keeps its sessions on disk, so Resume loads one and replays it.

import { randomUUID } from "node:crypto";
import { AcpAgent } from "./agents/acp.js";
import { heardNoteWithRule, withoutHeardNote } from "./heardAnswer.js";
import { ownerFirstName } from "../core/identity.js";

// the owner's mode, as the agent gets it: Bypass and Autopilot are answered by Kepler without asking, Edits allows edits,
// reads and searches; Plan and Autopilot are also the agent's own session modes.
export const ACP_MODES = [
  { value: "default", label: "Ask", note: "Asks before every tool call the agent wants to run." },
  { value: "acceptEdits", label: "Edits", note: "Edits, reads and searches without asking; asks before commands." },
  { value: "plan", label: "Plan", note: "The agent's plan mode: it plans the work before it changes anything." },
  { value: "bypassPermissions", label: "Bypass", note: "Runs everything without asking." },
  { value: "autopilot", label: "Autopilot", note: "The agent's autopilot: it allows itself everything and runs until the task is done." },
];
const QUIET_KINDS = new Set(["edit", "read", "search"]);

// The agent's models as the tab's picker lists them: "<name> · <what a prompt costs>" (Copilot bills premium requests).
export function modelsOf(models, efforts) {
  const seen = new Map();
  for (const m of models?.availableModels ?? []) {
    if (seen.has(m.modelId) && !m._meta?.copilotUsage) continue;
    const usage = m._meta?.copilotUsage;
    seen.set(m.modelId, {
      value: m.modelId, name: m.name, resolved: m.modelId, efforts,
      description: `${m.name} · ${usage ? `${usage} premium requests per prompt` : m.description ?? ""}`,
    });
  }
  return [...seen.values()];
}

// A tool call as the tab draws it: an edit as Edit with its diff, a command as Bash, a read as Read; else its title.
function toolOf(t) {
  const raw = t.raw ?? {};
  if (t.kind === "edit" && (t.diff || t.path)) return { name: "Edit", input: { file_path: t.diff?.path ?? t.path, old_string: t.diff?.oldText ?? "", new_string: t.diff?.newText ?? raw.file_text ?? raw.new_str ?? "" } };
  if (t.kind === "execute") return { name: "Bash", input: { command: raw.command ?? t.title, description: raw.description ?? t.title } };
  if (t.kind === "read" && t.path) return { name: "Read", input: { file_path: t.path } };
  return { name: t.title || t.kind || "Tool", input: raw };
}
const STATE = { pending: "running", in_progress: "running", completed: "done", failed: "error" };
const contentText = (content) => (content ?? []).map((c) => c.type === "content" && c.content?.type === "text" ? c.content.text : "").filter(Boolean).join("\n");

// s: the host's session; h: its hands (upsert, itemOf, note, emit, refresh, openAsk, meta); def: the agent
// (assistant/agents/index.js). Starts the agent, opens or loads the session, and returns the driver the host calls.
export async function startAcp(s, h, def, { model, effort, resume, Agent = AcpAgent }) {
  const tools = new Map(); // toolCallId → what the updates told so far
  let open = null;         // the text or thinking that is streaming in
  let agent = null, closing = false;

  // An answer the owner hears is written for it (assistant/heardAnswer.js), and marked so; their own words come back without that note.
  const itemOf = (o) => ({ id: o.id, kind: o.kind, text: o.kind === "user" ? withoutHeardNote(o.text) : o.text, ...(s.heard && o.kind === "text" && { heard: true }) });
  const closeOpen = () => { if (open) { h.upsert(s, itemOf(open)); open = null; } };
  function stream(kind, text) {
    if (!text) return;
    if (!open || open.kind !== kind) {
      closeOpen();
      open = { id: randomUUID(), kind, text: "" };
      if (kind === "user") { open.text = text; h.upsert(s, itemOf(open)); return; }
      h.upsert(s, { ...itemOf(open), streaming: true });
    } else if (kind === "user") { open.text += text; h.upsert(s, itemOf(open)); return; }
    open.text += text;
    h.emit(s, "delta", { id: open.id, text });
  }
  // A tool call's updates each carry only what changed (the completion: its status and output): merged into what came.
  function onTool(u) {
    const t = { ...(tools.get(u.toolCallId) ?? { title: null, kind: null, raw: null, path: null, diff: null, result: null, status: "pending" }) };
    const got = {
      title: u.title, kind: u.kind, raw: u.rawInput, status: u.status,
      path: u.locations?.[0]?.path ?? u.rawInput?.path ?? u.rawInput?.fileName,
      diff: (u.content ?? []).find((c) => c.type === "diff"),
    };
    for (const [k, v] of Object.entries(got)) if (v != null) t[k] = v;
    const out = contentText(u.content) || (typeof u.rawOutput?.content === "string" ? u.rawOutput.content : "");
    if (out) t.result = out.slice(0, 20000);
    tools.set(u.toolCallId, t);
    closeOpen();
    const { name, input } = toolOf(t);
    const state = STATE[t.status] ?? "running";
    h.upsert(s, { id: u.toolCallId, kind: "tool", name, input, state, ...(t.result ? { result: t.result } : {}) });
    h.toolTold?.(s, { id: u.toolCallId, name, input, state });
  }
  function onUpdate(u) {
    switch (u.sessionUpdate) {
      case "agent_message_chunk": if (u.content?.type === "text") stream("text", u.content.text); break;
      case "agent_thought_chunk": if (u.content?.type === "text") stream("thinking", u.content.text); break;
      case "user_message_chunk": if (u.content?.type === "text") stream("user", u.content.text); break; // a loaded session's history
      case "tool_call": case "tool_call_update": onTool(u); break;
      case "plan":
        closeOpen();
        h.upsert(s, { id: `plan-${s.turns}`, kind: "tool", name: "TodoWrite", input: { todos: (u.entries ?? []).map((e) => ({ content: e.content, status: e.status })) }, state: "done" });
        break;
      case "session_info_update": if (u.title && !s.title) { s.title = u.title; h.emit(s, "meta", h.meta(s)); } break;
      case "config_option_update": lastConfig = u.configOptions; applyConfig(lastConfig); h.emit(s, "meta", h.meta(s)); break;
      case "usage_update": s.context = { used: u.used, size: u.size }; break;
    }
  }

  // A permission request: Kepler answers it by the owner's mode, or it waits as their question.
  function onPermission(tc, options) {
    const mode = s.permissionMode;
    if (mode === "bypassPermissions" || mode === "autopilot" || (mode === "acceptEdits" && QUIET_KINDS.has(tc.kind))) return "allow_once";
    const t = tools.get(tc.toolCallId) ?? {};
    const { name, input } = toolOf({ ...t, title: tc.title ?? t.title, kind: tc.kind ?? t.kind, raw: tc.rawInput ?? t.raw, path: tc.locations?.[0]?.path ?? t.path, diff: (tc.content ?? []).find((c) => c.type === "diff") ?? t.diff });
    return new Promise((resolve) => h.openAsk(s, {
      id: randomUUID(), kind: "ask", tool: name, input, toolUseId: tc.toolCallId, title: tc.title ?? null, description: null,
      canAlways: options.some((o) => o.kind === "allow_always"), defaultToNo: false, state: "open",
    }, {
      // A deny cannot carry their words in ACP: they follow as their next message.
      respond: ({ allow, always, message }) => {
        resolve(allow ? (always ? "allow_always" : "allow_once") : "reject_once");
        if (!allow && message?.trim()) queue([{ type: "text", text: message.trim() }]);
      },
      cancel: () => resolve("cancelled"),
    }));
  }

  // The effort is a config option the agent offers only for a model that reasons (Copilot: none for Claude Haiku 4.5,
  // which refused --reasoning-effort low): its levels for the current model, and the one it runs on. The
  // options of a new model come as an update, before set_model answers: the last ones are kept.
  let lastConfig = null;
  function applyConfig(options) {
    const eff = (options ?? []).find((o) => o.id === "reasoning_effort");
    s.effort = eff?.currentValue ?? null;
    const levels = eff ? (eff.options ?? []).map((o) => o.value) : [];
    const current = s.models.find((m) => m.value === s.model);
    if (current) current.efforts = levels;
  }

  async function openSession(load) {
    agent = new Agent(def, {
      cwd: s.cwd, model: s.modelChoice, replay: true, onPermission, onUpdate,
      onExit: (err) => { if (closing) return; s.ended = true; s.busy = false; closeOpen(); h.note(s, `${def.label} stopped: ${err.message}`); h.refresh(s); h.emit(s, "meta", h.meta(s)); },
    });
    await agent.start();
    s.sessionId = load ? await agent.loadSession(load) : await agent.newSession();
    s.models = modelsOf(agent.models, def.efforts);
    s.model = agent.models?.currentModelId ?? s.model;
    lastConfig = agent.configOptions;
    applyConfig(lastConfig);
  }

  // The agent's own mode for the owner's: its plan or autopilot, else its default ("agent"; Copilot names them by URI,
  // …/session-modes#agent).
  async function applyMode(mode) {
    const want = mode === "plan" || mode === "autopilot" ? mode : "agent";
    const id = (agent.modes?.availableModes ?? []).find((m) => m.id === want || m.id.endsWith(`#${want}`))?.id;
    if (id && id !== agent.modes.currentModeId) {
      await agent.setMode(s.sessionId, id);
      agent.modes.currentModeId = id;
    }
  }

  // One prompt at a time: the next waits for the turn.
  const pending = [];
  // A turn is a round (assistant/sessionRounds.js): no hook tells before an ACP agent's tool runs, so the prompt waits for
  // the start state of the session's repo.
  async function drain() {
    if (s.busy || s.ended || !pending.length) return;
    const { blocks: prompt, round, heard } = pending.shift();
    s.heard = heard;
    s.busy = true;
    s.turns += 1;
    h.refresh(s);
    h.emit(s, "meta", h.meta(s));
    const t0 = Date.now();
    try {
      await h.beginRound(s, round ?? { promptId: null, prompt: "" })?.ready; // a denial's words go as a turn of their own
      const r = await agent.prompt(s.sessionId, prompt);
      closeOpen();
      s.requests += agent.requestsPerPrompt();
      h.upsert(s, { id: randomUUID(), kind: "result", ok: r.stopReason === "end_turn", subtype: r.stopReason, durationMs: Date.now() - t0, error: r.stopReason === "end_turn" ? null : r.stopReason });
    } catch (e) {
      closeOpen();
      if (!s.ended) h.note(s, `The turn failed: ${String(e.message ?? e).slice(0, 300)}`);
    } finally {
      s.busy = false;
      h.endRound(s);
      h.refresh(s);
      h.emit(s, "meta", h.meta(s));
      drain();
    }
  }
  function queue(blocks, round, heard = !!s.heard) { pending.push({ blocks, round, heard }); drain(); }

  async function setModel(m) {
    await agent.setModel(s.sessionId, m);
    s.model = s.modelChoice = m;
    applyConfig(lastConfig);
  }
  async function setEffort(level) {
    const offered = s.models.find((m) => m.value === s.model)?.efforts ?? [];
    if (!offered.includes(level)) throw Object.assign(new Error(`${s.model} has no effort ${level}`), { status: 400 });
    await agent.setConfig(s.sessionId, "reasoning_effort", level);
    s.effort = level;
  }

  s.turns = 0;
  s.requests = 0;
  await openSession(resume);
  if (resume) {
    closeOpen();
    for (const item of s.items) if (item.kind === "tool" && item.state === "running") item.state = "stopped";
    // ACP's session/load replays the history without its times: none, rather than the minute it was read back.
    for (const item of s.items) item.at = null;
    s.title ??= s.items.find((i) => i.kind === "user")?.text.slice(0, 80) ?? null;
  }
  if (model && model !== s.model) await setModel(model);
  s.modelChoice = s.model;
  // A level this model does not offer is left to the agent's own default.
  if (effort && (s.models.find((m) => m.value === s.model)?.efforts ?? []).includes(effort)) await setEffort(effort);

  return {
    // Their message as ACP content: the screenshots as image blocks, the text with the attached paths.
    // round: { promptId, prompt } — the round this prompt starts (sessionHost send). heard: the owner hears the answer.
    send(text, images, round, { heard = false } = {}) {
      queue([...(heard ? [{ type: "text", text: heardNoteWithRule(ownerFirstName()) }] : []), ...images.map((img) => ({ type: "image", mimeType: img.mediaType, data: img.data })), ...(text ? [{ type: "text", text }] : [])], round, heard);
    },
    busy: () => s.busy || pending.length > 0,
    async interrupt() {
      pending.length = 0;
      for (const a of s.asks.values()) a.cancel();
      s.asks.clear();
      agent.cancel(s.sessionId);
    },
    setModel,
    async setMode(mode) { await applyMode(mode); },
    setEffort,
    close() { closing = true; agent.close(); },
  };
}
