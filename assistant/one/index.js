// Kepler One: one voice, one thing, one screen — a page of its own on a screen the owner picks, a television or a monitor,
// led by voice alone (assistant/one/pages.js serves it, media/one shows it). Here: which screens there are, opening it and
// closing it. A screen comes from a provider: this computer's monitors (monitors.js), or a plugin (ctx.screens).
//
// provider: { key, list() → [{ id, name, weak? }], open(id, run), close(id, { taken }) }. weak: too little graphics to draw the
// film, it gets the video. run: { url(address?) — the page's address, for a screen that is another device by the address it
// reaches this computer at —, opened(): how many pages came up (a start that is late is a second one), pressed(): the newest one
// had its key, over(): closed meanwhile, stop trying, gone(): the screen went away }. close() is asked only once open() is
// through; taken: the owner shows something else on the screen by now, which stays.
//
// Like the devices of a call, its microphone and its speaker are picked once and kept (one.mic, one.speaker). A microphone
// comes from a plugin (ctx.microphones): { key, list() → [{ id, name, place, ready }] }, place: what its talks carry
// (/api/voice/ask-stream), the best first. The speaker is the screen, or the device with the microphone.

import crypto from "node:crypto";
import os from "node:os";
import { getConfig, patchConfig } from "../../core/config.js";
import { assistantName, language } from "../../core/identity.js";
import { contributions } from "../../core/plugins.js";
import { isSecretSet } from "../../core/secrets.js";
import { borrowedLabel } from "../keplers/voice.js";
import { offlineStt } from "../sttLocal.js";
import { localTts } from "../ttsLocal.js";
import { monitors } from "./monitors.js";
import { PLACE as OPEN_PLACE, createEar } from "./ear.js";
import { helpHtml, helpLeft, helpWanted } from "./help.js";
import { menuHtml } from "./menu.js";
import { createSessionView } from "./session.js";
import { afterCall } from "./shown.js";
import { createShows } from "./shows.js";
import { createTalk } from "./talk.js";
import { createWaiting } from "./waiting.js";

const OPEN_MS = 75_000;  // a television that is off, its first browser start and all
const HOST = os.hostname(); // asked once: it takes Windows a while
const LEAVE_MS = 4500;   // the light goes out in two seconds; a page that does not say so lies behind something else
const SILENT_MS = 10_000; // a television's page says every few seconds that it is there; behind something else its browser stands still
const AWAY_MS = 12_000;  // a page that is not heard for so long is gone: the television was switched off

// What is missing to lead it by voice, or null.
export function voiceMissing(cfg = getConfig()) {
  const tts = cfg.voice?.tts?.provider ?? "openai", stt = cfg.voice?.stt?.provider ?? "openai";
  const speaks = (tts !== "none" && !!borrowedLabel()) || (tts === "local" ? !localTts().problem(cfg.voice?.tts?.localVoice ?? null) : tts === "openai" ? isSecretSet("OPENAI_API_KEY") : tts === "elevenlabs" && isSecretSet("ELEVENLABS_API_KEY"));
  const hears = stt === "local" ? !offlineStt().problem() : stt === "openai" && isSecretSet("OPENAI_API_KEY");
  return speaks && hears ? null : !speaks && !hears ? "both" : speaks ? "listening" : "speaking";
}
const WHY = {
  both: "Kepler One is led by voice alone: set up speaking and listening first, in Settings › Voice.",
  speaking: "Kepler One is led by voice alone: set up a voice first, in Settings › Voice › Speaking.",
  listening: "Kepler One is led by voice alone: set up listening first, in Settings › Voice › Listening.",
};
// Runs fn once nothing was heard for ms. Fired far too late, this computer has slept, and what it waits for is given the time again.
function quietFor(mine, name, ms, fn) {
  clearTimeout(mine[name]);
  const due = Date.now() + ms;
  mine[name] = setTimeout(() => (Date.now() > due + 5000 ? quietFor(mine, name, ms, fn) : fn()), ms);
}
const fail = (message, needs, status = 409) => Object.assign(new Error(message), { status, needs });

export const SPEAKERS = [{ value: "screen", label: "The screen it is on" }, { value: "mic", label: "The device with the microphone" }];

// What Kepler itself hears with, after the plugins' ears: they are made for a room.
const OWN_EARS = {
  key: "kepler",
  list: async () => [
    ...(process.env.KEPLER_LAN_TOKEN?.trim() ? [{ id: "phone", name: "The phone, with Kepler's app", place: "phone", chosenOnly: true }] : []),
    ...(offlineStt().problem() ? [] : [{ id: "open", name: "This computer's microphone, always open (Kepler One on its monitor; best with a headset)", place: OPEN_PLACE, own: true, chosenOnly: true, ready: (getConfig().one?.screen ?? "monitor:").startsWith("monitor:") }]),
    { id: "pc", name: "This computer's microphone, with F8", place: "pc", chosenOnly: true, fallback: true },
  ],
};

export function createOne({
  providers = () => [monitors(), ...contributions("screens")], chosen = () => getConfig().one?.screen ?? null, choose = (id) => patchConfig({ one: { screen: id } }),
  screenOff = async () => { (await import("../sessionTalk.js")).sessionTalk.screenOff(); }, me = () => getConfig().keplers?.name?.trim() || HOST, listAll = async () => (await import("../sessionTalk.js")).sessionTalk.overview(), openAt = async (place) => (await import("../sessionTalk.js")).sessionTalk.idAt(place), lookAt = async (place) => (await import("../sessionTalk.js")).sessionTalk.look(place), shownAt = async (place, id, still) => (await import("../sessionTalk.js")).sessionTalk.shown(place, id, still), chooseSound = (d) => patchConfig({ one: d }), ears = () => [...contributions("microphones"), OWN_EARS], chosenMic = () => getConfig().one?.mic ?? null, speaker = () => getConfig().one?.speaker ?? "screen",
  missing = voiceMissing, port = () => Number(process.env.PORT || 8081), openMs = OPEN_MS, leaveMs = LEAVE_MS, silentMs = SILENT_MS, awayMs = AWAY_MS, log = console,
} = {}) {
  let run = null;      // { key, screen, provider, state, coming, pages, page: the newest one's id, pressed, lines: Map(send → its page), again, timer, away, silent }
  let error = null, known = [], readAt = 0;
  const listeners = new Set();
  let asked = 0; // what was said to it and is still being answered
  const view = () => ({ state: run?.state ?? "off", screen: run?.screen.name ?? known.find((s) => s.id === chosen())?.name ?? null, chosen: chosen(), needs: missing() ? "voice" : chosen() ? null : "screen", why: missing() ? WHY[missing()] : null, error });
  const tell = () => { const v = view(); for (const fn of listeners) fn(v); };

  // ── microphone and speaker ──
  let mics = [], micsAt = 0;
  async function microphones() {
    micsAt = Date.now();
    const all = await Promise.all(ears().map((p) => Promise.resolve().then(() => p.list()).then((l) => l.map((m) => ({ ...m, id: `${p.key}:${m.id}` })), (e) => { log.warn(`[one] the microphones of ${p.key} were not read: ${e.message}`); return []; })));
    mics = all.flat();
    return mics;
  }
  // The one picked, else a plugin's: an ear in the room is there for that. Without one this computer's with F8, so it is never
  // deaf: the phone may be out with its owner, and an open microphone nobody chose would be a surprise.
  function mic() {
    if (Date.now() - micsAt > 5000) microphones(); // for the next word: one may have come or gone
    return (chosenMic() ? mics.find((m) => m.id === chosenMic()) : mics.find((m) => m.ready !== false && !m.chosenOnly) ?? mics.find((m) => m.fallback)) ?? null;
  }
  const micOptions = () => (!chosenMic() || mics.some((m) => m.id === chosenMic()) ? mics : [...mics, { id: chosenMic(), name: "The chosen microphone (not there right now)" }]);
  const toPage = (m) => { for (const [send, page] of run?.lines ?? []) if (page === run.page) send(m); };
  // On a monitor of this computer its page can listen itself.
  const listens = () => run?.provider?.key === "monitor" && mic()?.own === true;
  const talk = createTalk({ mic, speaker: () => (mic()?.own ? "screen" : speaker()), on: () => run?.state === "on", television: () => run?.screen.press === true, tell: (m) => toPage(m) });

  const ear = createEar({ talk, port, log });
  const shows = createShows({ tell: (m) => toPage(m), language, name: assistantName, asked: () => !!reads.session?.ask, log });
  // What stands there to be read on by a word: the open session's, else the overview.
  const reads = { session: null, home: false, help: false }, readable = () => talk.lies(reads.session ? !!(reads.session.ask || reads.session.html) : reads.home);
  const session = createSessionView({ look: lookAt, place: () => (run?.state === "on" ? mic()?.place : null), tell: (m) => { reads.session = m.session; if (m.session) reads.home = false; readable(); toPage(m); }, asks: (q) => talk.asks(q), log,
    shows(id, show) { if (id) shows.from(id, show, (still) => shownAt(mic()?.place ?? null, show.id, still)); else if (shows.of() !== "talk") shows.end(); } });
  const waiting = createWaiting({ list: listAll, current: () => openAt(mic()?.place ?? null), tell: (m) => { if (m.type !== "menu" || reads.home) toPage(m); }, menu: (all, done) => menuHtml(all, { done, me: me() }), log });

  // "Help", and "back" out of it: nothing else comes of it, and what stood there stands there again. → whether it was that.
  // fresh: said right after the assistant's name, which a room's microphone leaves out.
  function helpOrder(place, text, { fresh = false } = {}) {
    if (!talk.here(place)) return false;
    const o = { language: language(), name: assistantName() }, off = reads.help && helpLeft(text, o);
    if (!off && !helpWanted(text, { ...o, session: !!reads.session && !fresh })) return false;
    reads.help = !off;
    const s = reads.session, m = mic(), all = waiting.all().filter((x) => x.id !== s?.id);
    toPage({ type: "help", html: off ? null : helpHtml({ name: assistantName(), session: !!s, ask: s?.ask ? (s.ask.rights ? "rights" : "choice") : null, menu: !s && reads.home, text: talk.toRead(), show: shows.last(), sessions: all.map((x) => x.title), several: waiting.several(), cuts: !!m && !m.own && !m.chosenOnly }) });
    return true;
  }

  // Every screen there is now: { id: "<provider>:<its id>", name, weak }. A provider that fails leaves its own out.
  async function screens() {
    const all = await Promise.all(providers().map((p) => Promise.resolve().then(() => p.list()).then((l) => l.map((s) => ({ ...s, id: `${p.key}:${s.id}` })), (e) => { log.warn(`[one] the screens of ${p.key} were not read: ${e.message}`); return []; })));
    known = all.flat();
    readAt = Date.now();
    return known;
  }
  // For the settings' lists: read once, from then on as known while they are read anew. The settings do not wait long for them,
  // and not at all while there is no voice to lead it with.
  async function look({ ms = 1200 } = {}) {
    if (missing()) return;
    const read = [Date.now() - micsAt > 5000 && microphones(), Date.now() - readAt >= 30_000 && screens()].filter(Boolean);
    if (read.length && !(readAt && mics.length)) await Promise.race([Promise.all(read), new Promise((resolve) => setTimeout(resolve, ms).unref())]);
  }
  const options = () => (!chosen() || known.some((s) => s.id === chosen()) ? known : [...known, { id: chosen(), name: "The chosen screen (not there right now)", missing: true }]);
  async function pick(id) {
    if (!(await screens()).some((s) => s.id === id)) throw fail("That screen is not there right now.", "screen", 404);
    choose(id);
    error = null;
    tell();
    return view();
  }
  // All three, as the owner picks them on one card. picked: what holds now, the presets included.
  async function devices() {
    await Promise.all([screens(), microphones()]);
    return { screens: options(), mics: micOptions().map(({ id, name, ready }) => ({ id, name, ready })), speakers: SPEAKERS, picked: { screen: chosen(), mic: mic()?.id ?? chosenMic(), speaker: speaker() } };
  }
  async function pickDevices(d) {
    if (d.mic !== undefined && !(await microphones(), micOptions()).some((m) => m.id === d.mic)) throw fail("That microphone is not there right now.", null, 404);
    if (d.speaker !== undefined && !SPEAKERS.some((s) => s.value === d.speaker)) throw fail("No such speaker.", null, 400);
    if (d.screen !== undefined && d.screen !== chosen()) await pick(d.screen);
    const sound = Object.fromEntries(["mic", "speaker"].filter((k) => d[k] !== undefined).map((k) => [k, d[k]]));
    if (Object.keys(sound).length) chooseSound(sound);
    return view();
  }

  function over(mine, why = null) {
    if (run !== mine) return;
    for (const x of ["timer", "away", "silent"]) clearTimeout(mine[x]);
    run = null;
    talk.end();
    shows.end();
    ear.end();
    session.stop();
    waiting.stop();
    screenOff().catch((e) => log.warn(`[one] the session was not left: ${e.message}`));
    error = why;
    if (why) log.warn(`[one] ${why}`);
    for (const send of mine.lines.keys()) send({ type: "end" });
    tell();
    if (mine.again) open().catch((e) => log.warn(`[one] it was not opened again: ${e.message}`));
  }

  // Answers at once; the screen comes on meanwhile. Open already: as it is; on its way out: it comes back right after.
  async function open() {
    const lack = missing();
    if (lack) throw fail(WHY[lack], "voice");
    if (run) { run.again = run.state === "closing"; return view(); }
    if (!chosen()) throw fail("Pick the screen for Kepler One first.", "screen");
    const mine = run = { key: crypto.randomBytes(24).toString("base64url"), screen: { id: chosen(), name: known.find((s) => s.id === chosen())?.name ?? null }, provider: null, state: "opening", pages: 0, page: null, pressed: false, lines: new Map() };
    error = null;
    tell();
    microphones();
    const [name] = mine.screen.id.split(":", 1), id = mine.screen.id.slice(name.length + 1);
    (async () => {
      const provider = providers().find((p) => p.key === name), there = (await provider?.list())?.find((s) => s.id === id);
      if (run !== mine || mine.state === "closing") return;
      if (!there) throw new Error("the chosen screen is not there right now");
      const screen = { ...there, id: mine.screen.id };
      Object.assign(mine, { screen, provider, id });
      mine.timer = setTimeout(() => shut(mine, `${screen.name} did not show it in time`), openMs);
      const ended = () => run !== mine || mine.state === "closing";
      mine.coming = Promise.resolve(mine.provider.open(id, {
        url: (address = "127.0.0.1") => `http://${address}:${port()}/one/${mine.key}/`,
        opened: () => mine.pages, pressed: () => mine.pressed, over: ended, gone: () => over(mine),
      }));
      await mine.coming;
    })().catch((e) => shut(mine, e.message));
    return view();
  }

  // The provider's side taken down, whatever state it is in.
  async function shut(mine, why = null, taken = false) {
    if (run !== mine || mine.shut) return;
    mine.shut = true;
    mine.state = "closing";
    tell();
    await Promise.allSettled([mine.coming]); // a screen that still wakes can be put out only once it is on
    try { await mine.provider?.close(mine.id, { taken }); } catch (e) { log.warn(`[one] ${mine.screen.name} was not put back: ${e.message}`); }
    over(mine, why);
  }
  // The way back: the light goes out, then the screen is put back as it was.
  async function close() {
    const mine = run;
    if (mine) mine.again = false;
    if (!mine || mine.state === "closing") return view();
    const was = mine.state;
    let dark = false;
    mine.state = "closing";
    tell();
    if (mine.lines.size) {
      const left = new Promise((resolve) => { mine.left = () => resolve(true); });
      for (const send of mine.lines.keys()) send({ type: "close" });
      dark = await Promise.race([left, new Promise((resolve) => setTimeout(resolve, leaveMs, false))]);
    }
    await shut(mine, null, !dark && was === "on" && !!mine.screen.press);
    return view();
  }

  // ── the page's side (pages.js) ──
  function of(key) {
    const a = Buffer.from(String(key)), b = Buffer.from(run?.key ?? "");
    return run && a.length === b.length && crypto.timingSafeEqual(a, b) ? run : null;
  }
  // What the page says: open, pressed, shown, here (a television's, every few seconds), leave (Esc on a computer), left (its
  // light is out), or that something went wrong. Only the newest page counts: it lies in front.
  function said(key, m) {
    const mine = of(key);
    if (!mine) return false;
    if (m.what === "open") {
      Object.assign(mine, { pages: mine.pages + 1, page: m.page, pressed: false });
      reads.home = reads.help = false;
      for (const [send, page] of mine.lines) if (page !== m.page) send({ type: "end" });
    } else if (m.page !== mine.page) return true;
    else if (m.what === "pressed") mine.pressed = true;
    else if (m.what === "shown" && mine.state === "opening") { mine.state = "on"; clearTimeout(mine.timer); tell(); session.start(); waiting.start(); log.log(`[one] on ${mine.screen.name}`); }
    else if (m.what === "shown") { session.again(); waiting.again(); shows.again(); } // loaded anew: it knows nothing yet
    else if (m.what === "leave") close();
    else if (m.what === "left") mine.left?.();
    else if (m.what === "played") talk.played(m.turn);
    else if (m.what === "stands") talk.stands(typeof m.ask === "string" ? m.ask : null, m.whole === true);
    else if (m.what === "show") shows.is(m.key, m.state);
    else if (m.what === "help") reads.help = m.on === true; // gone by itself, or because the owner talked on
    else if (m.what === "home") { reads.home = m.on === true; readable(); } // whether the overview stands there
    else if (m.what === "error") log.warn(`[one] the page: ${String(m.message).slice(0, 300)}`);
    if (mine.state === "on" && mine.screen.press) quietFor(mine, "silent", silentMs, () => shut(mine, null, true));
    return true;
  }
  // The page's line: messages to it as they come. → leave().
  function join(key, send, page) {
    const mine = of(key);
    if (!mine) return null;
    mine.lines.set(send, page);
    clearTimeout(mine.away);
    return () => {
      mine.lines.delete(send);
      if (!mine.lines.size && run === mine && mine.state === "on") quietFor(mine, "away", awayMs, () => shut(mine, null, !!mine.screen.press)); // its browser was left
    };
  }
  return { view, screens, look, options,
    // A permission is given there, read and by the owner's own word, never through the assistant: while it is on, comes or goes, and
    // for whatever was said to it, also when that closes it ("close Kepler One and allow it"). asking(place) → what ends it.
    guards: () => asked > 0 || view().state !== "off",
    asking(place) { if (!talk.here(place) && place !== OPEN_PLACE) return () => {}; asked++; return () => { asked--; }; },
    keyed: () => mic()?.place === "pc", // talked to with F8
     named: () => waiting.names(), listed: () => (run?.state === "on" && reads.home ? waiting.all() : null), home: () => { reads.home = true; readable(); toPage({ type: "home", html: waiting.page() }); }, start: () => { reads.home = false; readable(); toPage({ type: "start" }); }, microphones, micOptions, devices, pickDevices, talk, ear,
    // A picture or film on it: the assistant's own ({ id, file, type }), what the owner says about it, "stop" said to all that sounds, and its file for the page.
    pictured(place, { id, file, type }) { if (talk.here(place)) shows.from("talk", { id, kind: "image", name: "", fresh: true }, async () => ({ file, type })); },
    helpOrder, showOrder: (place, text) => { const rest = afterCall(text); return talk.here(place) ? shows.order(text) ?? (rest && shows.order(rest)) : null; }, halt: () => shows.halt(), showFile: (key, id) => (of(key) ? shows.file(id) : null),
    seeSession: () => Promise.race([session.now(), new Promise((resolve) => { setTimeout(resolve, 1000); })]), listens: (key) => !!of(key) && listens(), pick, open, close, said, join, weak: (key) => of(key)?.screen.weak === true, knows: (key) => !!of(key), presses: (key) => of(key)?.screen.press === true, on: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } };
}

let one = null;
export const keplerOne = () => (one ??= createOne());
export const _useOneForTests = (o) => { one = o; };
