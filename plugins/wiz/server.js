// WiZ lamps (README.md): found in the home network and switched there (lib/net.js, lib/home.js), by the assistant's tool
// and from the Lights widget. What they do is read once a minute, so what the WiZ app or Alexa switches shows here too.
import { z } from "zod";
import { createNet } from "./lib/net.js";
import { createHome } from "./lib/home.js";
import { SCENES } from "./lib/lamp.js";

const LOOK_MS = 60_000, FRESH_MS = 5000;

// deps: a test's own { everybody: the addresses all lamps hear, pace, blinkMs }.
export default async function activate(ctx, deps = {}) {
  await ctx.migrate(1, `CREATE TABLE IF NOT EXISTS wiz_lamps (
    mac TEXT PRIMARY KEY,
    name TEXT,
    room INTEGER,
    place INTEGER,
    module TEXT NOT NULL,
    model TEXT,
    address TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS wiz_rooms (id INTEGER PRIMARY KEY, name TEXT NOT NULL)`);
  const db = await ctx.db();
  const store = {
    lamps: () => db.prepare("SELECT * FROM wiz_lamps").all().map((r) => ({ ...r, model: r.model && JSON.parse(r.model) })),
    rooms: () => db.prepare("SELECT * FROM wiz_rooms").all(),
    keep: (l) => db.prepare(`INSERT INTO wiz_lamps (mac, name, room, place, module, model, address) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (mac) DO UPDATE SET
      name = excluded.name, room = excluded.room, place = excluded.place, module = excluded.module, model = excluded.model, address = excluded.address`).run(l.mac, l.name, l.room, l.place, l.module, l.model && JSON.stringify(l.model), l.address),
    nameRoom: (id, name) => (name ? db.prepare("INSERT INTO wiz_rooms (id, name) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name").run(id, name) : db.prepare("DELETE FROM wiz_rooms WHERE id = ?").run(id)),
    forget: (mac) => db.prepare("DELETE FROM wiz_lamps WHERE mac = ?").run(mac),
  };
  const net = createNet({ everybody: deps.everybody, pace: deps.pace, log: ctx.log });
  const home = createHome({ net, store, blinkMs: deps.blinkMs, log: ctx.log, changed: () => ctx.orbit.broadcast("changed", home.view()) });

  let clock = null, failed = null;
  const look = () => home.look().then(() => { failed = null; }, (e) => { if (e.message !== failed) ctx.log.warn(`the lamps were not looked for: ${e.message}`); failed = e.message; });
  ctx.onStart(() => { clock = setInterval(look, LOOK_MS); clock.unref(); look(); });
  ctx.onStop(() => { clearInterval(clock); net.close(); });
  ctx.testConnection(async () => {
    await home.look();
    const lamps = home.view().rooms.flatMap((r) => r.lamps).filter((l) => l.here).length;
    return lamps ? { ok: true, detail: `${lamps} ${lamps === 1 ? "lamp answers" : "lamps answer"}` } : { ok: false, detail: "No lamp answers: is local communication allowed in the WiZ app, and is this computer in the same network?" };
  });

  // ── the assistant's hands ──
  ctx.chatContext(() => { const rooms = home.rooms(); return rooms.length ? `Rooms with lamps you can switch (setLights): ${rooms.join(", ")}.` : null; });
  ctx.tool({
    name: "setLights",
    fastLane: true, outward: true, ownerOnly: true,
    description: `Switches the lamps of the owner's home: on, off, brightness, warmth, colour, a scene, or back to their daily rhythm. "Light off in the living room", "bedroom to 30 percent", "make it warmer", "everything off". Said without a room, they mean the room they speak from, when you are told which; else ask. Do it at once, without a word before it and no confirmation; then say in a few words what changed. The result is what the lamps really do now; it fails when a lamp did not do it, and names it.`,
    // They see the light change. What else they wanted to know in the same breath is said.
    seen: ({ andMore }) => !andMore,
    schema: {
      room: z.string().optional().describe('the room\'s name, or "all" for the whole home'),
      lamp: z.string().optional().describe("one lamp's name, only when they name a single lamp"),
      on: z.boolean().optional().describe("true: on, in its daily rhythm where it has one, else as it was; false: off"),
      brightness: z.number().min(0).max(100).optional().describe("percent"),
      change: z.enum(["brighter", "darker", "warmer", "cooler"]).optional().describe("one step from what it is now"),
      kelvin: z.number().min(1000).max(10_000).optional().describe("the white, for a certain one: 2700 is warm, 4000 neutral, 6500 like daylight"),
      colour: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("#rrggbb"),
      scene: z.enum(SCENES.map((s) => s.name)).optional(),
      rhythm: z.literal(true).optional().describe("back to the rhythm set in the WiZ app, where the light follows the time of day: \"light on automatic again\""),
      andMore: z.boolean().optional().describe("true when the same message asks for something besides the lights (\"light off, and what time is it?\"): else, in a room, your answer is not heard"),
    },
    handler: async ({ room, lamp, rhythm, andMore, ...want }) => {
      const asked = Object.entries({ ...want, auto: rhythm }).filter(([, v]) => v !== undefined);
      if (!asked.length) throw new Error("say what to do: on, brightness, change, kelvin, colour, scene or rhythm");
      if (!home.lookedAt()) await home.look();
      const list = home.find({ room, lamp }), everywhere = room?.trim().toLowerCase() === "all" && !lamp;
      const onlyLit = want.on === undefined && (!!want.change || (everywhere && want.brightness !== 0));
      const done = await home.set(list, Object.fromEntries(asked), { onlyLit });
      if (done.some((r) => r.error)) throw new Error(home.inWords(done));
      return home.inWords(done);
    },
  });
  ctx.tool({
    name: "getLights",
    fastLane: true, ownerOnly: true,
    description: "What the lamps of the owner's home do right now, room by room: on or off, brightness, white or colour. \"Is a light still on?\", \"how bright is it in the hall?\". Not needed before setLights.",
    schema: { room: z.string().optional().describe("the room's name; left out: all") },
    handler: async ({ room }) => { if (!home.lookedAt()) await home.look(); return home.inWords(await home.read(home.find({ room: room ?? "all" }))); },
  });

  // ── the widget ──
  const view = () => ({ ...home.view(), failed });
  const text = (t, max) => String(t ?? "").trim().slice(0, max) || null;
  const errors = (done) => { const bad = done.filter((r) => r.error); if (bad.length) throw new Error(home.inWords(bad)); };
  ctx.orbit.on("lights", async (d) => { if (d?.look || !home.lookedAt()) await look(); else if (Date.now() - home.lookedAt() > FRESH_MS) look(); return view(); });
  ctx.orbit.on("set", async ({ room, mac, want }) => { errors(await home.set(mac ? home.of([mac]) : home.inRoom(Number(room)), want ?? {})); return view(); });
  ctx.orbit.on("blink", async ({ mac }) => { await home.blink(mac); return view(); });
  ctx.orbit.on("nameRoom", ({ room, name }) => { home.nameRoom(Number(room), text(name, 40)); return view(); });
  ctx.orbit.on("nameLamp", ({ mac, name }) => { home.nameLamp(mac, text(name, 40)); return view(); });
  ctx.orbit.on("place", ({ mac, room }) => { home.place(mac, Number(room)); return view(); });
  ctx.orbit.on("forget", ({ mac }) => { home.forget(mac); return view(); });
}
