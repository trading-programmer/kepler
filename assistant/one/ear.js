// Kepler One led with this computer's own microphone, no key and no name: the page on its monitor sends what it hears
// (media/one/ear.js) through hands-free (assistant/handsFree.js), and what the owner said goes the way every voice goes,
// /api/voice/ask-stream. The page speaks the answer, so the browser takes its own voice out of what it hears.

import { createHandsFree } from "../handsFree.js";

export const PLACE = "pc:open";
const KEY = "one", CHAT = "dashboard:owner";
const LOOKED_MS = 1000; // the voice filter lets the first words through so much later (ownerVoice.js)

// talk: the big screen's (talk.js); port(); hands, fetch: a test's own.
export function createEar({ talk, port, hands = createHandsFree, fetch = globalThis.fetch, log = console }) {
  let turn = null, words = "", mic = null; // the answer under way: its AbortController; the microphone open
  const cut = () => { turn?.abort(); turn = null; talk.hush(PLACE); };
  const free = hands({ send: (key, text, client, how) => { ask(text, how).catch((e) => { if (e.name !== "AbortError") log.warn(`[one] the question was not answered: ${e.message}`); }); }, interrupt: async () => cut() });

  // began, sure: a permission counts only for what stood there when the owner began to say it, and only in a voice known as theirs (allow.js).
  async function ask(text, { began, sure }) {
    cut();
    const mine = turn = new AbortController();
    words = "";
    try {
      const known = await sure();
      const res = await fetch(`http://127.0.0.1:${port()}/api/voice/ask-stream`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, chatId: CHAT, place: PLACE, spoke: Date.now() - began + LOOKED_MS, sure: known === true ? "1" : known || "0" }), signal: mine.signal });
      if (!res.ok) throw new Error(`the assistant answered ${res.status}`);
      const decoder = new TextDecoder();
      let rest = "";
      for await (const chunk of res.body) {
        const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
        rest = lines.pop();
        for (const m of lines.filter(Boolean).map((l) => JSON.parse(l))) {
          if (m.type === "audio" && m.text) { words += `${words && " "}${m.text}`; free.saying(KEY, words); } // against its echo
          if (m.type === "error") throw new Error(m.message);
        }
      }
    } finally { if (turn === mine) turn = null; }
  }

  return {
    async open(id) { await free.open(KEY, { id }); mic = id; },
    // Kepler One is closed, however that came.
    end() { if (mic) { free.close(mic); mic = null; cut(); } },
    // A piece of what the page hears; speaking: whether it plays the voice. → what came of it, for the page too.
    push(id, pcm, { speaking = false } = {}) {
      const heard = free.push(KEY, id, pcm, { speaking });
      for (const e of heard.events) {
        if (e.type === "speech") { cut(); talk.at(PLACE, "listening"); }
        else if (e.type === "text") talk.heard(PLACE, e.text);
        else if (e.type === "quiet" || e.type === "stop") { cut(); talk.at(PLACE, "idle"); }
        else if (e.type === "nothing") talk.at(PLACE, "idle");
        else if (e.type === "error") log.warn(`[one] the microphone: ${e.error}`);
      }
      return heard;
    },
  };
}
