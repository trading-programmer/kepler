// The owner's conversation with the assistant when it runs as a session (assistant.session.enabled): the front desk — the
// fast model with the quick tools (askKepler's frontDesk) — answers first; what it should not answer itself it hands over
// (the handOver tool) with a bridge sentence the owner sees or hears at once, and the owner's assistant session
// (assistant/ownerSession.js) answers with everything it has. One conversation: the front desk reads the thread
// (assistant/memory.js), and the session hears with its next message what the front desk answered meanwhile. Spoken turns
// take the same way: the bridge is said as soon as it is written, and while the session works where someone listens
// (ctx.onThinkingAloud) a short line says what it is doing whenever it has been quiet a while.
// Pictures, files, "/deep …", a message sent with ctx.direct (the phone's switch) and a follow-up to what the session
// answered last (STICKY_MS) go straight to the session. Every other chat — a colleague's, a call, a read-only or overridden
// turn — and a Kepler without the session stays on askKepler as before.
// Put through to one of their sessions (assistant/sessionTalk.js), what the owner says aloud goes to that one instead.

import { askKepler, buildContext } from "./chatAgent.js";
import { DASHBOARD_CHAT, getChatMemory } from "./memory.js";
import { sessionEnabled, ownerTurn, lastSessionTurnAt } from "./ownerSession.js";
import { ownerFirstName, languageName } from "../core/identity.js";
import { phrase } from "../core/i18n.js";
import { dispatchChat, fastModel } from "../core/llm.js";
import { sessionTalk } from "./sessionTalk.js";

const DIRECT = /^\/(deep|opus)\s+/i;
// Once the session answered, the next messages are its for this long: a follow-up is a talk with the one who knows.
const STICKY_MS = 10 * 60_000;

// What the front desk answered since the session's last turn, and the done-notices that went out meanwhile
// (assistant/operator.js): the session's own thread lacks both, and "is it done?" is answered from them.
export function sideAnswers(memory, since) {
  const owner = ownerFirstName();
  const fresh = memory.filter((e) => !since || e.ts > since);
  const missed = fresh.filter((e) => e.via === "front");
  const notices = fresh.filter((e) => e.via === "notice");
  return [
    missed.length ? `Since your last turn your front desk answered these itself:\n${missed.map((e) => `- ${owner}: ${String(e.question ?? "").slice(0, 400)}\n  you: ${String(e.reply ?? "").slice(0, 400)}`).join("\n")}` : "",
    notices.length ? `Since your last turn these reports went to ${owner} in your name — work you set going or touched in a session came to its end; they are what is known of it:\n${notices.map((e) => `- ${String(e.reply ?? "").slice(0, 1500)}`).join("\n")}` : "",
  ].filter(Boolean).join("\n\n");
}

// Thinking aloud: what the session is doing, by the kind of step it took last.
const ALOUD = {
  en: {
    read: "I'm reading up on it.", shell: "I'm running something to check.", web: "I'm looking it up on the web.",
    helper: "I've put a helper on it.", change: "I'm making the change.", memory: "I'm checking what I know about it.",
    kepler: "The other Kepler is looking into it.", session: "I'm asking the session.", still: "Still on it.", stillMore: "Bear with me a moment longer.",
  },
  de: {
    read: "Ich lese mich gerade ein.", shell: "Ich lasse gerade etwas laufen.", web: "Ich schaue gerade im Netz nach.",
    helper: "Ich hab einen Helfer drauf angesetzt.", change: "Ich ändere das gerade.", memory: "Ich schaue nach, was ich dazu weiß.",
    kepler: "Der andere Kepler schaut gerade nach.", session: "Ich frag grad in der Session nach.", still: "Ich bin noch dran.", stillMore: "Einen Moment noch.",
  },
};
const QUIET_MS = 10_000;   // silence before the first line
const MAX_GAP_MS = 60_000; // each further line waits half as long again, up to this

export function stepKind(name) {
  const n = String(name ?? "");
  if (/^(Read|Grep|Glob|LS|NotebookRead)$/.test(n) || /atlas/i.test(n)) return "read";
  if (/^(Bash|PowerShell|BashOutput)$/.test(n)) return "shell";
  if (/^Web(Search|Fetch)$/.test(n)) return "web";
  if (/^(Task|Agent)$/.test(n)) return "helper";
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(n)) return "change";
  if (/recallMemory|lookupEntity|knowledge/i.test(n)) return "memory";
  if (/kepler(Ask|Do)$/.test(n)) return "kepler";
  if (/sessionAsk$/.test(n)) return "session";
  return "still";
}

// A step as the describer reads it: the tool and what it works on, its own description first (a shell command's, a
// helper's), short.
export function stepNote(name, input) {
  const i = input && typeof input === "object" ? input : {};
  const what = i.description ?? i.file_path ?? i.notebook_path ?? i.query ?? i.url ?? i.pattern ?? i.command ?? i.prompt
    ?? (Object.keys(i).length ? JSON.stringify(i) : "");
  return `${String(name ?? "").replace(/^mcp__\w+__/, "")}${what ? `: ${String(what).replace(/\s+/g, " ").slice(0, 200)}` : ""}`;
}

// say(line) whenever the session has been quiet for a while. With describe({ steps, runningMs, said }) — a promise of
// the line — what the steps show, in words (nothing when it fails or the session spoke meanwhile); without, the latest
// step's kind when it is new, else that it is still on it. heard(): the session wrote (the silence starts again, at the
// first gap); step(name, input): it took a step.
export function thinkingAloud(say, { quietMs = QUIET_MS, maxGapMs = MAX_GAP_MS, tickMs = 1000, describe = null } = {}) {
  let last = Date.now(), gap = quietMs, kind = null, said = null, heardAt = 0, asking = false, stopped = false;
  const steps = [];
  let stepAt = Date.now(), line = "";
  const timer = setInterval(() => {
    if (asking || Date.now() - last < gap) return;
    last = Date.now();
    gap = Math.min(gap * 1.5, maxGapMs);
    if (describe) {
      asking = true;
      const asked = last;
      Promise.resolve()
        .then(() => describe({ steps: steps.slice(-5), runningMs: Date.now() - stepAt, said: line }))
        .then((out) => {
          const text = String(out ?? "").trim();
          if (!text || stopped || heardAt > asked) return;
          line = text;
          say(text);
        })
        .catch((e) => console.warn("[thinking-aloud] not described:", e.message))
        .finally(() => { asking = false; });
      return;
    }
    const next = kind && kind !== said ? kind : said === "still" ? "stillMore" : "still";
    said = next;
    try { say(phrase(ALOUD, next)); } catch { /* display only */ }
  }, tickMs);
  timer.unref?.();
  return {
    heard: () => { last = heardAt = Date.now(); gap = quietMs; },
    step: (name, input) => { kind = stepKind(name); steps.push(stepNote(name, input)); stepAt = Date.now(); },
    stop: () => { stopped = true; clearInterval(timer); },
  };
}

// The describer for a spoken turn: the fast model says in one sentence what the session is doing and what for, from the
// owner's words and its latest steps — so the owner learns what runs, not only that something does.
const DESCRIBE_TIMEOUT_MS = 15_000;
export function stepDescriber(request, { chat = dispatchChat } = {}) {
  const owner = ownerFirstName();
  const systemInstruction = `You voice what an AI assistant is doing right now, for ${owner}, who listens while it works. Write ONE short spoken sentence in ${languageName()}, first person, present tense: what it is doing or what is running, concretely, and what for — from ${owner}'s request. Name things the way a person would ("the whole test suite", "the app's chat code"), never a full path or a raw command. A step still running a while: say so, with roughly how long. Never claim a result. Not the same as the line said before. Plain text only.`;
  return async ({ steps, runningMs, said }) => {
    if (!steps.length) return "";
    const question = [
      `${owner} asked: ${String(request).slice(0, 400)}`,
      `Its steps so far, the last one is the current one:\n${steps.map((s) => `- ${s}`).join("\n")}`,
      `The current step started ${Math.round(runningMs / 1000)} s ago.`,
      said ? `Said before: "${said}"` : "",
    ].filter(Boolean).join("\n\n");
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timed out")), DESCRIBE_TIMEOUT_MS); });
    try {
      const r = await Promise.race([chat({ systemInstruction, question, model: fastModel(), caller: "thinking-aloud", useCase: "thinking-aloud", maxTurns: 1 }), late]);
      return String(r?.text ?? "").trim();
    } finally {
      clearTimeout(timer);
    }
  };
}

// askKepler's contract ({ text, toolsUsed, toolDetails, deep, pictures? }) plus via: "front" or "session", bridge: what the
// front desk said before handing over, and the session's pictures ([{ url, caption? }], each to ctx.onPicture as it is shown).
// deps: a test's stand-ins.
export async function askAssistant(question, ctx = {}, deps = {}) {
  const talks = deps.talks ?? sessionTalk;
  if (ctx.voice && ctx.chatId === DASHBOARD_CHAT) {
    const line = talks.through(ctx.place, { fresh: ctx.fresh }), rest = line && !ctx.images?.length && !ctx.files?.length ? talks.leaves(question) : "";
    if (line && rest === null) {
      const said = await talks.say(line, question, { onLine: ctx.onLine, onText: ctx.onTextDelta, onSaid: ctx.onSaid, signal: ctx.signal }).catch((e) => ({ text: talks.failed(e), more: false }));
      return { ...said, toolsUsed: [], toolDetails: [], via: "through" };
    }
    if (line) {
      const back = talks.hangUp(rest);
      if (!rest && !ctx.images?.length && !ctx.files?.length) return { text: back, toolsUsed: [], toolDetails: [], via: "through" };
      if (rest) question = rest;
    }
    talks.spokenAt(ctx.place);
  }
  const ask = deps.ask ?? askKepler;
  const turn = deps.ownerTurn ?? ownerTurn;
  const enabled = deps.enabled ?? sessionEnabled();
  const files = Array.isArray(ctx.files) ? ctx.files : [];
  if (!enabled || ctx.chatId !== DASHBOARD_CHAT || ctx.readOnly || ctx.systemPromptOverride || ctx.model) {
    // A file is read by the session's own tools: askKepler has none for it.
    if (files.length) throw new Error("Files go to the assistant session only — turn on assistant.session.enabled");
    return ask(question, ctx);
  }

  const owner = ownerFirstName();
  const asked = String(question ?? "").trim();
  const images = Array.isArray(ctx.images) ? ctx.images : [];
  const text = asked.replace(DIRECT, "") || (images.length || files.length ? "(see the attachments)" : "");
  let bridge = "", brief = "";
  const memory = deps.memory ?? getChatMemory(DASHBOARD_CHAT);
  const last = memory.at(-1);
  const age = (deps.now ?? Date.now()) - Date.parse(last?.ts ?? "");
  const sticky = last?.via === "session" && age >= 0 && age < STICKY_MS;
  if (!DIRECT.test(asked) && !images.length && !files.length && !ctx.direct && !sticky) {
    // One bridge: the fast model may speak before it hands over (live 2026-12-05: "Einen Augenblick, ich prüfe das." and
    // after the call "Moment, ich schau mir die Git-Historie an."). What it said before the call is the bridge, out at
    // once (a paragraph's end lets the voice say it); only when it said nothing, what it says after. The hand-over itself
    // is no tool for the owner's eyes.
    let shown = "", handed = false, broke = false;
    // The quick tools that may take a minute: another Kepler thinks, a session is asked. Meanwhile it is said that it does.
    let waiting = null;
    const front = await ask(text, {
      ...ctx, frontDesk: true,
      onTextDelta: (t) => { waiting?.heard(); if (broke) return; shown += t; ctx.onTextDelta?.(t); },
      onToolCall: (name, input) => {
        if (["kepler", "session"].includes(stepKind(name)) && ctx.onThinkingAloud) { waiting ??= thinkingAloud(ctx.onThinkingAloud, deps.aloud); waiting.step(name, input); }
        if (!String(name).endsWith("handOver")) return ctx.onToolCall?.(name, input);
        if (handed) return;
        handed = true;
        if (shown.trim()) { broke = true; ctx.onTextDelta?.("\n\n"); }
      },
    }).finally(() => waiting?.stop());
    const hand = (front.toolDetails ?? []).find((d) => d.name === "handOver");
    if (!hand) return { ...front, via: "front" };
    bridge = shown.trim();
    brief = String(hand.input?.brief ?? "").trim();
    if (bridge && !broke) ctx.onTextDelta?.("\n\n");
  }

  const turnBlocks = deps.turnBlocks ? await deps.turnBlocks(text) : (await buildContext(text, { chatId: DASHBOARD_CHAT, senderName: ctx.senderName })).turnBlocks;
  const context = [
    turnBlocks,
    sideAnswers(memory, deps.since ?? lastSessionTurnAt()),
    brief ? `Your front desk handed this over with a brief: ${brief}` : "",
    bridge ? `It already told ${owner}: "${bridge}"` : "",
    files.length ? `${owner} attached ${files.length > 1 ? "these files" : "this file"}, kept on this computer — read ${files.length > 1 ? "them" : "it"} with your tools:\n${files.map((x) => `- ${x.name} (${x.contentType}, ${Math.max(1, Math.round(x.size / 1024))} KB): ${x.path}`).join("\n")}` : "",
    ctx.voice ? `Spoken: ${owner} said this aloud and hears your reply read out. While you work, think aloud: before a step that takes a while, one short sentence of what you are doing — it is said at once. Then answer, without saying that again, in one to three short sentences of plain spoken ${languageName()} (or the language ${owner} spoke), no markup; what needs more (a list, steps, details) may follow as written text — it is shown, not read out.` : "",
  ].filter(Boolean).join("\n\n");

  const aloud = ctx.onThinkingAloud ? thinkingAloud(ctx.onThinkingAloud, deps.aloud ?? { describe: stepDescriber(text) }) : null;
  let r;
  try {
    r = await turn({
      text, images, context,
      onDelta: (t) => { aloud?.heard(); ctx.onTextDelta?.(t); },
      onSaid: () => ctx.onSaid?.(),
      onTool: (name, input) => { aloud?.step(name, input); ctx.onToolCall?.(name, input); },
      onPicture: (picture) => ctx.onPicture?.(picture),
    });
  } finally {
    aloud?.stop();
  }
  return { text: r.text, toolsUsed: r.tools.map((t) => t.name), toolDetails: r.tools.map((t) => ({ name: t.name, input: t.input })), deep: true, via: "session", bridge, pictures: r.pictures };
}
