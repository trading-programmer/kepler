// One voice at a time. The owner has one pair of ears, but a session speaks in a chat, another one on another computer, the
// assistant at the PC or in a room. Who wants to say something of its own accord takes the floor first and waits until the
// others are through; an answer the owner is waiting for (direct) does not wait, the others wait for it. The owner's other
// Keplers (assistant/keplers/) hear how much longer something will be heard here, and tell it of themselves.

const GAP_MS = 700;           // a breath between two voices
const SETTLE_MS = 250;        // both began in the same moment: so long for the other Kepler's word to get here
const HOLD_MS = 6_000;        // the floor is taken, its first sound still being made
const WANT_MS = 1_500;        // the other one's wish counts so long
const MAX_WAIT_MS = 180_000;  // then it speaks all the same: something was not told to its end
const MOST_MS = 10 * 60_000;

// tell({ ms, want }): to the other Keplers; now, sleep: a test's own.
export function createFloor({ now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const here = new Map();  // who speaks here → until when
  const held = new Set();  // … or has only taken the floor
  const there = new Map(); // another Kepler's id → { till, want }: until when it is heard there, until when its wish counts
  let me = "", tell = null, wants = 0;

  const till = (who) => Math.max(0, ...[...here].filter(([w]) => w !== who).map(([, t]) => t), ...[...there.values()].map((x) => x.till));
  const say = () => tell?.({ ms: Math.max(0, Math.round(Math.max(0, ...here.values()) - now())), want: wants > 0 });
  // Whether another Kepler wants it in the same moment and goes first: one of two has to.
  const first = () => ![...there].some(([id, x]) => x.want > now() && id < me);

  // Resolves once who may speak. signal: it does not want to any more.
  async function take(who, { direct = false, signal, holdMs = HOLD_MS } = {}) {
    const end = now() + MAX_WAIT_MS;
    if (!direct) {
      wants++;
      try {
        while (now() < end && !signal?.aborted) {
          const wait = till(who) + GAP_MS - now();
          if (till(who) && wait > 0) { await sleep(Math.min(wait, 1_000)); continue; }
          if (here.has(who) && here.get(who) > now()) break; // it has it already
          if (!there.size) break;
          say();
          await sleep(SETTLE_MS);
          if (till(who) <= now() && first()) break;
        }
      } finally { wants--; }
    }
    if (signal?.aborted) { say(); return; }
    if (!(here.get(who) > now())) { here.set(who, now() + holdMs); held.add(who); }
    say();
  }
  // So much more of it will be heard.
  function sounds(who, ms) {
    here.set(who, Math.min(now() + MOST_MS, Math.max(now(), held.delete(who) ? 0 : here.get(who) ?? 0) + ms));
    say();
  }
  // The owner talks, said with each piece of their sound: theirs for ms from then on.
  function owner(who, ms) { if ((here.get(who) ?? 0) - now() > ms / 2) return; here.set(who, now() + ms); say(); }
  // It is quiet: cut off, or nothing came of it.
  function leave(who) { held.delete(who); if (here.delete(who)) say(); }
  // It has nothing to say after all; what it said before may still be heard.
  function pass(who) { if (held.has(who)) leave(who); }

  return {
    take, sounds, owner, leave, pass,
    // Whether nobody else speaks, and has not for tailMs (a phone is a little behind).
    free: (who, tailMs = 0) => till(who) + tailMs <= now(),
    // The line to the other Keplers (assistant/keplers/index.js): id, this one's own; send({ ms, want }).
    join(id, send) { me = id; tell = send; },
    heard(id, m) { there.set(id, { till: now() + Math.min(MOST_MS, Math.max(0, Number(m?.ms) || 0)), want: m?.want === true ? now() + WANT_MS : 0 }); },
    came() { say(); },
    gone(id) { there.delete(id); },
  };
}

export const floor = createFloor();
