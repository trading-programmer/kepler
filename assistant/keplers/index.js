// The owner's other Keplers (net.js), as the rest of this one uses them: on while config keplers.enabled was on at the
// start (app.js), else null.
import crypto from "node:crypto";
import os from "node:os";
import { getConfig } from "../../core/config.js";
import { getMeta, setMeta, deleteMeta, keplerStore, askStore, noteStore } from "../../core/db.js";
import { ownerFirstName } from "../../core/identity.js";
import { restartKepler } from "../../core/restart.js";
import { activePlugins } from "../../core/plugins.js";
import { KEPLER_VERSION } from "../../core/version.js";
import { listRepos } from "../../git/repoRegistry.js";
import { speakers, speaksInPieces, ttsEnabled } from "../tts.js";
import { keplers, useKeplers } from "./current.js";
import * as sessionHost from "../sessionHost.js";
import { createKeplers } from "./net.js";
import { createServices } from "./services.js";
import { createSessionLine } from "./sessions.js";
import { othersServer } from "./sessionTools.js";
import { floor } from "../floor.js";

const HOST = os.hostname(); // asked once: it takes Windows a while, and every search in the network asks for the name
export const thisName = () => getConfig().keplers?.name?.trim() || HOST;

// What this one says of itself to those paired with it.
function about() {
  const speaks = ttsEnabled();
  return {
    name: thisName(), about: getConfig().keplers?.about?.trim() || null, version: KEPLER_VERSION,
    repos: listRepos().map((r) => r.name).slice(0, 60),
    plugins: activePlugins().map((p) => p.manifest.name),
    speaks, voices: speaks ? speakers({ own: true }).voices : [], pieces: speaks && speaksInPieces(undefined, { own: true }),
  };
}

// Its half of a talk with a session here (assistant/sessionTalk.js), loaded when first asked for: it needs the session host, which needs this file.
const talkServe = Object.fromEntries(["sessionAsk", "sessionTell", "sessionTalk", "sessionWatch", "sessionGlance", "sessionAllow", "sessionShow"].map((does) => [does, async (input, ctx) => (await import("../sessionTalk.js")).sessionTalk.serve[does](input, ctx)]));

export function startKeplers({ port }) {
  if (!getConfig().keplers?.enabled) return null;
  let id = getMeta("keplers.id");
  if (!id) setMeta("keplers.id", id = crypto.randomUUID());
  const call = (...a) => net.call(...a);
  line = createSessionLine({ call, host: sessionHost, asks: askStore(), owner: ownerFirstName });
  const net = createKeplers({
    id, port, name: thisName, about, store: keplerStore(), floor,
    serve: { ...createServices({ call, port }), ...line.serve, ...talkServe, async restart(_input, { from }) { restartKepler(`${from.name} asked for it`); return {}; } },
  });
  floor.join(id, (m) => net.tellAll({ t: "floor", ...m }));
  net.start();
  useKeplers(net);
  resume().catch((e) => console.error(`[keplers] the session that asked for the restart was not woken: ${e.message}`));
  return net;
}

// A session's own tools for the other Keplers, while there are any (assistant/sessionHost.js); me() → { sessionId, title }.
let line = null;
const RESUME = "keplers.resume";
export const othersOf = (me) => (keplers()?.all().length ? othersServer({ net: keplers(), line, me, restart(what) { setMeta(RESUME, JSON.stringify({ ...what, waiting: line.waiting(what.sessionId) })); restartKepler("a session asked for it"); } }) : {});
// The session that had this Kepler started again goes on.
async function resume() {
  const kept = getMeta(RESUME);
  if (!kept) return;
  deleteMeta(RESUME);
  const { sessionId, then, waiting = [] } = JSON.parse(kept);
  const s = await sessionHost.wake(sessionId);
  // The other Kepler's session it was working for gets its answer now.
  const whose = waiting.length ? ` The session on "${[...new Set(waiting.map((w) => w.from.name))].join('", "')}" that asked you for this still waits: the last words of this turn go back to it.` : "";
  const id = sessionHost.send(s.key, `Kepler has started again, as you asked. ${then?.trim() || "Go on where you were."}`, { from: "kepler", context: `[Automatic, not typed by ${ownerFirstName()}.${whose}]` });
  line.goOn(s.key, id, waiting);
}

// What they left here in the last day, for when the owner asks what became of something.
function lately() {
  const day = Date.now() - 86_400_000, cut = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);
  const notes = noteStore().last(6).filter((n) => Date.parse(n.at) > day);
  return notes.length ? `\nWhat came from them lately (the owner has not been told; say it when they ask):\n${notes.map((n) => `- ${n.at.slice(11, 16)} UTC, "${n.kepler}"${n.about ? ` on “${cut(n.about.replace(/\s+/g, " "), 140)}”` : ""}: ${cut(n.text.replace(/\s+/g, " "), 500)}`).join("\n")}` : "";
}

// The paired ones, for a prompt: who knows what, and which are there.
export function keplersBlock() {
  const all = keplers()?.all() ?? [];
  if (!all.length) return "";
  const list = (xs) => (xs?.length ? xs.join(", ") : null);
  const lines = all.map((k) => `- "${k.name}" (${k.connected ? "connected" : "NOT reachable right now"}): ${[k.about?.about, list(k.about?.repos) && `repositories: ${list(k.about.repos)}`, list(k.about?.plugins) && `plugins: ${list(k.about.plugins)}`, k.about?.may?.act ? "takes work from here" : "takes no work from here, only questions and messages"].filter(Boolean).join("; ")}`);
  return `=== THE OWNER'S OTHER KEPLERS ===
You run on "${thisName()}". The same owner has:
${lines.join("\n")}
What only another one can know (its repositories, its tools) you ask it for with keplerAsk; a follow-up to what it answered goes to it again. Not reachable: say so, never guess in its place. Unclear which one is meant before something is changed: ask.${lately()}`;
}
