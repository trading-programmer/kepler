// The owner's other Keplers (net.js), as the rest of this one uses them: on while config keplers.enabled was on at the
// start (app.js), else null.
import crypto from "node:crypto";
import os from "node:os";
import { getConfig } from "../../core/config.js";
import { getMeta, setMeta, keplerStore } from "../../core/db.js";
import { activePlugins } from "../../core/plugins.js";
import { KEPLER_VERSION } from "../../core/version.js";
import { listRepos } from "../../git/repoRegistry.js";
import { speakers, speaksInPieces, ttsEnabled } from "../tts.js";
import { keplers, useKeplers } from "./current.js";
import { createKeplers } from "./net.js";
import { createServices } from "./services.js";

const HOST = os.hostname(); // asked once: it takes Windows a while, and every search in the network asks for the name
export const thisName = () => getConfig().keplers?.name?.trim() || HOST;

// What this one says of itself to those paired with it.
function about() {
  const speaks = ttsEnabled();
  return {
    name: thisName(), about: getConfig().keplers?.about?.trim() || null, version: KEPLER_VERSION,
    repos: listRepos().map((r) => r.name).slice(0, 60),
    plugins: activePlugins().map((p) => p.manifest.name),
    speaks, voices: speaks ? speakers().voices : [], pieces: speaks && speaksInPieces(undefined, { own: true }),
  };
}

export function startKeplers({ port }) {
  if (!getConfig().keplers?.enabled) return null;
  let id = getMeta("keplers.id");
  if (!id) setMeta("keplers.id", id = crypto.randomUUID());
  const net = createKeplers({ id, port, name: thisName, about, store: keplerStore(), serve: createServices({ call: (...a) => net.call(...a) }) });
  net.start();
  useKeplers(net);
  return net;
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
What only another one can know (its repositories, its tools) you ask it for with keplerAsk; a follow-up to what it answered goes to it again. Not reachable: say so, never guess in its place. Unclear which one is meant before something is changed: ask.`;
}
