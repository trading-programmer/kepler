// assistant/followUp.js — whether a spoken answer waits for the owner's reply now: the phone then opens its microphone
// again for up to half a minute (the voice stream's expects_reply, mobile/android). A question at the answer's end says
// so at once; otherwise a fast model reads its last sentences — "tell me which one" asks too, without a question mark.
import { DEFAULT_MODELS } from "../core/llm.js";
import { forOwner } from "./claudeReserve.js";

const SYSTEM = `You read the end of a voice assistant's spoken answer. Say whether it asks the listener for an answer right now: a question, a choice to make, something to confirm or to tell it. A statement, a summary, a goodbye or an offer for later ("let me know if you need anything") asks for nothing now.
Reply with JSON only: {"reply": true} or {"reply": false}.`;

// The answer's last three sentences: where a question for the listener stands.
const tail = (text) => (text.match(/[^.!?…]+[.!?…]*/g) ?? [text]).map((s) => s.trim()).slice(-3).join(" ");

// llm: brain/llm.js callBrainLlm's arguments → { json, text }; model(): the model to ask.
export function createFollowUp({ llm, model }) {
  return async function expectsReply(text) {
    const said = String(text ?? "").trim();
    if (!said) return false;
    if (/\?["'»«“”)\s]*$/.test(said)) return true;
    const r = await llm({ caller: "follow-up", model: model(), systemInstruction: SYSTEM, question: tail(said) });
    if (typeof r.json?.reply !== "boolean") throw new Error(`follow-up: no {"reply": true|false} in the model's answer: ${String(r.text).slice(0, 80)}`);
    return r.json.reply;
  };
}

export const expectsReply = createFollowUp({
  llm: async (args) => { const { callBrainLlm } = await import("../brain/llm.js"); return forOwner(() => callBrainLlm({ ...args, interactive: true })); },
  model: () => DEFAULT_MODELS.fast,
});
