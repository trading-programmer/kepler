// The owner's other sessions on Kepler One, by their names beside the clock: one that waits for them (a question, a choice, a
// permission), and one that has answered them since. Nobody speaks of it; "switch to web-app" opens it, and then its name goes.

const LOOK_MS = 2000, MOST = 3, NOBODY = JSON.stringify({ type: "waiting", list: [], more: 0 });

// list() → the sessions of all their Keplers (sessionTalk.overview): { id, title, kepler, status, asks, byOwner }; current(): the id
// of the one that is open, or null; tell(message).
// menu(all, done): the overview of all of them (menu.js), told as { type: "menu", html } when it is different.
export function createWaiting({ list, current, tell, menu = null, lookMs = LOOK_MS, log = console }) {
  let timer = null, busy = false, last = null, page = null;
  const was = new Map(), done = new Map(); // id → its status at the last look, and when the owner spoke to it last; id → when it was seen to be through
  let looks = 0, named = [], every = [], keplers = 0;

  function kinds(all, open) {
    looks++;
    for (const id of [...was.keys()]) if (!all.some((s) => s.id === id)) { was.delete(id); done.delete(id); }
    for (const s of all) {
      // What another Kepler's session asked of it is no answer to the owner.
      const before = was.get(s.id); // so quick that it was never seen at work: the owner has asked it something since
      if (before && s.status === "idle" && (before.status === "working" || before.at !== s.at) && s.byOwner !== false) done.set(s.id, looks);
      if (s.status === "working" || s.id === open) done.delete(s.id);
      was.set(s.id, { status: s.status, at: s.at });
    }
    const twice = (s) => all.filter((x) => x.title === s.title).length > 1;
    const chip = (s, kind) => ({ id: s.id, title: `${s.title}${twice(s) && s.kepler ? ` · ${s.kepler}` : ""}`, kind });
    const others = all.filter((s) => s.id !== open), asks = others.filter((s) => s.asks);
    const answered = others.filter((s) => !s.asks && done.has(s.id)).sort((a, b) => done.get(b.id) - done.get(a.id));
    return [...asks.map((s) => chip(s, "asks")), ...answered.map((s) => chip(s, "done"))];
  }
  async function look() {
    if (busy) return;
    busy = true;
    try {
      const all = await list(), names = kinds(all, await current());
      if (!timer) return;
      const html = menu?.(all, new Set(done.keys())) ?? null;
      if (html !== page) { page = html; tell({ type: "menu", html }); }
      keplers = new Set(all.map((s) => s.kepler ?? null)).size;
      every = all.map(({ id, title }) => ({ id, title }));
      named = names.slice(0, MOST).map(({ id, title }) => ({ id, title }));
      const m = { type: "waiting", list: names.slice(0, MOST).map(({ title, kind }) => ({ title, kind })), more: Math.max(0, names.length - MOST) }, is = JSON.stringify(m);
      if (is === last) return;
      last = is;
      tell(m);
    } catch (e) { log.warn(`[one] the other sessions were not looked at: ${e.message}`); } finally { busy = false; }
  }
  return {
    start() { if (timer) return; page = null; last = NOBODY; was.clear(); done.clear(); timer = setInterval(look, lookMs); timer.unref?.(); look(); },
    again() { last = NOBODY; },
    stop() { clearInterval(timer); timer = null; named = every = []; },
    // The overview as it is now.
    page: () => page ?? "",
    // Whose names stand there: { id, title }.
    names: () => named,
    // Whether they run on more than one Kepler.
    several: () => keplers > 1,
    // All that stand on the overview.
    all: () => every,
  };
}
