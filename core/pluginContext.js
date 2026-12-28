// The context a plugin's activate(ctx) receives: what it can declare (routes, background tasks, chat tools, prompt
// context, briefing and research sources, proactive signals, orbit message handlers, a connection test) and what it
// can use (its settings and secrets, the database, the LLM, the knowledge net, notifications). Declarations are only
// collected here; the server wires them up after every plugin is activated. See docs/plugins.md.
//
// Kepler's heavy modules (LLM, memory, notifications) are imported on first use, never at activation: a plugin is
// activated before the rest of the server is loaded.

import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getConfig, patchConfig } from "./config.js";
import { isSecretSet } from "./secrets.js";
import * as identity from "./identity.js";

// Kepler's own folder: ctx.import resolves against it, wherever the plugin lives.
const KEPLER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function createContext(plugin) {
  const { manifest, dir, builtin } = plugin;
  const id = manifest.id;
  const tag = `[plugin:${id}]`;
  const contributions = {
    routes: [], apiRoutes: [], tasks: [], tools: [], chatContext: [], briefing: [], research: [], proactive: [], feeds: [], playing: [], screens: [], microphones: [],
    testConnection: [], account: [], mascot: [], onStart: [], onStop: [], orbit: new Map(),
  };

  const defaults = Object.fromEntries((manifest.settings ?? []).map((s) => [s.key, s.default ?? null]));
  const settings = () => {
    const own = { ...defaults, ...(getConfig().plugins?.[id] ?? {}) };
    for (const s of manifest.settings ?? []) if (s.path) { const v = s.path.split(".").reduce((n, k) => (n && typeof n === "object" ? n[k] : undefined), getConfig()); if (v !== undefined) own[s.key] = v; }
    return own;
  };

  const needFn = (fn, what) => {
    if (typeof fn !== "function") throw new Error(`${tag} ${what} needs a function`);
  };

  return {
    id,
    manifest,
    dir,
    builtin,
    contributions,
    identity,
    // One of Kepler's own modules by its path in Kepler ("work/jira.js"): a plugin outside plugins/ (the owner's own
    // folder, the marketplace's) cannot reach them by a relative path.
    import: (rel) => {
      const file = path.resolve(KEPLER_ROOT, rel);
      if (path.relative(KEPLER_ROOT, file).startsWith("..")) throw new Error(`${tag} ctx.import: ${rel} is not one of Kepler's modules`);
      return import(pathToFileURL(file).href);
    },

    log: {
      info: (...a) => console.log(tag, ...a),
      warn: (...a) => console.warn(tag, ...a),
      error: (...a) => console.error(tag, ...a),
    },

    // The plugin's settings (manifest defaults overlaid with config `plugins.<id>`), read fresh on every call.
    settings,
    saveSettings: (patch) => patchConfig({ plugins: { [id]: patch } }),
    // A secret declared in the manifest, from the environment (data/secrets.env, .env or the real environment).
    secret: (name) => {
      if (!(manifest.secrets ?? []).some((s) => s.env === name)) throw new Error(`${tag} secret ${name} is not declared in plugin.json`);
      return isSecretSet(name) ? process.env[name].trim() : null;
    },

    // HTTP: fn(router) gets an express Router mounted at /api/plugins/<id>/.
    router: (fn) => { needFn(fn, "router()"); contributions.routes.push({ fn }); },
    // Built-in plugins and the owner's own (pluginDirs) only: a router mounted at /api/, for routes that keep their
    // established paths. A marketplace plugin has its own place.
    apiRouter: (fn) => {
      if (!builtin && !plugin.local) throw new Error(`${tag} apiRouter() is for built-in and local plugins; use router() (mounted at /api/plugins/${id}/)`);
      needFn(fn, "apiRouter()");
      contributions.apiRoutes.push({ fn });
    },

    // A background task: { name, every: seconds | () => seconds, delay?: seconds, run: async () => {}, requiresWorkNetwork?,
    // requiresClaude?: true | () => the model its calls run on }. Its name is prefixed with the plugin id unless it already
    // starts with it.
    task: (t) => {
      needFn(t?.run, "task()");
      if (!t.name) throw new Error(`${tag} task() needs a name`);
      contributions.tasks.push({ ...t, name: t.name.startsWith(id) ? t.name : `${id}:${t.name}` });
    },

    // A chat tool: { name, description, schema (a zod raw shape), handler: async (args, opts) => string, outward?: true
    // for tools that do something (send, create, trigger, or set something here: a timer) — a read-only turn, such as a
    // question from another Kepler, has none of them —, ownerOnly?: true for the owner's own channels only,
    // seen?: (args) => bool: once it worked, the owner sees for themselves what it did (a light is on) — asked for in a room,
    // nothing is said about it; a failure still is (api/chat.js) —, condition?: () => bool }.
    tool: (t) => {
      needFn(t?.handler, "tool()");
      if (!/^[a-zA-Z][\w]{1,63}$/.test(t.name ?? "")) throw new Error(`${tag} tool() needs a name (letters, digits, _)`);
      contributions.tools.push({ condition: () => true, ...t });
    },

    // A block for the chat's per-turn context: fn({ chatId, question, voice, readOnly }) => string | null. Keep it cheap and
    // short. readOnly: the owner's other Kepler asks: leave out what is to stay on this computer.
    chatContext: (fn) => { needFn(fn, "chatContext()"); contributions.chatContext.push({ fn }); },

    // A player, for a bare "pause" or "go on" (assistant/playing.js): { key, label: () => string, playing: async () => true, false,
    // or null where it cannot tell, pause: async () => {}, resume: async () => {} }. pause and resume may return
    // { onPhone: true } where the owner's phone did it, and throw what the owner is told.
    playing: (p) => {
      for (const f of ["label", "playing", "pause", "resume"]) needFn(p?.[f], "playing()");
      if (!p.key) throw new Error(`${tag} playing() needs a key`);
      contributions.playing.push(p);
    },

    // Screens Kepler One can be shown on (assistant/one/index.js provider): { key, list: async () => [{ id, name, weak?, press? }],
    // open: async (id, run) => {}, close: async (id) => {} }. weak: a television's graphics, it gets the film as a video;
    // press: its browser fills the screen only after a key, so the page waits for one.
    screens: (s) => {
      for (const f of ["list", "open", "close"]) needFn(s?.[f], "screens()");
      if (!s.key) throw new Error(`${tag} screens() needs a key`);
      contributions.screens.push(s);
    },

    // Microphones Kepler One can be led with (assistant/one/index.js): { key, list: async () => [{ id, name, place, ready }] }, the
    // best first. place: what its turns carry to /api/voice/ask-stream. What its ear hears and says it tells keplerOne().talk.
    microphones: (m) => {
      needFn(m?.list, "microphones()");
      if (!m.key) throw new Error(`${tag} microphones() needs a key`);
      contributions.microphones.push(m);
    },

    // Material for the morning edition: { key, title, read: async ({ sinceIso }) => string | null }.
    briefingSource: (s) => { needFn(s?.read, "briefingSource()"); contributions.briefing.push(s); },

    // A source for the live feed (the wire plugin): { key, label, how, network?: () => bool, read: async (ctx) => items }.
    // ctx: { since (ISO, the last read's watermark; null the first time), state (an object the source keeps between
    // reads), call() (count one request against the source's API), free() (one that cost nothing: a 304) }. An item:
    // { id (unique, stable), at (ISO), text (one plain line), actor?, place?, url?, refs? ([ticket keys, "pr:owner/repo#1"]),
    // group? (a story key of its own: "chat:<id>"), mine?, level? ("high" | "normal" | "low") }. Throw with .status 429
    // (and .retryAfter seconds) for a rate limit: the source waits. network: it needs the work network (VPN).
    feed: (s) => { needFn(s?.read, "feed()"); if (!s.key) throw new Error(`${tag} feed() needs a key`); contributions.feeds.push(s); },

    // A source for the Research station: { key, label, search: async (query, terms) => [{ title, text, url? }] }.
    researchSource: (s) => { needFn(s?.search, "researchSource()"); contributions.research.push(s); },

    // Signals the proactive check weighs: async () => [{ text, severity: "low" | "med" | "high", at? }].
    proactiveSignals: (fn) => { needFn(fn, "proactiveSignals()"); contributions.proactive.push({ fn }); },

    // The setup wizard's and Settings' "Test connection": async () => ({ ok: bool, detail: string }).
    testConnection: (fn) => { needFn(fn, "testConnection()"); contributions.testConnection.push({ fn }); },
    // The account behind the keys, where the owner signs in to one (OAuth): () => ({ connected, detail?, connectUrl? }).
    // Read whenever Settings shows the plugins, so cheap and local (no network). Not connected, Settings says so and
    // offers connectUrl (a path on this server, or an https address) to sign in.
    account: (fn) => { needFn(fn, "account()"); contributions.account.push({ fn }); },

    // The mascot's look (api/mascot.js): fn() => { id, file } | null — the sprite the figure draws instead of the core one
    // (a PNG or WebP of 1024 px, eyes painted out, background cut out: core/mascot.js spriteOf), id changing with it. Cheap and
    // local; null: the core look. One plugin at a time may give it.
    mascot: (fn) => { needFn(fn, "mascot()"); contributions.mascot.push({ fn }); },

    onStart: (fn) => { needFn(fn, "onStart()"); contributions.onStart.push({ fn }); },
    onStop: (fn) => { needFn(fn, "onStop()"); contributions.onStop.push({ fn }); },

    // Messages from the plugin's UI in the orbit (KeplerOrbit.send(pluginId, type, data)): handler(data, { origin }) => reply;
    // origin: the page is at the "pc" or on the "phone".
    orbit: {
      on: (type, handler) => { needFn(handler, "orbit.on()"); contributions.orbit.set(type, handler); },
      // To every open orbit page: KeplerOrbit.on(pluginId, type, fn) receives it.
      broadcast: async (type, data) => (await import("../assistant/orbitPlugins.js")).broadcast(id, type, data),
    },

    // The database (better-sqlite3). A plugin keeps its own tables, prefixed with its id: migrate(version, sql) runs
    // each numbered migration once.
    db: async () => (await import("./db.js")).default,
    migrate: async (version, sql) => (await import("./pluginDb.js")).migrate(id, version, sql),

    // One LLM call: { prompt, systemInstruction?, model?, maxTurns? } → the answer's text. Runs on the owner's
    // configured provider; background calls wait while Claude is held in reserve.
    llm: async (params) => (await import("./llm.js")).dispatchChat({ caller: `plugin:${id}`, ...params }),

    // The knowledge net: remember a fact (tagged with entities like "service:Foo"), search it.
    memory: {
      add: async (text, { entities = [], validDays = null } = {}) =>
        (await import("../assistant/memoryStore.js")).addMemory(text, `plugin:${id}`, null, { source: id, entities, validDays }),
      search: async (query, topK = 8) => (await import("../assistant/memoryStore.js")).searchMemories(query, topK, 0.3, { countRecall: false }),
    },

    // Tell the owner something on their channels (voice at the PC, chat, the phone), weighed like any proactive line.
    // pictures: [{ url, caption? }] kept by assistant/chatPictures.js, shown with the message in the conversation.
    // origin "phone": the end of something the owner began on the phone — it goes there, whatever the weighing says;
    // place: the plugin's station (its id) a tap on it opens there.
    notify: async ({ text, severity = "low", pictures = [], origin = null, place = null }) => {
      const { dispatchProactiveDecision, pushDone } = await import("../assistant/proactiveDispatcher.js");
      if (origin === "phone") return pushDone({ message: text, severity, origin, place: place && `plugin:${id}:${place}`, triggerSource: `plugin:${id}`, cfg: getConfig() });
      return dispatchProactiveDecision({ decision: { message: text, severity, sources: [], pictures }, triggerSource: `plugin:${id}`, cfg: getConfig() });
    },
  };
}
