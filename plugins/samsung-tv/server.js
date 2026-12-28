// Samsung TVs (README.md): found in the home network and controlled there (lib/), by the assistant's tools and from the TV
// widget. What they do is read once a minute, so what the remote switches shows here too.
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import * as network from "./lib/net.js";
import { createTv, KEYS } from "./lib/tv.js";
import { createHome } from "./lib/home.js";
import { createPosters } from "./lib/posters.js";
import { createFilms, servicesToOffer, VERDICTS } from "./lib/films.js";

const LOOK_MS = 60_000;

// deps: a test's own { net, ports, secure, pace }.
export default async function activate(ctx, deps = {}) {
  await ctx.migrate(1, `CREATE TABLE IF NOT EXISTS samsung_tvs (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    model TEXT,
    mac TEXT,
    address TEXT NOT NULL,
    token TEXT,
    apps TEXT NOT NULL,
    tvapp TEXT
  );
  CREATE TABLE IF NOT EXISTS samsung_tv_films (id INTEGER PRIMARY KEY, title TEXT NOT NULL, year INTEGER, seen INTEGER NOT NULL, verdict TEXT, note TEXT, at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS samsung_tv_facts (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  const db = await ctx.db();
  const store = {
    tvs: () => db.prepare("SELECT * FROM samsung_tvs").all().map((r) => ({ ...r, apps: JSON.parse(r.apps) })),
    keep: (t) => db.prepare(`INSERT INTO samsung_tvs (id, name, model, mac, address, token, apps, tvapp) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET
      name = excluded.name, model = excluded.model, mac = excluded.mac, address = excluded.address, token = excluded.token, apps = excluded.apps, tvapp = excluded.tvapp`).run(t.id, t.name, t.model, t.mac, t.address, t.token, JSON.stringify(t.apps), t.tvapp),
    forget: (id) => db.prepare("DELETE FROM samsung_tvs WHERE id = ?").run(id),
  };
  const films = createFilms(db);
  const filmsView = () => { const f = films.facts(); return { ...f, offered: servicesToOffer(home.view().tvs.flatMap((t) => t.apps.map((a) => a.name)), f.services) }; };
  const tv = createTv({ ports: deps.ports, secure: deps.secure });
  const home = createHome({ tv, net: deps.net ?? network, store, log: ctx.log, pace: deps.pace, changed: () => ctx.orbit.broadcast("changed", { ...home.view(), films: filmsView() }) });

  ctx.screens(home.screens);
  ctx.playing({ key: "tv", label: home.label, playing: home.playing, pause: home.pause, resume: home.resume });

  let clock = null, failed = null;
  const look = (again) => home.look(again).then(() => { failed = null; }, (e) => { if (e.message !== failed) ctx.log.warn(`the TV was not looked for: ${e.message}`); failed = e.message; });
  ctx.onStart(() => { clock = setInterval(look, LOOK_MS, false); clock.unref(); look(); });
  ctx.onStop(() => { clearInterval(clock); tv.close(); });
  ctx.testConnection(async () => {
    await home.look(true);
    const on = home.view().tvs.filter((t) => t.on);
    return on.length ? { ok: true, detail: on.map((t) => `${t.name}${t.model ? ` (${t.model})` : ""} answers${t.connected ? "" : "; press Connect in the TV widget next"}`).join(", ") } : { ok: false, detail: "No Samsung TV answers: is it on, and in the same network as this computer?" };
  });

  // ── the assistant's hands ──
  ctx.chatContext(() => { const n = home.names(); return n.length ? `Samsung TV you can control (setTv): ${n.join(", ")}.${home.hasTvApp() ? ` "TV an" or "mach TV an" is setTv { app: "TV" }: it switches the set on and opens their channels. "Fernseher an" is setTv { on: true }.` : ""}` : null; });
  ctx.tool({
    name: "setTv",
    fastLane: true, outward: true, ownerOnly: true,
    description: `Controls the owner's Samsung TV: on, off, volume, mute, opening an app (Netflix, YouTube…), pause and play, channels, the remote's keys. "TV off", "TV quieter", "open Netflix on the TV", "pause the film". "Louder" without the TV being named means it only when they were just talking about it, or no music of yours plays; a bare "pause" or "go on" is pausePlaying's. Do it at once, without a word before it and no confirmation; then say in a few words what changed. Switching on takes some seconds. The result is what the TV really does now; what a key did on the screen it cannot tell.`,
    // They see and hear the TV change. What else they wanted to know in the same breath is said.
    seen: ({ andMore, connect, tvApp, title }) => !andMore && !connect && !tvApp && !title,
    schema: {
      tv: z.string().optional().describe("its name, only where there are several"),
      on: z.boolean().optional().describe("only the set itself, on or off (\"Fernseher an\", \"turn the TV set on\", \"TV aus\"). Not for \"TV an\", \"mach TV an\", \"schalte TV an\": there they want to watch their channels, that is app \"TV\", which switches it on as well"),
      app: z.string().optional().describe("the app to open, by its name; \"TV\" for their TV channels (\"open TV\", \"put the TV programme on\"); switches the TV on if needed."),
      title: z.string().optional().describe("with app: opens this film or series there, by the app's own search, the first hit (Netflix, Disney+, Prime Video). As it is called in their country, spelled as the app does, without additions; it has to be in that service (getFilms)"),
      play: z.boolean().optional().describe("with title: true starts it at once, else its page is shown; not in Prime Video, where it could cost"),
      volume: z.number().min(0).max(100).optional().describe("the TV's own scale, 0 to 100: 10 is quiet, 30 is loud"),
      change: z.enum(["louder", "quieter"]).optional().describe("one step from what it is now"),
      mute: z.boolean().optional(),
      channel: z.number().int().min(1).max(9999).optional().describe("the channel's number on their TV; never guess it from a channel's name, ask"),
      press: z.array(z.enum(Object.keys(KEYS))).min(1).max(12).optional().describe("the remote's keys, one after the other"),
      tvApp: z.string().optional().describe("keeps which app shows their TV channels, once they said it (\"with TV I mean Joyn\"); opens nothing"),
      connect: z.literal(true).optional().describe("only once, when the result says it is not connected yet and they sit in front of the TV: it asks there, they choose Allow within a minute"),
      andMore: z.boolean().optional().describe("true when the same message asks for something besides the TV: else, in a room, your answer is not heard"),
    },
    handler: async ({ tv: name, connect, tvApp, andMore, title, play, ...want }) => {
      const asked = Object.fromEntries(Object.entries(want).filter(([, v]) => v !== undefined));
      if (!connect && !tvApp && !title && !Object.keys(asked).length) throw new Error("say what to do: on, app, volume, change, mute, channel, press, title or connect");
      if (!home.looked() || !home.names().length) await home.look();
      const t = home.find(name);
      if (connect) await home.connect(t);
      if (tvApp) home.setTvApp(t, tvApp);
      if (title) {
        if (!want.app) throw new Error("in which app? A title needs one");
        home.title(t, { app: want.app, title, play }).done.catch((e) => { ctx.log.warn(`"${title}" was not opened: ${e.message}`); return ctx.notify({ text: `"${title}" was not opened on the TV: ${e.message}` }); });
        return `On its way: ${want.app} starts anew and "${title}" is typed into its search, about a minute; they should not press anything until then. Whether the first hit is the right one cannot be seen from here.`;
      }
      if (Object.keys(asked).length) await home.set(t, asked); else await home.read(t);
      return home.inWords(t);
    },
  });
  ctx.tool({
    name: "getTv",
    fastLane: true, ownerOnly: true,
    description: "What the owner's Samsung TV does right now: on or off, the app it shows, its volume, and the apps that can be opened. Which film or programme runs it does not tell. Not needed before setTv.",
    schema: { tv: z.string().optional().describe("its name, only where there are several") },
    handler: async ({ tv: name }) => {
      if (!home.looked() || !home.names().length) await home.look();
      const t = home.find(name);
      await home.read(t);
      return `${home.inWords(t)}\nApps: ${t.apps.map((a) => a.name).join(", ") || "not known yet"}`;
    },
  });

  ctx.tool({
    name: "getFilms",
    fastLane: true, ownerOnly: true,
    description: `The films and series the owner knows, what they thought of them, their taste and the streaming services they have. Always before you suggest something to watch. Then pick what fits and is not in there, and look up on the web (webResearch) where it runs in their country right now: only one of their services, and included in the subscription; one that costs extra (often so at Prime Video) you name as such, with its price. Suggest one, two at most, each in a sentence. Agreed on, open it (setTv with app and title). "I know that one" or "not that": keep it with rememberFilms and suggest the next.`,
    schema: {},
    handler: async () => films.inWords(),
  });
  ctx.tool({
    name: "rememberFilms",
    fastLane: true, outward: true, ownerOnly: true,
    description: "Keeps what the owner says about films and series in passing or as an answer to a suggestion: known already, loved, not for them; what they like in general; which streaming services they have. At once and without asking; never what you only assume.",
    schema: {
      films: z.array(z.object({
        title: z.string(), year: z.number().int().optional(),
        seen: z.boolean().optional().describe("true: they know it already"),
        verdict: z.enum(VERDICTS).optional(),
        note: z.string().max(200).optional().describe("why, in their words, a few of them"),
        forget: z.literal(true).optional().describe("takes it out again"),
      })).max(30).optional(),
      taste: z.string().max(600).optional().describe("their taste in a few sentences; replaces the one kept, so take over what still holds (getFilms)"),
      services: z.array(z.string()).optional().describe("all streaming services they have; replaces the list"),
    },
    handler: async ({ films: list, taste, services }) => {
      if (!list?.length && taste === undefined && !services) throw new Error("nothing to keep");
      for (const f of list ?? []) films.remember(f);
      if (taste !== undefined) films.setTaste(taste);
      if (services) films.setServices(services);
      return "Kept.";
    },
  });

  // ── the widget ──
  const view = () => ({ ...home.view(), failed, films: filmsView() });
  ctx.orbit.on("tvs", async (d) => { if (d?.look || !home.looked()) await look(!!d?.look); return view(); });
  ctx.orbit.on("set", async ({ id, want }) => { await home.set(home.one(id), want ?? {}); return view(); });
  ctx.orbit.on("connect", async ({ id }) => { await home.connect(home.one(id)); return view(); });
  ctx.orbit.on("rename", ({ id, name }) => { const n = String(name ?? "").trim().slice(0, 40); if (!n) throw new Error("it needs a name"); home.rename(id, n); return view(); });
  ctx.orbit.on("taste", ({ taste }) => { films.setTaste(String(taste ?? "").trim().slice(0, 600)); return view(); });
  ctx.orbit.on("favourites", ({ favourites }) => { films.setFavourites(String(favourites ?? "").split(/\r?\n/).map((s) => s.trim().slice(0, 120)).filter(Boolean).slice(0, 200)); return view(); });
  ctx.orbit.on("service", ({ name, have }) => { if (!filmsView().offered.includes(name)) throw new Error("no such service"); films.setService(name, !!have); return view(); });

  // ── the Films page: the well-known films and series to tick ──
  const listed = (what) => JSON.parse(fs.readFileSync(new URL(`./lib/known-${what}.json`, import.meta.url), "utf8"));
  const known = [...listed("films"), ...listed("series").map((f) => ({ ...f, tv: true }))], byId = new Map(known.map((f) => [f.id, f]));
  const lang = () => ctx.identity.language();
  ctx.orbit.on("library", () => { posters.fill(known, () => stopped); return films.library(known, lang()); });
  ctx.orbit.on("mark", ({ ids, seen, loved }) => {
    const list = (ids ?? []).map((id) => byId.get(id));
    if (!list.length || list.includes(undefined)) throw new Error("no such film");
    films.mark(list, lang(), { seen, loved });
    ctx.orbit.broadcast("changed", view());
  });
  ctx.orbit.on("add", ({ title }) => { films.remember({ title: String(title ?? "").slice(0, 120), seen: true }); });
  const { DATA_DIR } = await ctx.import("core/firstRun.js");
  const posters = createPosters({ dir: path.join(DATA_DIR, "samsung-tv", "posters"), get: deps.fetch });
  let stopped = false;
  ctx.onStop(() => { stopped = true; });
  ctx.router((r) => r.get("/poster/:id", async (req, res) => {
    const url = byId.get(req.params.id)?.poster;
    if (!url) return res.sendStatus(404);
    try {
      const { file, type } = await posters.file(req.params.id, url);
      res.set({ "Cache-Control": "private, max-age=2592000", "X-Content-Type-Options": "nosniff" }).type(type).sendFile(file, { dotfiles: "allow" });
    } catch (e) { ctx.log.warn(`no poster for ${req.params.id}: ${e.message}`); res.sendStatus(502); }
  }));
  ctx.orbit.on("tvApp", ({ id, app }) => { home.setTvApp(home.one(id), app); return view(); });
  ctx.orbit.on("forget", ({ id }) => { home.forget(id); return view(); });
}
