// Full-duplex conversation state for the voice companion (prototype, voice.fullDuplex): one owner, one conversation,
// judged here so the companion itself stays thin wiring around hardware. The states are what the owner feels:
// idle → listening (F8 held, partial transcripts streaming in) → thinking (speech ended, no audio yet) → speaking
// (chunks playing) → idle, with interrupted as the moment a barge-in cuts thinking or speaking short. The point of
// the machine is the heard part: when the owner cuts in, the next turn's context carries only what was actually
// heard of the answer, never the part that was still queued — the model must not assume its own unheard words.
//
// Latency is marked per stage against a budget, because the feel of a conversation is mostly these numbers:
// first audio under 800 ms after speech ends, playback stopped under 200 ms after a barge-in.

export const LATENCY_BUDGET_MS = { firstAudio: 800, bargeInStop: 200 };

const STATES = ["idle", "listening", "thinking", "speaking", "interrupted"];

// The words of `text` heard after `elapsedMs` of `totalMs` of playback, cut at a word boundary: a chunk cut
// mid-word was heard up to the last whole word.
export function heardWords(text, elapsedMs, totalMs) {
  if (!text) return "";
  if (!(totalMs > 0) || elapsedMs >= totalMs) return text.trim();
  if (elapsedMs <= 0) return "";
  const cut = Math.floor((text.length * elapsedMs) / totalMs);
  const head = text.slice(0, cut);
  const boundary = head.lastIndexOf(" ");
  return (boundary > 0 ? head.slice(0, boundary) : "").trim();
}

/**
 * One conversation. now: the clock (a test's own). Every method is an event the companion reports; illegal
 * transitions throw, because a state machine that silently swallows events hides exactly the bugs it exists to catch.
 */
export function createConversation({ now = Date.now } = {}) {
  let state = "idle";
  let partial = "";        // the live transcript while listening
  let chunks = [];         // [{ text, startedAt, ms, done }] of the answer being spoken
  let interruption = null; // { heard, unheard, at } of the last barge-in, consumed by the next turn
  let marks = {};          // stage -> timestamp of the current turn

  const mark = (stage) => { marks[stage] ??= now(); };
  const move = (to, ...from) => {
    if (!from.includes(state)) throw new Error(`full-duplex: ${to} from ${state} is no transition`);
    state = to;
  };

  // What of the current answer the owner has heard by now, and what is still unheard.
  function heardSplit() {
    const heard = [];
    const unheard = [];
    for (const c of chunks) {
      if (c.done) heard.push(c.text);
      else if (c.startedAt != null) {
        const part = heardWords(c.text, now() - c.startedAt, c.ms);
        if (part) heard.push(part);
        const rest = c.text.trim().slice(part.length).trim();
        if (rest) unheard.push(rest);
      } else unheard.push(c.text);
    }
    return { heard: heard.join(" ").trim(), unheard: unheard.join(" ").trim() };
  }

  return {
    get state() { return state; },
    get partial() { return partial; },

    /** F8 down: listening starts. From speaking/thinking this is the barge-in — call bargeIn() first. */
    press() {
      move("listening", "idle", "interrupted");
      partial = "";
      chunks = [];
      marks = { speechStart: now() };
    },

    /** A partial transcript from the streaming STT: replaces, never appends (the model revises as it hears). */
    onPartial(text) {
      if (state !== "listening") throw new Error(`full-duplex: a partial transcript while ${state}`);
      partial = String(text ?? "");
      mark("firstPartial");
    },

    /** F8 up (the endpoint): the final transcript is in, the answer is being thought. Returns the transcript. */
    release(finalText) {
      move("thinking", "listening");
      mark("speechEnd");
      mark("finalTranscript");
      // An empty settle (dictation stop raced the start) must not throw the heard partial away.
      const text = String(finalText ?? "").trim() || partial.trim();
      partial = "";
      return text;
    },

    /** A sentence of the answer is synthesized and queued for playback (of one in pieces: the first of them). */
    onChunk(text) {
      if (state !== "thinking" && state !== "speaking") throw new Error(`full-duplex: an answer chunk while ${state}`);
      mark("firstAudio");
      chunks.push({ text: String(text ?? "").trim(), startedAt: null, ms: 0, done: false });
    },

    /** Playback of the oldest queued chunk started, ms long; the ones before it are over. */
    onPlayStart(ms) {
      move("speaking", "thinking", "speaking");
      mark("playbackStart");
      for (const x of chunks) if (x.startedAt != null) x.done = true;
      const c = chunks.find((x) => !x.done && x.startedAt == null);
      if (c) { c.startedAt = now(); c.ms = Number(ms) || 0; }
    },

    /** Playback of the oldest playing chunk ended. */
    onPlayDone() {
      if (state !== "speaking") return; // a killed player's trailing DONE is stale, not an error
      const c = chunks.find((x) => !x.done && x.startedAt != null);
      if (c) c.done = true;
    },

    /** The answer stream and the playback queue are both drained: back to idle. */
    finish() {
      move("idle", "thinking", "speaking", "interrupted");
      chunks = [];
    },

    /**
     * The owner cuts in while Kepler thinks or speaks: playback stops now, the heard part is kept for the next
     * turn, the unheard part is dropped from context. Returns the interruption, or null when there was nothing
     * to interrupt (idle/listening: a plain press).
     */
    bargeIn() {
      if (state !== "thinking" && state !== "speaking") return null;
      mark("bargeIn");
      const { heard, unheard } = heardSplit();
      interruption = { heard, unheard, at: now() };
      chunks = [];
      state = "interrupted";
      mark("playbackStopped");
      return interruption;
    },

    /** The interruption note for the next turn's context, consumed once. Empty when nothing was interrupted. */
    takeInterruptionNote() {
      if (!interruption) return "";
      const { heard, unheard } = interruption;
      interruption = null;
      if (!heard && !unheard) return "[The owner interrupted your previous answer before hearing any of it. Do not repeat it unasked.]";
      return `[The owner interrupted your previous answer. Heard: "${heard}"${unheard ? ` Not heard: "${unheard}" — do not assume the owner knows this part.` : ""}]`;
    },

    /** Stage latencies of the current/last turn in ms, with the budget verdicts. Missing stages stay absent. */
    latency() {
      const between = (a, b) => (marks[a] != null && marks[b] != null ? marks[b] - marks[a] : null);
      const firstAudio = between("speechEnd", "playbackStart");
      const bargeInStop = between("bargeIn", "playbackStopped");
      return {
        speechToFinalTranscript: between("speechEnd", "finalTranscript"),
        speechToFirstAudio: firstAudio,
        bargeInStop,
        withinBudget: {
          firstAudio: firstAudio == null ? null : firstAudio <= LATENCY_BUDGET_MS.firstAudio,
          bargeInStop: bargeInStop == null ? null : bargeInStop <= LATENCY_BUDGET_MS.bargeInStop,
        },
      };
    },
  };
}

/**
 * F8 down: whatever sounds stops. An answer under way is cut (its heard part kept, its stream aborted); an announcement
 * — a done-notice, an alert — runs past the conversation, which is idle then: judged by that alone it talked on into the
 * open microphone, and what it said came back as the owner's words (2026-12-21). Returns the interruption, or null.
 */
export function cutIn(conversation, { playing, stopPlayback, abortTurn }) {
  const cut = conversation.bargeIn();
  if (cut) abortTurn();
  if (cut || playing) stopPlayback();
  return cut;
}

export { STATES as FULL_DUPLEX_STATES };
