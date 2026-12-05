// The owner's conversation with the assistant when it runs as a session (assistant.session.enabled): the front desk — the
// fast model with the quick tools (askKepler's frontDesk) — answers first; what it should not answer itself it hands over
// (the handOver tool) with a bridge sentence the owner sees or hears at once, and the owner's assistant session
// (assistant/ownerSession.js) answers with everything it has. One conversation: the front desk reads the thread
// (assistant/memory.js), and the session hears with its next message what the front desk answered meanwhile.
// Pictures and "/deep …" go straight to the session. Every other chat — a colleague's, a call, voice for now, a read-only or
// overridden turn — and a Kepler without the session stays on askKepler as before.

import { askKepler, buildContext } from "./chatAgent.js";
import { DASHBOARD_CHAT, getChatMemory } from "./memory.js";
import { sessionEnabled, ownerTurn, lastSessionTurnAt } from "./ownerSession.js";
import { ownerFirstName } from "../core/identity.js";

const DIRECT = /^\/(deep|opus)\s+/i;

// What the front desk answered since the session's last turn: the session's own thread lacks it.
export function sideAnswers(memory, since) {
  const owner = ownerFirstName();
  const missed = memory.filter((e) => e.via === "front" && (!since || e.ts > since));
  if (!missed.length) return "";
  return `Since your last turn your front desk answered these itself:\n${missed.map((e) => `- ${owner}: ${String(e.question ?? "").slice(0, 400)}\n  you: ${String(e.reply ?? "").slice(0, 400)}`).join("\n")}`;
}

// askKepler's contract ({ text, toolsUsed, toolDetails, deep }) plus via: "front" or "session", and bridge: what the front
// desk said before handing over. deps: a test's stand-ins.
export async function askAssistant(question, ctx = {}, deps = {}) {
  const ask = deps.ask ?? askKepler;
  const turn = deps.ownerTurn ?? ownerTurn;
  const enabled = deps.enabled ?? sessionEnabled();
  if (!enabled || ctx.chatId !== DASHBOARD_CHAT || ctx.voice || ctx.readOnly || ctx.systemPromptOverride || ctx.model) return ask(question, ctx);

  const asked = String(question ?? "").trim();
  const text = asked.replace(DIRECT, "");
  const images = Array.isArray(ctx.images) ? ctx.images : [];
  let bridge = "", brief = "";
  if (!DIRECT.test(asked) && !images.length) {
    // One bridge: the fast model may speak before it hands over (live 2026-12-05: "Einen Augenblick, ich prüfe das." and
    // after the call "Moment, ich schau mir die Git-Historie an."). What it said before the call is the bridge; only when
    // it said nothing, what it says after. The hand-over itself is no tool for the owner's eyes.
    let shown = "", handed = false;
    const front = await ask(text, {
      ...ctx, frontDesk: true,
      onTextDelta: (t) => { if (handed && shown.trim()) return; shown += t; ctx.onTextDelta?.(t); },
      onToolCall: (name, input) => { if (String(name).endsWith("handOver")) { handed = true; return; } ctx.onToolCall?.(name, input); },
    });
    const hand = (front.toolDetails ?? []).find((d) => d.name === "handOver");
    if (!hand) return { ...front, via: "front" };
    bridge = shown.trim();
    brief = String(hand.input?.brief ?? "").trim();
    if (bridge) ctx.onTextDelta?.("\n\n");
  }

  const turnBlocks = deps.turnBlocks ? await deps.turnBlocks(text) : (await buildContext(text, { chatId: DASHBOARD_CHAT, senderName: ctx.senderName })).turnBlocks;
  const context = [
    turnBlocks,
    sideAnswers(deps.memory ?? getChatMemory(DASHBOARD_CHAT), deps.since ?? lastSessionTurnAt()),
    brief ? `Your front desk handed this over with a brief: ${brief}` : "",
    bridge ? `It already told ${ownerFirstName()}: "${bridge}"` : "",
  ].filter(Boolean).join("\n\n");

  const r = await turn({
    text, images, context,
    onDelta: (t) => ctx.onTextDelta?.(t),
    onTool: (name, input) => ctx.onToolCall?.(name, input),
  });
  return { text: r.text, toolsUsed: r.tools.map((t) => t.name), toolDetails: r.tools.map((t) => ({ name: t.name, input: t.input })), deep: true, via: "session", bridge };
}
