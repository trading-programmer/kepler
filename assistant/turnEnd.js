// Whether what someone said so far is finished: hands-free asks at each pause (assistant/handsFree.js), so that a thought
// said with a pause in it goes out as one message. The fast model reads the words: a model that listens for it in the
// voice (Smart Turn v3.2) missed three of four sentences cut off in the middle, this one none of 25. Its process starts with
// the microphone, or as the owner begins to speak again after a while: an answer then takes about a second, a fresh one took three.

import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import { SDK_HOME_DIR, claudeAuthProblem, claudeEnv, DEFAULT_MODELS } from "../core/llm.js";
import { chatProvider } from "../core/providers.js";
import { recordUsage } from "../core/usage.js";

const SYSTEM = `Someone talks to a voice assistant and has just paused. You read what they said so far, as speech recognition wrote it: it puts a full stop at every pause, so the full stop means nothing. Say whether they are done or stopped in the middle of a thought: a sentence without its verb or object, a word that calls for more ("and", "because", "they must", "in a"), an announcement whose content is missing.
Each message is a new case of its own.
Reply with JSON only: {"done": true} or {"done": false}.`;
const ASKS = 40; // then a new process: each question makes the next one longer
const IDLE_MS = 15 * 60_000;

/**
 * open(): the process starts, or stays for longer; done(text) → whether that was all, null without Claude; close(). query, provider, record: a
 * test's own.
 */
export function createTurnEnd({ query = sdkQuery, usable = () => chatProvider() === "claude" && !claudeAuthProblem(), record = recordUsage } = {}) {
  let run = null; // the process: { q, inbox, wake, waiting: the questions in their order, asked, cost, over }

  function start() {
    const r = { inbox: [], wake: null, waiting: [], asked: 0, cost: 0, over: false }, model = DEFAULT_MODELS.fast;
    async function* input() {
      while (!r.over) {
        while (r.inbox.length) yield { type: "user", message: { role: "user", content: r.inbox.shift() }, parent_tool_use_id: null };
        await new Promise((resolve) => { r.wake = resolve; });
      }
    }
    r.q = query({ prompt: input(), options: { model, systemPrompt: SYSTEM, tools: [], settingSources: [], strictMcpConfig: true, maxThinkingTokens: 0, persistSession: false, cwd: SDK_HOME_DIR, env: claudeEnv() } });
    (async () => {
      let why = "its process ended";
      try {
        for await (const m of r.q) {
          if (m.type !== "result") continue;
          const { at, resolve, reject } = r.waiting.shift(), done = /"done"\s*:\s*(true|false)/.exec(m.result ?? "")?.[1];
          // Its cost is the process's so far.
          record({ caller: "turn-end", model, resultEvent: { ...m, total_cost_usd: m.total_cost_usd - r.cost }, durationMs: Date.now() - at, interactive: true });
          r.cost = m.total_cost_usd;
          if (done) resolve(done === "true"); else reject(new Error(`no {"done": true|false} in the answer: ${String(m.result ?? m.subtype).slice(0, 80)}`));
        }
      } catch (e) { why = e.message; }
      stop(r, why);
    })();
    return r;
  }
  function stop(r, why) {
    if (run === r) run = null;
    if (r.over) return;
    r.over = true;
    clearTimeout(r.idle);
    r.wake?.();
    r.q.close();
    for (const { reject } of r.waiting.splice(0)) reject(new Error(why));
  }

  return {
    open() {
      if (!run && usable()) run = start();
      if (!run) return;
      const r = run;
      clearTimeout(r.idle);
      r.idle = setTimeout(() => stop(r, "nobody asked"), IDLE_MS);
      r.idle.unref();
    },
    async done(text) {
      if (run?.asked >= ASKS) stop(run, "a new one takes over");
      this.open();
      const r = run;
      if (!r) return null;
      r.asked++;
      return new Promise((resolve, reject) => { r.waiting.push({ at: Date.now(), resolve, reject }); r.inbox.push(text); r.wake?.(); });
    },
    close() { if (run) stop(run, "the microphone is off"); },
  };
}
