// What this Kepler does for another one of the owner's (net.js decides whether it may): speaks a text, answers a question
// by only reading, passes a message on to the owner, does a piece of work as if the owner had asked for it here, or answers
// the owner who called it by its name in a room the other one hears.
import { DASHBOARD_CHAT, appendChatMemory } from "../memory.js";
import { ownerFirstName } from "../../core/identity.js";
import { insertProactiveMessage, noteStore } from "../../core/db.js";

const MAX_TEXT = 8_000, MAX_SPOKEN = 4_000;
const textOf = (input, max = MAX_TEXT) => {
  const s = typeof input?.text === "string" ? input.text.trim() : "";
  if (!s) throw new Error("there is no text in it");
  if (s.length > max) throw new Error(`the text is too long (${s.length} characters, ${max} at most)`);
  return s;
};

// This Kepler's own way for what the owner says aloud (api/chat.js), as a room of its own takes it: its events, one by one.
async function* spokenHere(port, body, signal) {
  const res = await fetch(`http://127.0.0.1:${port}/api/voice/ask-stream`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
  let rest = "";
  for await (const text of res.body.pipeThrough(new TextDecoderStream())) {
    const lines = (rest + text).split("\n");
    rest = lines.pop();
    for (const l of lines) if (l) yield JSON.parse(l);
  }
}

// call(id, does, input): to the other Kepler (net.js); port: where this one listens; the rest are a test's stand-ins.
// Whether a turn's text came through another Kepler (ask and act below put it so).
export const viaKepler = (text) => /^\[[^\]]* through their other Kepler, "/.test(text ?? "");

export function createServices({ call, port, log = console, listen = (body, signal) => spokenHere(port, body, signal), speak, answer, work, notify, note = (n) => noteStore().add(n), remember = appendChatMemory }) {
  speak ??= async (what) => (await import("../tts.js")).synthesizeParts(what);
  answer ??= async (question, ctx) => (await import("../chatAgent.js")).askKepler(question, ctx);
  work ??= async (text, ctx) => (await import("../assistantConversation.js")).askAssistant(text, ctx);
  // The owner's word from the other computer, into their chat without a sound. What the Keplers tell each other of their own
  // accord — a late answer, work done — is no message of the owner's: a note beside the chat (note), there when they ask.
  notify ??= async (message, from) => insertProactiveMessage({ severity: "low", triggerSource: `kepler:${from.name}`, message, route: "chat", sources: [], dispatchedAt: new Date().toISOString() });

  // Who asked waits only so long (waitMs), and its line may break meanwhile (signal): what takes longer runs on, and its
  // outcome follows as a message.
  async function inTime(running, { waitMs, from, asked, signal }) {
    let timer, late = false;
    const text = running.then((r) => String(r.text ?? "").trim() || "(no answer)");
    const after = text.catch((e) => `It did not work: ${e.message}`).then(async (outcome) => {
      if (!late && !signal.aborted) return;
      try { await call(from.id, "tell", { text: outcome, asked }); } catch (e) {
        log.warn(`[keplers] ${from.name} did not take the late answer (${e.message}): noted here`);
        note({ kepler: from.name, about: asked, text: outcome });
      }
    });
    after.catch((e) => log.error(`[keplers] a late answer is lost: ${e.message}`));
    try {
      return await Promise.race([text.then((t) => ({ text: t })), new Promise((r) => { timer = setTimeout(() => { late = true; r({ running: true }); }, Math.min(Math.max(Number(waitMs) || 60_000, 1_000), 170_000)); })]);
    } finally { clearTimeout(timer); }
  }

  return {
    // Piece by piece, as the voice here speaks it. own: never through yet another Kepler.
    async voice(input, { signal, part, from }) {
      const text = textOf(input, MAX_SPOKEN);
      for await (const audio of await speak({ text, own: true, quiet: true, turn: input.turn ? `${from.id}:${String(input.turn).slice(0, 80)}` : undefined, speaker: input.voice || undefined })) {
        if (signal.aborted) return;
        part(audio.toString("base64"));
      }
    },
    // Called by its name in a room over there: as if said in a room here, in the owner's own conversation. The other one says
    // the words, in this one's voice.
    async spoken(input, { signal, part, from }) {
      const body = { text: textOf(input), chatId: DASHBOARD_CHAT, quiet: "1", place: `${from.id}:${String(input.place ?? "").slice(0, 80)}`, ...(input.fresh && { fresh: "1" }) };
      for await (const e of listen(body, signal)) part(e);
      return {};
    },
    // A chat of its own per Kepler, so a follow-up finds what was said before.
    async ask(input, { from, signal }) {
      const question = textOf(input), chatId = `dashboard:kepler:${from.id}`, senderName = ownerFirstName();
      const running = answer(`[${senderName} asks this through their other Kepler, "${from.name}", which passes your answer on. Answer in a few plain sentences with what you know or can look up here; from there you can only read, not change or send anything. What you cannot find, say so.]\n${question}`, { chatId, senderName, readOnly: true });
      running.then((r) => remember(chatId, { question, reply: r.text, sender: senderName, toolDetails: r.toolDetails }), () => {});
      return inTime(running, { waitMs: input.waitMs, from, asked: question, signal });
    },
    async act(input, { from, signal }) {
      const task = textOf(input), senderName = ownerFirstName();
      const running = work(`[${senderName} says this through their other Kepler, "${from.name}".]\n${task}`, { chatId: DASHBOARD_CHAT, senderName, direct: true });
      running.then((r) => {
        remember(`dashboard:kepler:${from.id}`, { question: task, reply: r.text, sender: senderName, toolDetails: r.toolDetails, ...(r.via && { via: r.via }) });
        note({ kepler: from.name, about: task, text: String(r.text ?? "").trim() || "(no answer)" });
      }, () => {});
      return inTime(running, { waitMs: input.waitMs, from, asked: task, signal });
    },
    async tell(input, { from }) {
      const text = textOf(input);
      if (input.asked) note({ kepler: from.name, about: String(input.asked), text }); else await notify(`${from.name}: ${text}`, from);
      return { told: true };
    },
  };
}
