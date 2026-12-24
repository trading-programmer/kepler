// The lamps of this home: which there are, in which room, what each does now, and switching them. A lamp only knows the
// number of its room in the WiZ app; the owner gives it its name here, once.
import { backTo, kindOf, pilotFor, scenesOf, stateOf } from "./lamp.js";

const CONFIG_MS = 10 * 60_000; // its room may be changed in the WiZ app
const GONE_MS = 150_000;       // not heard for so long: no power, or out of reach
const plain = (t) => String(t ?? "").toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const NO_ANSWER = "it does not answer: it may have no power at its wall switch";

// store: { lamps() → [{ mac, name, room, place, module, model, address }], rooms() → [{ id, name }], keep(lamp), nameRoom(id, name),
// forget(mac) }; blinkMs: how long a lamp shows which one it is; changed(): something the owner sees changed.
export function createHome({ net, store, blinkMs = 1500, changed = () => {}, log, now = Date.now }) {
  const lamps = new Map(store.lamps().map((l) => [l.mac, { ...l, pilot: null, heardAt: 0, askedAt: 0 }]));
  const roomNames = () => new Map(store.rooms().map((r) => [r.id, r.name]));
  const roomOf = (l) => l.place ?? l.room ?? 0;
  const here = (l) => !!l.pilot && now() - l.heardAt < GONE_MS;
  let lookedAt = 0, shown = "";
  function tell() { const v = JSON.stringify(view()); if (v !== shown) { shown = v; changed(); } }

  function heard(address, pilot) {
    let l = lamps.get(pilot.mac);
    if (!l) { l = { mac: pilot.mac, name: null, room: null, place: null, module: null, model: null, address, askedAt: 0 }; lamps.set(l.mac, l); log.info(`a new lamp: ${l.mac}`); }
    const moved = l.address !== address;
    Object.assign(l, { address, pilot, heardAt: now() });
    if (moved && l.module) store.keep(l);
    return l;
  }
  // What it is, and its room. An old firmware does not know getModelConfig: its module's name has to do.
  async function about(l) {
    const [sys, model] = await Promise.all([net.ask(l.address, "getSystemConfig"), net.ask(l.address, "getModelConfig").catch((e) => { if (e.silent) throw e; return null; })]);
    Object.assign(l, { module: sys.moduleName ?? "", room: sys.roomId || null, model: model && { cctRange: model.cctRange, extRange: model.extRange, minDimLevel: model.minDimLevel }, askedAt: now() });
    store.keep(l);
  }
  // Asks everybody, and those who were there before and did not answer once more by themselves: some networks drop what
  // is meant for all.
  let looking = null;
  function look() {
    return looking ??= (async () => {
      const found = new Set((await net.everyone()).map(([address, pilot]) => heard(address, pilot)));
      await Promise.all([...lamps.values()].filter((l) => !found.has(l) && l.address).map(async (l) => {
        try { const p = await net.ask(l.address, "getPilot"); if (p.mac === l.mac) found.add(heard(l.address, p)); } catch { /* not there: view says so */ }
      }));
      await Promise.all([...found].filter((l) => now() - l.askedAt > CONFIG_MS).map((l) => about(l).catch((e) => log.warn(`${l.mac} did not say what it is: ${e.message}`))));
      lookedAt = now();
      tell();
    })().finally(() => { looking = null; });
  }

  const known = () => [...lamps.values()].filter((l) => l.module !== null);
  // Rooms in the order of their names, the ones without one last.
  function rooms() {
    const names = roomNames(), by = new Map();
    for (const l of known()) by.set(roomOf(l), [...(by.get(roomOf(l)) ?? []), l]);
    return [...by].map(([id, list]) => ({ id, name: names.get(id) ?? null, lamps: list.sort((a, b) => (a.name ?? a.mac).localeCompare(b.name ?? b.mac)) }))
      .sort((a, b) => !a.name - !b.name || String(a.name ?? "").localeCompare(b.name ?? "") || a.id - b.id);
  }
  const labelOf = (l) => l.name ?? `Lamp ${l.mac.slice(-4)}`;
  const roomLabel = (r) => r.name ?? (r.id ? `Room ${r.id}` : "No room");
  function view() {
    return {
      looked: lookedAt > 0,
      rooms: rooms().map((r) => ({ id: r.id, name: r.name, label: roomLabel(r), lamps: r.lamps.map((l) => {
        const k = kindOf(l.module, l.model);
        return { mac: l.mac, name: l.name, label: labelOf(l), moved: l.place !== null, module: l.module, ...k, scenes: scenesOf(k.kind), here: here(l), ...(l.pilot && stateOf(l.pilot)) };
      }) })),
    };
  }

  // The lamps meant by a room's and a lamp's name; "all": every one. Throws with what there is.
  function find({ room, lamp } = {}) {
    const all = rooms(), names = all.map(roomLabel);
    if (!all.length) throw new Error("no WiZ lamp was found in the home network");
    let within = all;
    if (room && plain(room) !== "all") {
      const want = plain(room), exact = all.filter((r) => plain(roomLabel(r)) === want);
      within = exact.length ? exact : all.filter((r) => r.name && (plain(r.name).includes(want) || want.includes(plain(r.name))));
      if (!within.length) throw new Error(`no lamp is in a room "${room}"; there are: ${names.join(", ")}`);
      if (within.length > 1) throw new Error(`"${room}" may be ${within.map(roomLabel).join(" or ")}: which one?`);
    }
    if (lamp) {
      const want = plain(lamp), list = within.flatMap((r) => r.lamps), exact = list.filter((l) => plain(labelOf(l)) === want), hit = exact.length ? exact : list.filter((l) => plain(labelOf(l)).includes(want));
      if (!hit.length) throw new Error(`no lamp "${lamp}"${room ? ` in "${room}"` : ""}; there are: ${list.map(labelOf).join(", ")}`);
      return hit;
    }
    if (!room && all.length > 1) throw new Error(`which room? There are: ${names.join(", ")}, or "all"`);
    return within.flatMap((r) => r.lamps);
  }

  async function tellLamp(l, params) {
    try { await net.ask(l.address, "setPilot", params); } catch (e) {
      if (!e.silent) throw e;
      // It may have another address since: the one it answers from counts.
      const was = l.address;
      for (const [address, pilot] of await net.everyone()) heard(address, pilot);
      if (l.address === was) throw e;
      await net.ask(l.address, "setPilot", params);
    }
    heard(l.address, { ...(await net.ask(l.address, "getPilot")), mac: l.mac });
  }
  // What it does now counts, not what it did a minute ago: the WiZ app or Alexa may have switched it.
  const fresh = (l) => net.ask(l.address, "getPilot").then((p) => heard(l.address, { ...p, mac: l.mac }), () => { l.heardAt = 0; });
  // → [{ lamp, state?, error? }]. onlyLit: a lamp that is off stays off ("warmer", or 30 percent everywhere).
  async function set(list, want, { onlyLit = false } = {}) {
    let to = list;
    if (onlyLit) {
      await Promise.all(list.map(fresh));
      to = list.filter((l) => l.pilot?.state);
      if (!to.length) throw new Error("no light is on there");
    }
    const done = await Promise.all(to.map(async (l) => {
      try { await tellLamp(l, pilotFor(kindOf(l.module, l.model), l.pilot ?? {}, want)); return { lamp: l, state: stateOf(l.pilot) }; } catch (e) {
        if (e.silent) l.heardAt = 0;
        return { lamp: l, error: e.silent ? NO_ANSWER : e.message };
      }
    }));
    tell();
    return done;
  }

  // The other way round for a moment, so the owner sees which one it is.
  async function blink(mac) {
    const l = one(mac);
    await fresh(l);
    const was = l.pilot ?? {};
    try { await tellLamp(l, { state: !was.state }); } catch (e) { throw new Error(e.silent ? `${labelOf(l)}: ${NO_ANSWER}` : e.message); }
    await new Promise((r) => setTimeout(r, blinkMs));
    await tellLamp(l, backTo(was));
    tell();
  }
  function one(mac) { const l = lamps.get(mac); if (!l) throw new Error("no such lamp"); return l; }

  const says = (s) => (!s.on ? "off" : [s.brightness !== null && `${s.brightness} %`, s.auto ? "following its rhythm" : s.scene ?? s.colour ?? (s.kelvin && `${s.kelvin} K`)].filter(Boolean).join(", ") || "on");
  // In words, for the assistant: rooms whose lamps all do the same in one piece.
  function inWords(results) {
    const names = roomNames(), by = new Map();
    for (const r of results) { const id = roomOf(r.lamp); by.set(id, [...(by.get(id) ?? []), r]); }
    return [...by].map(([id, list]) => {
      const each = list.map((r) => r.error ?? says(r.state)), same = new Set(each).size === 1 && !list[0].error;
      return `${roomLabel({ id, name: names.get(id) })}: ${same ? each[0] : list.map((r, i) => `${labelOf(r.lamp)} ${each[i]}`).join("; ")}`;
    }).join("\n");
  }
  async function read(list) { await Promise.all(list.map(fresh)); tell(); return states(list); }
  const states = (list) => list.map((l) => (here(l) ? { lamp: l, state: stateOf(l.pilot) } : { lamp: l, error: NO_ANSWER }));

  return {
    look, view, find, set, blink, inWords, read,
    lookedAt: () => lookedAt,
    rooms: () => rooms().filter((r) => r.name).map((r) => r.name),
    of: (macs) => macs.map(one),
    inRoom: (id) => rooms().find((r) => r.id === id)?.lamps ?? [],
    nameRoom(id, name) { store.nameRoom(id, name); tell(); },
    nameLamp(mac, name) { const l = one(mac); l.name = name; store.keep(l); tell(); },
    place(mac, room) { const l = one(mac); l.place = room === l.room ? null : room; store.keep(l); tell(); },
    forget(mac) { one(mac); lamps.delete(mac); store.forget(mac); tell(); },
  };
}
