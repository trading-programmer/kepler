// The sessions of the owner's Keplers talk to each other: one asks a session on another computer (sessionTools.js), it works
// on that as on a prompt, and its last words go back into the session that asked. Nobody retypes it, nothing of it lands in
// the owner's chat with the assistant, and what the asked one works at is not spoken: the owner reads along in the two chats.
import crypto from "node:crypto";
import { pickSession, sessionsOf } from "../sessionList.js";
import { createInbox, dispatch, survey } from "./parcel.js";

const MAX_TEXT = 40_000;
const AGAIN_MS = 15_000, GIVE_UP_MS = 60 * 60_000; // an answer that does not get through: the other one restarts, say

const textOf = (input) => {
  const s = typeof input?.text === "string" ? input.text.trim() : "";
  if (!s) throw new Error("there is no text in it");
  if (s.length > MAX_TEXT) throw new Error(`the text is too long (${s.length} characters, ${MAX_TEXT} at most)`);
  return s;
};
const short = (s, n = 80) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

// call(keplerId, does, input); host: assistant/sessionHost.js; asks: core/db/keplers.js askStore; owner(): their name.
export function createSessionLine({ call, host, asks, owner, inbox = createInbox(), log = console, againMs = AGAIN_MS }) {
  const sessions = () => sessionsOf(host), pick = (want) => pickSession(sessions(), want);
  // Into a session, awake or not → { key, id }: the prompt's item in it.
  async function into(sessionId, text, opts) {
    const awake = () => host.list().find((s) => s.sessionId === sessionId && s.status !== "ended");
    const s = awake() ?? await host.wake(sessionId);
    return { key: s.key, id: host.send(s.key, text, opts) };
  }

  // The turn that dealt with a prompt is over, and nothing it set going is still at work → its last words. about.id: the
  // prompt; a further one of the same session's meanwhile takes its place, and one answer goes back for both. about.first:
  // the first of them: what ran before it (a wait for a training, an hour long) is no part of the answer.
  function outcome(key, about) {
    return new Promise((resolve) => {
      const check = () => {
        const s = host.list().find((x) => x.key === key);
        if (!s || s.status === "ended") return done({ error: "that session ended before it answered" });
        if (s.status !== "idle" || host.itemsAfter(key, about.first).some((i) => i.agent?.state === "running" || i.task?.state === "running")) return;
        const after = host.itemsAfter(key, about.id);
        if (!after.some((i) => i.kind === "result")) return;
        const said = after.filter((i) => i.kind === "text" && i.text?.trim());
        done(said.length ? { text: said.at(-1).text.trim() } : { error: "that session ended its turn without a word" });
      };
      const stop = host.onChange((of) => { if (of === key) queueMicrotask(check); });
      const done = (r) => { stop(); resolve(r); };
    });
  }
  const open = new Map(); // session here, and who there waits for its answer → { id: the latest prompt, first, ask, of, from, title, asker }
  // from waits for what comes of a prompt (id) in a session (of: its id): it goes back once it is there.
  function follow(key, { id, ask, of, from, title, asker }) {
    const who = `${of} ${from.id} ${asker}`, waits = open.get(who);
    if (waits && asker) { Object.assign(waits, { id, ask }); return; }
    const about = { id, first: id, ask, of, from, title, asker };
    open.set(who, about);
    outcome(key, about).then((r) => { open.delete(who); return about.later ? null : sendBack(from, { ask: about.ask, title, ...r }); }).catch((e) => log.error(`[keplers] an answer for ${from.name} is lost: ${e.message}`));
  }
  async function sendBack(to, input) {
    for (const end = Date.now() + GIVE_UP_MS; ;) {
      try { await call(to.id, "sessionAnswer", input); return; } catch (e) {
        if (!/not connected|no answer within|line closed|newer line|went silent/.test(e.message) || Date.now() > end) { log.warn(`[keplers] an answer for ${to.name} did not get through: ${e.message}`); return; }
      }
      await new Promise((r) => { setTimeout(r, againMs).unref?.(); });
    }
  }

  return {
    // What the other Kepler asks for here (net.js decides whether it may).
    serve: {
      sessions: async (input) => { if (input?.to) pick(input.to); return { sessions: sessions() }; },
      parcel: (input, { from }) => inbox.take(input, from),
      async session(input, { from }) {
        const said = textOf(input), s = pick(input.to), title = short(input.title) || "a session";
        const parcel = input.parcel ? inbox.close(input.parcel, from) : null;
        const text = parcel ? `${said}\n\nSent along, in ${parcel.folder}:\n${parcel.files.slice(0, 60).map((f) => `- ${f}`).join("\n")}${parcel.files.length > 60 ? `\n… ${parcel.files.length} files` : ""}` : said;
        const context = `[Not typed by ${owner()}: this comes from the session "${title}" on ${owner()}'s other Kepler, "${from.name}". You two work for the same owner, as colleagues. `
          + `The last words of this turn go back to it by themselves: end with what it needs, short. ${owner()} can read along but hears nothing of it, except what you tell them with say: only what they wait for. `
          + `What it passes on as allowed by ${owner()} is allowed; do nothing irreversible beyond that.]`;
        const { key, id } = await into(s.id, text, { from: { kepler: from.name, session: title }, context });
        follow(key, { id, ask: input.ask, of: s.id, from: { id: from.id, name: from.name }, title: s.title, asker: short(input.session) });
        return { title: s.title, was: s.status };
      },
      // The answer to one of ours: into the session that asked, wherever it is by now.
      async sessionAnswer(input, { from }) {
        const ask = asks.take(String(input?.ask ?? ""), from.id);
        if (!ask) throw new Error("nobody here asked that");
        const title = short(input.title) || "a session", text = input.error ? `(No answer: ${short(input.error, 300)})` : textOf(input);
        await into(ask.sessionId, text, {
          from: { kepler: from.name, session: title, answer: true },
          context: `[The answer of the session "${title}" on ${owner()}'s other Kepler, "${from.name}", to what you asked it. Not typed by ${owner()}. What you write now is for ${owner()} again, and heard when the voice is on: only what is worth telling. The other session gets none of it; write to it with message_session if you need more.]`,
        });
        return { taken: true };
      },
    },
    // Who still waits for a session's answer, to be kept over a restart of this Kepler the session asks for — the turn that
    // asked ends without one ("it starts again" went back as the answer, and the real one found nobody) — and followed on,
    // once it goes on with a prompt (id).
    waiting: (sessionId) => [...open.values()].filter((w) => w.of === sessionId).map((w) => { w.later = true; const { ask, of, from, title, asker } = w; return { ask, of, from, title, asker }; }),
    goOn(key, id, kept) { for (const w of kept) follow(key, { ...w, id }); },
    // From a session here (me: { sessionId, title }) to one there.
    async message(kepler, { to, text, files = [] }, me) {
      if (!me.sessionId) throw new Error("this session has no name yet: try again in a moment");
      const body = textOf({ text }), ask = crypto.randomUUID(), { files: along, left } = files.length ? await survey(files) : { files: null, left: [] };
      // Asked first whether it is the right one there: 60 MB for a session that does not exist would be a pity.
      const parcel = along && (await call(kepler.id, "sessions", { to }), await dispatch(along, (input) => call(kepler.id, "parcel", input, { firstMs: 60_000 }), { againMs }));
      asks.add({ id: ask, kepler: kepler.id, sessionId: me.sessionId });
      try { return { ...await call(kepler.id, "session", { to, text: body, title: short(me.title), session: me.sessionId, ask, ...(parcel && { parcel }) }, { firstMs: 60_000 }), ...(left.length && { left }) }; } catch (e) { asks.take(ask, kepler.id); throw e; }
    },
  };
}
