// The owner's conversation with the assistant when it runs as a session (assistant.session.enabled): the front desk — the
// fast model with the quick tools (askKepler's frontDesk) — answers first; what it should not answer itself it hands over
// (the handOver tool) with a bridge sentence the owner sees or hears at once, and the owner's assistant session
// (assistant/ownerSession.js) answers with everything it has. One conversation: the front desk reads the thread
// (assistant/memory.js), and the session hears with its next message what the front desk answered meanwhile. Spoken turns
// take the same way: the bridge is said as soon as it is written, then nothing until there is a result (no running report).
// Pictures, files, "/deep …", a message sent with ctx.direct (the phone's switch) and a follow-up to what the session
// answered last (STICKY_MS) go straight to the session. Every other chat — a colleague's, a call, a read-only or overridden
// turn — and a Kepler without the session stays on askKepler as before.
// Put through to one of their sessions (assistant/sessionTalk.js), what the owner says aloud goes to that one instead.

import { askKepler, buildContext } from "./chatAgent.js";
import { DASHBOARD_CHAT, getChatMemory } from "./memory.js";
import { sessionEnabled, ownerTurn, lastSessionTurnAt } from "./ownerSession.js";
import { ownerFirstName, languageName } from "../core/identity.js";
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

// askKepler's contract ({ text, toolsUsed, toolDetails, deep, pictures? }) plus via: "front" or "session", bridge: what the
// front desk said before handing over, and the session's pictures ([{ url, caption? }], each to ctx.onPicture as it is shown).
// deps: a test's stand-ins.
export async function askAssistant(question, ctx = {}, deps = {}) {
  const talks = deps.talks ?? sessionTalk;
  if (ctx.voice && ctx.chatId === DASHBOARD_CHAT) {
    const line = talks.through(ctx.place, { fresh: ctx.fresh }), rest = line && !ctx.images?.length && !ctx.files?.length ? talks.leaves(ctx.said ?? question) : "";
    if (line && rest === null) {
      const said = await talks.say(line, question, { origin: ctx.origin, onLine: ctx.onLine, onText: ctx.onTextDelta, onSaid: ctx.onSaid, signal: ctx.signal }).catch((e) => ({ text: talks.failed(e), more: false }));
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
    // once (onSaid: the voice does not wait for what comes after it); only when it said nothing, what it says after. The hand-over itself
    // is no tool for the owner's eyes.
    let shown = "", handed = false, broke = false;
    const front = await ask(text, {
      ...ctx, frontDesk: true,
      onTextDelta: (t) => { if (broke) return; shown += t; ctx.onTextDelta?.(t); },
      onToolCall: (name, input) => {
        if (!String(name).endsWith("handOver")) return ctx.onToolCall?.(name, input);
        if (handed) return;
        handed = true;
        if (shown.trim()) { broke = true; ctx.onTextDelta?.("\n\n"); ctx.onSaid?.(); }
      },
    });
    const hand = (front.toolDetails ?? []).find((d) => d.name === "handOver");
    if (!hand) return { ...front, via: "front" };
    bridge = shown.trim();
    brief = String(hand.input?.brief ?? "").trim();
    if (bridge && !broke) { ctx.onTextDelta?.("\n\n"); ctx.onSaid?.(); }
  }

  const turnBlocks = deps.turnBlocks ? await deps.turnBlocks(text) : (await buildContext(text, { chatId: DASHBOARD_CHAT, senderName: ctx.senderName })).turnBlocks;
  const context = [
    turnBlocks,
    sideAnswers(memory, deps.since ?? lastSessionTurnAt()),
    brief ? `Your front desk handed this over with a brief: ${brief}` : "",
    bridge ? `It already told ${owner}: "${bridge}"` : "",
    files.length ? `${owner} attached ${files.length > 1 ? "these files" : "this file"}, kept on this computer — read ${files.length > 1 ? "them" : "it"} with your tools:\n${files.map((x) => `- ${x.name} (${x.contentType}, ${Math.max(1, Math.round(x.size / 1024))} KB): ${x.path}`).join("\n")}` : "",
    ctx.voice ? `Spoken: ${owner} said this aloud and hears your reply read out. Answer in one to three short sentences of plain spoken ${languageName()} (or the language ${owner} spoke), no markup; what needs more (a list, steps, details) may follow as written text — it is shown, not read out.` : "",
  ].filter(Boolean).join("\n\n");

  const r = await turn({
    text, images, context, origin: ctx.origin,
    onDelta: (t) => ctx.onTextDelta?.(t),
    onSaid: () => ctx.onSaid?.(),
    onTool: (name, input) => ctx.onToolCall?.(name, input),
    onPicture: (picture) => ctx.onPicture?.(picture),
  });
  return { text: r.text, toolsUsed: r.tools.map((t) => t.name), toolDetails: r.tools.map((t) => ({ name: t.name, input: t.input })), deep: true, via: "session", bridge, pictures: r.pictures };
}
