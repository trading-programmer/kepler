// The TVs of this home: which there are, what each does now, and doing on them what the owner wants.
import { APPS, KEYS } from "./tv.js";
import { typed, wayFor } from "./title.js";

const APPS_MS = 24 * 3600_000, STEP = 3;
// "Disney+" and "disney plus", "YouTube" and "you tube" are the same.
const plain = (t) => String(t ?? "").toLowerCase().normalize("NFKC").replaceAll("+", "plus").replace(/[^\p{L}\p{N}]+/gu, "");
const CONNECT = "it does not take the remote's keys from here yet: connect it (setTv with connect, or Connect in the TV widget) and choose Allow on the TV";

// What they call watching TV: the app with the channels, which they name once (tvApp).
const PROGRAMME = new Set(["tv", "livetv", "television", "fernsehen", "fernseher"]);

// store: { tvs() → [{ id, name, model, mac, address, token, apps, tvapp }], keep(tv), forget(id) }; tv: lib/tv.js; net: lib/net.js;
// pace: a test's own, below 1 it waits shorter; changed(): something the owner sees changed.
export function createHome({ tv, net, store, log, pace = 1, changed = () => {}, now = Date.now }) {
  const tvs = new Map(store.tvs().map((t) => [t.id, { ...t, appsAt: 0, state: null, paused: false }]));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms * pace));
  const OFF = { on: false, volume: null, muted: false, app: null };
  let looked = false, shown = "", pairing = null;
  const view = () => ({ looked, pairing, tvs: [...tvs.values()].map((t) => ({ id: t.id, name: t.name, model: t.model, connected: t.token !== null, apps: t.apps, tvApp: t.tvapp, ...(t.state ?? OFF) })) });
  function tell() { const v = JSON.stringify(view()); if (v !== shown) { shown = v; changed(); } }

  async function appsOf(t) {
    const listed = t.token !== null ? await tv.installed(t.address, t.token).catch((e) => { log.warn(`${t.name} did not list its apps: ${e.message}`); return null; }) : null;
    t.apps = (listed ?? (await Promise.all(APPS.map((id) => tv.app(t.address, id)))).filter(Boolean).map(({ id, name }) => ({ id, name }))).sort((a, b) => a.name.localeCompare(b.name));
    t.appsAt = now();
    store.keep(t);
  }
  // The app it showed last is asked first: mostly it still does.
  async function shownOn(t) {
    const was = t.apps.find((x) => x.name === t.state?.app);
    if (was && (await tv.app(t.address, was.id))?.visible) return was.name;
    return (await Promise.all(t.apps.map((x) => tv.app(t.address, x.id)))).find((x) => x?.visible)?.name ?? null;
  }
  // What it does now, asked at its address. One that does not answer is off: off, it leaves the network after a while.
  async function read(t) {
    let a;
    try { a = await tv.about(t.address); } catch (e) { if (!e.silent) throw e; t.state = OFF; return false; }
    if (a.id !== t.id) { t.state = OFF; return false; } // another TV has its address now
    if (!a.on) { t.state = OFF; return true; }
    try {
      if (now() - t.appsAt > APPS_MS) await appsOf(t);
      const [volume, muted, app] = await Promise.all([tv.volume(t.address), tv.muted(t.address), shownOn(t)]);
      t.state = { on: true, volume, muted, app };
    } catch (e) { if (!e.silent) throw e; t.state = { ...OFF, on: true }; } // just switched on: the rest of it answers some seconds later
    return true;
  }
  async function search() {
    for (const address of await net.search()) {
      let a;
      try { a = await tv.about(address); } catch (e) { log.warn(`a TV at ${address} did not say what it is: ${e.message}`); continue; }
      let t = tvs.get(a.id);
      if (!t) { t = { id: a.id, name: a.name, token: null, apps: [], tvapp: null, appsAt: 0, state: null, paused: false }; tvs.set(a.id, t); log.info(`a new TV: ${a.model ?? a.name}`); }
      if (t.address !== address || t.mac !== a.mac || t.model !== a.model) { Object.assign(t, { address, mac: a.mac, model: a.model }); store.keep(t); }
    }
  }
  let looking = null;
  // again: looks for new ones too, not only for the known ones.
  function look(again = false) {
    return looking ??= (async () => {
      const there = await Promise.all([...tvs.values()].map(read));
      if (again || !tvs.size || there.includes(false)) {
        await search();
        await Promise.all([...tvs.values()].filter((t) => !t.state?.on).map(read));
      }
      looked = true;
      tell();
    })().finally(() => { looking = null; });
  }

  // The TV meant by a name; without one, the only one.
  function find(name) {
    const all = [...tvs.values()];
    if (!all.length) throw new Error("no Samsung TV was found in the home network: it has to be on once, in the same network as this computer");
    const hits = name ? all.filter((t) => plain(t.name) === plain(name)) : all, some = hits.length || !name ? hits : all.filter((t) => plain(t.name).includes(plain(name)));
    if (some.length === 1) return some[0];
    if (!some.length && all.length === 1) return all[0]; // "the living room's TV", where there is but one
    throw new Error(`which TV? There are: ${all.map((t) => t.name).join(", ")}`);
  }
  function one(id) { const t = tvs.get(id); if (!t) throw new Error("no such TV"); return t; }

  async function press(t, key) {
    if (t.token === null) throw new Error(CONNECT);
    try { await tv.press(t.address, t.token, key); } catch (e) {
      if (!e.refused) throw e;
      t.token = null; // taken back on the TV
      store.keep(t);
      throw new Error(CONNECT);
    }
  }
  const isOn = (t) => tv.about(t.address).then((a) => a.on, (e) => { if (e.silent) return null; throw e; }); // null: no answer
  // The same, asked twice a moment apart: one answer may get lost, and a TV that is on must not count as off.
  const isOnNow = async (t) => { const again = wait(300).then(() => isOn(t)); again.catch(() => {}); return (await Promise.race([isOn(t), again])) ?? again; };
  // ready: more is wanted of it than to be on, so what takes that has to answer, too.
  // quit(): no longer wanted. One that is waking already comes on all the same: waited for a while, to be put out again.
  // → whether it was on before.
  async function switchOn(t, ready, quit = () => false) {
    let on = await isOnNow(t), pressed = false, woken = 0;
    if (on) return true;
    if (!t.mac && on === null) throw new Error("it does not answer, and did not tell its network address: it cannot be woken from here");
    for (let i = 0; i < 40; i++) {
      if (quit() && now() - woken > 15_000 * pace) return false;
      if (t.mac && !quit()) { await net.wake(t.mac); woken = now(); }
      await wait(1000);
      on = await isOn(t);
      if (on) {
        for (let k = 0; ready && k < 20; k++) { try { await tv.volume(t.address); break; } catch (e) { if (!e.silent) throw e; await wait(1000); } }
        await wait(1500);
        return false;
      }
      // Awake in the network with a dark screen: the key switches it on. Once only, a second one would switch it off.
      if (on === false && i >= 3 && !pressed && !quit() && t.token !== null) { pressed = true; woken = now(); try { await press(t, "KEY_POWER"); } catch (e) { if (!e.silent) throw e; pressed = false; } }
    }
    throw new Error("it did not come on. On the TV, Settings > General > Network > Expert Settings > Power On with Mobile has to be allowed");
  }
  // No answer is not off: a busy TV owes one now and then, and still takes the key; one that is really off takes none, either.
  // after: a key for the moment in which its picture is out already and it is still awake.
  async function switchOff(t, after = null) {
    const on = await isOnNow(t);
    if (on === false || (on === null && t.token === null)) return;
    for (let again = 0; again < 2; again++) { // the key once more only when it says that it is on, long after the first
      try { await press(t, "KEY_POWER"); } catch (e) { if (on === null && e.silent) return; throw e; }
      if (after) { await wait(400); await press(t, after).catch((e) => { if (!e.silent) throw e; }); }
      tv.close();
      for (let i = 0, none = 0; i < 18; i++) {
        await wait(500);
        const now = await isOn(t);
        if (now === false || (now === null && ++none === 2)) return;
      }
    }
    throw new Error("it is still on");
  }
  function appCalled(t, name) {
    if (PROGRAMME.has(plain(name))) { if (!t.tvapp) throw new Error("which app shows their TV channels? Ask them, and keep it with tvApp"); name = t.tvapp; }
    const want = plain(name), by = (test) => t.apps.filter((a) => test(plain(a.name))).sort((a, b) => a.name.length - b.name.length)[0];
    const a = by((n) => n === want) ?? by((n) => n.startsWith(want)) ?? by((n) => n.includes(want)) ?? by((n) => want.startsWith(n));
    if (!a) throw new Error(`there is no app "${name}" on it that can be started from here; there are: ${t.apps.map((x) => x.name).join(", ")}`);
    return a;
  }
  async function startApp(t, name) {
    if (!t.apps.length) await appsOf(t);
    const a = appCalled(t, name);
    // A TV that has just come on may lose the first start.
    for (let k = 0; k < 4; k++) {
      await tv.start(t.address, a.id);
      for (let i = 0; i < 12; i++) { await wait(500); if ((await tv.app(t.address, a.id))?.visible) return; }
    }
    throw new Error(`${a.name} did not open`);
  }

  // Fresh: an app that is still closing swallows its next start.
  async function restart(t, a, dial) {
    if (await tv.running(t.address, a.id)) await tv.stop(t.address, a.id);
    for (let i = 0; i < 20 && (await tv.running(t.address, a.id)); i++) await wait(250);
    await wait(2500);
    await tv.start(t.address, a.id);
    for (let i = 0; i < 40; i++) { await wait(300); if ((await tv.up(t.address, dial)) && (await tv.app(t.address, a.id))?.visible) return; }
    throw new Error(`${a.name} did not open`);
  }
  // A film or series by its title, in an app whose search is known (lib/title.js). play: starts it, too.
  function titleWay(t, { app, title, play }) {
    if (t.token === null) throw new Error(CONNECT);
    const a = appCalled(t, app), way = wayFor(a.name);
    if (!way) throw new Error(`a title cannot be opened in ${a.name} from here, only the app itself`);
    if (!typed(title)) throw new Error(`"${title}" cannot be typed with the TV's letters`);
    if (play && !way.playable) throw new Error(`in ${a.name} only its page can be opened: "play" would rent a title that costs extra. Leave play out, they start it themselves`);
    return { a, way };
  }
  async function openTitle(t, want) {
    taken(t);
    const { a, way } = titleWay(t, want);
    try {
      await switchOn(t, true);
      await restart(t, a, way.dial);
      t.paused = false;
      for (const k of [...way.keys(want.title), ...(want.play ? [4000, "ok"] : [])]) {
        if (typeof k === "number") { await wait(k); continue; }
        await press(t, KEYS[k]);
        await wait(k === "ok" ? 300 : 220);
      }
    } finally { await read(t); tell(); }
  }

  // want: { on, app, channel, press: [names of KEYS], volume, change: "louder" | "quieter", mute }; one after the other.
  async function act(t, want) {
    if (want.on === false || want.app || want.channel || want.press?.some((k) => LEAVES.has(k))) taken(t);
    try {
      if (want.on === false) { await switchOff(t); return; }
      if (want.on || want.app) await switchOn(t, Object.keys(want).some((k) => k !== "on"));
      else if (!(await isOn(t))) throw new Error("it is off");
      if (want.app) await startApp(t, want.app);
      const keys = [...(want.channel ? [...String(want.channel)].map((d) => `KEY_${d}`).concat("KEY_ENTER") : []), ...(want.press ?? []).map((k) => KEYS[k])];
      if (keys.includes(undefined)) throw new Error("no such key");
      if (want.app || want.channel || want.press?.includes("play")) t.paused = false;
      if (want.press?.some((k) => k === "pause" || k === "stop")) t.paused = true;
      for (const [i, k] of keys.entries()) { if (i) await wait(350); await press(t, k); }
      if (want.volume !== undefined || want.change) {
        const v = Math.min(100, Math.max(0, Math.round(want.volume ?? (await tv.volume(t.address)) + (want.change === "louder" ? STEP : -STEP))));
        await tv.setVolume(t.address, v);
        if (want.mute === undefined && v > 0 && (await tv.muted(t.address))) await tv.setMuted(t.address, false);
      }
      if (want.mute !== undefined) await tv.setMuted(t.address, want.mute);
    } finally { await read(t); tell(); }
  }
  // ── a page of Kepler's own on the whole screen (Kepler One, ctx.screens) ──
  // run: { url(own address), opened(), pressed(), over(), gone() }. Its browser fills the screen only after OK was pressed on the page, and an OK or
  // the start itself may get lost: each again until the page says it has it.
  const LEAVES = new Set(["home", "exit", "source", "guide", "menu", "next channel", "previous channel"]); // keys that put something else on it
  const pages = new Map(); // TV → { was: whether it was on, run }
  async function showPage(t, run) {
    if (t.token === null) throw new Error(CONNECT);
    const mine = { was: false, run };
    pages.set(t.id, mine);
    mine.was = await switchOn(t, false, run.over);
    if (run.over()) return;
    const url = run.url(net.ownAddressFor(t.address));
    let tries = 0;
    for (; !run.opened() && !run.over(); tries++) {
      if (tries === 5) throw new Error(`${t.name}'s browser did not open Kepler One's page: it has to reach this computer in the home network`);
      await tv.browse(t.address, t.token, url).catch((e) => { if (!e.silent) throw e; });
      for (let i = 0; i < 45 && !run.opened() && !run.over(); i++) await wait(200); // just woken it takes its time: too soon again is a second tab
    }
    for (let i = 0; i < 25 && run.opened() < tries && !run.over(); i++) await wait(200); // the start that was only late lies in front soon
    for (let i = 0; i < 25 && !run.pressed() && !run.over(); i++) { await press(t, "KEY_ENTER"); await wait(400); }
  }
  // Something else was put on it from here: Kepler One is over, and the TV stays as it is wanted now.
  function taken(t) { const p = pages.get(t.id); if (pages.delete(t.id)) p.run.gone(); }
  async function hidePage(t, { taken: other = false } = {}) {
    const p = pages.get(t.id);
    pages.delete(t.id);
    if (!p || other) return;
    if (p.was && !p.run.opened()) return; // it never got there: what the TV shows is not Kepler One's
    // Its browser opens a new tab at every start and lets go of them only by the exit key, with the browser in front. Before
    // it goes off, the programme would be seen for a moment: so right after.
    try { if (p.was) await press(t, "KEY_EXIT"); else await switchOff(t, "KEY_EXIT"); } catch (e) { if (!e.silent) throw e; }
  }
  const screens = {
    key: "samsung-tv",
    list: async () => [...tvs.values()].map((t) => ({ id: t.id, name: t.name, weak: true, press: true, note: t.token === null ? "Connect it first: the TV widget, Connect, then Allow on the TV" : "Television" })),
    open: (id, run) => inTurn(() => showPage(one(id), run)),
    close: (id, how) => inTurn(() => hidePage(one(id), how)),
  };

  // One at a time: keys of two wishes would mix.
  let last = Promise.resolve();
  const inTurn = (run) => { const r = last.then(run); last = r.catch(() => {}); return r; };
  const set = (t, want) => inTurn(() => act(t, want));
  // Throws at once what cannot work; the opening itself takes most of a minute → its promise.
  function title(t, want) { titleWay(t, want); return { done: inTurn(() => openTitle(t, want)) }; }

  async function connect(t) {
    if (pairing) throw new Error("the TV is already asking");
    if (!(await isOn(t))) throw new Error("it is off: switch it on with its remote first");
    pairing = t.id;
    tell();
    try {
      t.token = await tv.pair(t.address);
      store.keep(t);
      await appsOf(t);
    } finally { pairing = null; tell(); }
  }
  // For a bare "pause" (assistant/playing.js): one that is on shows something. Paused from here, it may go on by the remote
  // since: then it cannot tell.
  const lit = () => [...tvs.values()].filter((t) => t.state?.on);
  async function playing() { await Promise.all([...tvs.values()].map(read)); tell(); const on = lit(); return on.length ? (on.every((t) => t.paused) ? null : true) : false; }
  const pressAll = (key) => async () => { for (const t of lit()) await set(t, { press: [key] }); };

  const inWords = (t) => { const s = t.state ?? OFF; return `${t.name}: ${s.on ? ["on", s.app ? `showing ${s.app}` : s.volume !== null && "showing no known app (TV programme, an input or the menu)", s.volume !== null && `volume ${s.volume}${s.muted ? ", muted" : ""}`].filter(Boolean).join(", ") : "off"}`; };

  return {
    screens, look, view, find, one, set, title, connect, inWords, playing, pause: pressAll("pause"), resume: pressAll("play"),
    label: () => (lit().length === 1 ? lit()[0].name : "TV"),
    setTvApp(t, name) { t.tvapp = appCalled(t, name).name; store.keep(t); tell(); },
    looked: () => looked,
    hasTvApp: () => [...tvs.values()].some((t) => t.tvapp),
    names: () => [...tvs.values()].map((t) => t.name),
    read: async (t) => { await read(t); tell(); },
    rename(id, name) { const t = one(id); t.name = name; store.keep(t); tell(); },
    forget(id) { one(id); tvs.delete(id); store.forget(id); tell(); },
  };
}
