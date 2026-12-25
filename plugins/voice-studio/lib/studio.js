// The voices being made: a project is one recording in a folder of its own — what was found in it, whom the owner picked,
// the versions spoken so far — and in the end a voice among Kepler's (data/voices/<name>-studio, a live voice like any
// other, assistant/ttsLocal.js). A project is kept for a few days, so a page loaded again goes on where it was, and so does
// what a restart cut off.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pcmFromWav, wavFromPcm } from "../../../assistant/sttLocal.js";
import { renameOver } from "../../../core/renameOver.js";
import { HIGH, concat, decode as decodeFile, peaks } from "./sound.js";

const KEEP_MS = 3 * 86_400_000;
const SAMPLE = {
  de: "Also, ich hab mir das mal angeschaut. Da fehlt nur eine Kleinigkeit, das ist gleich erledigt. Soll ich das eben machen?",
  en: "So, I had a look at it. There is only one small thing missing, that's quickly done. Shall I take care of it?",
};
const fail = (status, message) => Object.assign(new Error(message), { status });
const within = (v, low, high, or) => (Number.isFinite(v) ? Math.min(high, Math.max(low, v)) : or);
const slugOf = (name) => name.toLowerCase().replaceAll("ä", "ae").replaceAll("ö", "oe").replaceAll("ü", "ue").replaceAll("ß", "ss").normalize("NFD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * dir: the projects; voices: Kepler's voices; ear: lib/listen.js createEar; engine(): the live voices' program
 * (assistant/voiceProgram.js); cleaner: assistant/voiceClean.js createVoiceCleaner; denoiser(): its model's file.
 * tell(shown, call): every step of a project; call: it is the owner's turn, and nobody looks at it.
 * looksMs: a page that shows a project asks for it about once a second; silent for so long, nobody looks.
 * decode, now, log: a test's own.
 */
export function createStudio({ dir, voices, ear, engine, cleaner, denoiser, tell = () => {}, looksMs = 5_000, decode = decodeFile, now = Date.now, log = console }) {
  const projects = new Map(); // id → { id, dir, shown: what the page gets, warming }
  const file = (p, name) => path.join(p.dir, name);
  const save = (p) => { if (projects.has(p.id)) fs.writeFileSync(file(p, "project.json"), JSON.stringify(p.shown)); };
  const write = (p, name, samples, rate = HIGH) => fs.promises.writeFile(file(p, name), wavFromPcm(samples, rate));
  const recording = async (p) => pcmFromWav(await fs.promises.readFile(file(p, "all.wav"))).samples;
  const get = (id) => { const p = projects.get(id); if (!p) throw fail(404, "This one is gone. Start again with a recording."); return p; };

  // The owner's turn: someone to pick, the first versions to hear, a recording nothing came of. shown.unseen: it came while
  // nobody looked, until someone does.
  const turnOf = (s) => ["who", "failed"].includes(s.step) || (s.step === "pick" && !s.takes.some((t) => !t.round && ["waiting", "speaking"].includes(t.state)));
  function moved(p) {
    if (!projects.has(p.id)) return;
    const s = p.shown, first = s.takes.filter((t) => !t.round);
    if (s.step === "pick" && first.length && first.every((t) => t.state === "failed")) Object.assign(s, { step: "failed", unspoken: true, note: "Your computer could not speak a single version. It may be short of memory: close something big there, then try again." });
    const turn = turnOf(s), came = turn && !p.turn;
    p.turn = turn;
    if (came) s.unseen = now() - (p.lookedAt ?? 0) > looksMs;
    save(p);
    tell(s, came && s.unseen);
    // Somebody looked a moment ago: whether they still do shows only now.
    if (came && !s.unseen) {
      const at = now();
      setTimeout(() => { if (projects.get(p.id) !== p || !p.turn || p.lookedAt >= at) return; s.unseen = true; save(p); tell(s, true); }, looksMs).unref();
    }
  }
  function look(id) {
    const p = get(id);
    p.lookedAt = now();
    if (p.shown.unseen) { p.shown.unseen = false; save(p); tell(p.shown, false); }
    return p.shown;
  }

  // What was there before: too old, or its recording never came whole, it goes; what was cut off goes on.
  function restore() {
    for (const id of fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^[0-9a-f]{16}$/.test(f)) : []) { // nothing that is no project of its own
      const p = { id, dir: path.join(dir, id) };
      try { p.shown = JSON.parse(fs.readFileSync(file(p, "project.json"), "utf8")); } catch { /* cut off while it was written */ }
      if (!p.shown || now() - Date.parse(p.shown.at) > KEEP_MS) { fs.rmSync(p.dir, { recursive: true, force: true }); continue; }
      projects.set(id, p);
      p.turn = turnOf(p.shown);
      if (p.shown.step === "listening") { if (fs.existsSync(file(p, "upload"))) listen(id); else choose(p, p.shown.who); }
      for (const t of p.shown.takes) if (t.state === "waiting" || t.state === "speaking") speak(p, t);
    }
  }

  // A new project: its folder, and where the recording goes before listen() is called. from: "phone", or null.
  function open({ name, consent, from = null }) {
    if (!consent) throw fail(400, "Please confirm that you may use this voice.");
    const id = crypto.randomBytes(8).toString("hex"), p = { id, dir: path.join(dir, id) }, at = new Date(now()).toISOString();
    fs.mkdirSync(p.dir, { recursive: true });
    p.shown = { id, at, from, name: String(name || "Recording").slice(0, 80), called: "", unseen: false, step: "listening", note: "Opening the recording", consent: { said: "This is my own voice, or the person said I may use it.", at }, people: [], clips: [], takes: [], notes: [], saved: null };
    projects.set(id, p);
    return { id, upload: file(p, "upload") };
  }

  const failed = (p, step) => (e) => {
    if (!e.plain) log.error(`${p.shown.name}: ${e.stack ?? e.message}`);
    Object.assign(p.shown, { step, note: e.plain ? e.message : "Something went wrong here. Try another recording." });
  };

  async function listen(id) {
    const p = get(id), s = p.shown;
    moved(p);
    try {
      await decode(file(p, "upload"), file(p, "all.wav"));
      const high = await recording(p);
      Object.assign(s, { seconds: Math.round(high.length / HIGH), peaks: peaks(high, 110) });
      const { said, stretches, people } = await ear.scan(high, (note) => { s.note = note; });
      s.said = said;
      p.scan = { stretches };
      fs.writeFileSync(file(p, "scan.json"), JSON.stringify(p.scan));
      s.people = await Promise.all(people.map(async ({ id: who, seconds, sound }) => { await write(p, `${who}.wav`, sound); return { id: who, seconds, peaks: peaks(sound, 64) }; }));
      if (people.length > 1) Object.assign(s, { step: "who", note: "" }); else await build(p, people[0].id, high);
    } catch (e) { failed(p, "failed")(e); }
    fs.rmSync(file(p, "upload"), { force: true });
    moved(p);
  }

  // The examples of the one picked, and each of them speaking.
  async function build(p, who, high) {
    const s = p.shown;
    Object.assign(s, { step: "listening", note: "Finding the best places", who, clips: [], takes: [], notes: [] });
    moved(p);
    p.scan ??= JSON.parse(fs.readFileSync(file(p, "scan.json"), "utf8"));
    const r = await ear.choose(high ?? await recording(p), p.scan, who, (note) => { s.note = note; });
    for (const { sound, ...clip } of r.clips) { await write(p, `${clip.id}.wav`, sound); s.clips.push(clip); }
    await write(p, "whose.wav", r.whose);
    Object.assign(s, { language: r.language, notes: r.notes, step: "pick", note: "" });
    for (const c of s.clips) take(p, { clip: c.id, round: 0 });
  }
  async function choose(p, who) {
    try { await build(p, who); } catch (e) { failed(p, "who")(e); }
    moved(p);
  }
  async function pick(id, who) {
    const p = get(id);
    if (p.shown.step === "listening" || !p.shown.people.some((q) => q.id === who)) throw fail(400, "Pick someone first.");
    await choose(p, who);
  }

  // One version of the voice. round: 0 the first ones, 1 made by the owner.
  let queue = Promise.resolve(), n = 0;
  function take(p, { clip, round, pace = 1, guide = 2, clean = true, text }) {
    const t = { id: `t${now().toString(36)}${++n}`, clip, round, pace, guide, clean, text: text?.trim() || SAMPLE[p.shown.language], state: "waiting" };
    p.shown.takes.push(t);
    speak(p, t);
    return t;
  }
  function speak(p, t) {
    const s = p.shown, here = () => projects.has(p.id) && s.takes.includes(t); // else it is gone, or someone else was picked
    t.state = "waiting";
    queue = queue.then(async () => {
      if (!here()) return;
      try {
        const program = engine();
        if (program.absent()) { s.warming = true; await program.warm(); }
        s.warming = false;
        t.state = "speaking";
        const voice = { sound: file(p, `${t.clip}.wav`), whose: file(p, "whose.wav"), words: s.clips.find((c) => c.id === t.clip).words, pace: t.pace, guide: t.guide, language: s.language }, pieces = [];
        let last, rate = HIGH;
        for await (const piece of program.parts(t.text, t.id, voice)) {
          const heard = pcmFromWav(t.clean ? await cleaner.clean(piece, denoiser(), last) : piece);
          last = piece;
          rate = heard.sampleRate;
          pieces.push(heard.samples);
        }
        const all = concat(pieces);
        if (!here()) return;
        await write(p, `${t.id}.wav`, all, rate);
        Object.assign(t, { state: "ready", seconds: +(all.length / rate).toFixed(1), peaks: peaks(all, 64) });
      } catch (e) {
        s.warming = false;
        log.error(`a version was not spoken: ${e.message}`);
        Object.assign(t, { state: "failed", error: "This one did not work out." });
      }
      moved(p);
    });
  }
  // Not one of the first versions was spoken: all of them once more, the recording is fine.
  function retry(id) {
    const p = get(id), s = p.shown;
    if (s.step !== "failed" || !s.unspoken) throw fail(400, "There is nothing to try again here.");
    Object.assign(s, { step: "pick", note: "", unspoken: false });
    for (const t of s.takes) speak(p, t);
    moved(p);
  }
  function again(id, { clip, pace, guide, clean, text }) {
    const p = get(id);
    if (!p.shown.clips.some((c) => c.id === clip)) throw fail(400, "Pick a voice first.");
    return take(p, { clip, round: 1, pace: within(pace, 0.8, 1.2, 1), guide: within(guide, 1.2, 3, 2), clean: clean !== false, text: String(text ?? "").slice(0, 300) });
  }

  // The voice into Kepler, whole or not at all.
  function keep(id, { take: which, name }) {
    const p = get(id), s = p.shown, t = s.takes.find((x) => x.id === which && x.state === "ready"), label = String(name ?? "").trim().slice(0, 30), slug = slugOf(label);
    if (!t) throw fail(400, "Pick a voice first.");
    if (!slug) throw fail(400, "Give your voice a name.");
    const at = `${slug}-studio`, to = path.join(voices, at), part = `${to}.part`;
    if (fs.existsSync(to)) throw fail(409, `There is a voice called ${label} already. Pick another name.`);
    fs.rmSync(part, { recursive: true, force: true });
    fs.mkdirSync(part, { recursive: true });
    fs.copyFileSync(file(p, `${t.clip}.wav`), path.join(part, "example.wav"));
    fs.copyFileSync(file(p, "whose.wav"), path.join(part, "whose.wav"));
    if (t.clean) fs.copyFileSync(denoiser(), path.join(part, "denoiser.onnx"));
    fs.writeFileSync(path.join(part, "live.json"), JSON.stringify({
      label, language: s.language, sound: "example.wav", whose: "whose.wav", words: s.clips.find((c) => c.id === t.clip).words, pace: t.pace, guide: t.guide,
      ...(t.clean && { clean: "denoiser.onnx" }), consent: s.consent,
    }, null, 1));
    renameOver(part, to);
    Object.assign(s, { step: "done", called: label, saved: { id: at, label, take: t.id } });
    moved(p);
    return s;
  }
  // Only a voice this project made is taken out again.
  function undo(id) {
    const p = get(id), { saved } = p.shown;
    if (saved) fs.rmSync(path.join(voices, path.basename(saved.id)), { recursive: true, force: true });
    Object.assign(p.shown, { saved: null, step: "pick" });
    p.turn = true; // the owner is at it
    moved(p);
    return p.shown;
  }
  function drop(id) {
    const p = get(id);
    projects.delete(id);
    fs.rmSync(p.dir, { recursive: true, force: true });
    tell(p.shown, false);
  }
  // Its name may come before the voice does.
  function call(id, name) {
    const p = get(id);
    p.shown.called = String(name ?? "").trim().slice(0, 30);
    save(p);
    tell(p.shown, false);
  }
  // The ones begun on the phone and not finished, the newest first: { id, called, step, ready, of, turn, unseen }.
  const making = () => [...projects.values()].map((p) => p.shown).filter((s) => s.from === "phone" && s.step !== "done").sort((a, b) => b.at.localeCompare(a.at)).map((s) => {
    const first = s.takes.filter((t) => !t.round);
    return { id: s.id, called: s.called, step: s.step, ready: first.filter((t) => t.state === "ready").length, of: first.length, turn: turnOf(s), unseen: s.unseen };
  });
  return { restore, open, listen, pick, again, retry, keep, undo, drop, call, look, making, shown: (id) => get(id).shown, folder: (id) => get(id).dir };
}
