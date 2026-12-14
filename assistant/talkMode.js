// Talk mode: the owner talks a topic through by voice, away from the screen — every word of an answer is spoken, on the
// chat model with thinking, with the code orientation and the whole conversation in view (assistant/chatAgent.js). The
// owner turns it on and off by saying so (the talkMode tool); a pause ends it, so a quick question tomorrow is quick.

export const TALK_IDLE_MS = 30 * 60 * 1000;

// One owner, one conversation: the state is the process's. A restart ends a talk, as a long pause would.
let lastAt = null;

/** Whether a talk is under way: turned on and not idle for TALK_IDLE_MS. */
export function talking(now = Date.now()) {
  if (lastAt == null) return false;
  if (now - lastAt > TALK_IDLE_MS) lastAt = null;
  return lastAt != null;
}

/** Turns talk mode on or off. */
export function setTalking(on, now = Date.now()) {
  if (typeof on !== "boolean") throw new Error("'on' must be true or false");
  lastAt = on ? now : null;
}

/** A spoken turn of the talk: the pause that ends it counts from here. */
export function talkTurn(now = Date.now()) {
  if (!talking(now)) return false;
  lastAt = now;
  return true;
}
