// Meeting notes: a meeting's sound — the owner's microphone and the call's playback, two tracks — recorded on the
// owner's word, transcribed on this PC (whisper.cpp, lib/whisper.js) once it ends, and written up by the model the owner
// picks: summary, decisions, action items, open questions, and the lasting facts into the knowledge net. Nothing is
// recorded without a click: while a watched app (Teams) holds the microphone the orbit offers it; a button starts and
// stops it any time. The audio is deleted once transcribed, the transcript after its days, the notes stay.
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { SCHEMA, createStore } from "./lib/store.js";
import { startRecorder, sealWav } from "./lib/recorder.js";
import { readMicUse, holderOf } from "./lib/micWatch.js";
import { installState, setup, transcribe, MODELS } from "./lib/whisper.js";
import { timeline, transcriptText, glossary, systemPrompt, question, parseNotes, notesMarkdown } from "./lib/notes.js";

const DAY_MS = 86_400_000;
const FREE_GRACE_MS = 60_000;      // the app has let go of the microphone this long: its meeting is over
const AUDIO_KEEP_MS = 2 * DAY_MS;  // a recording whose transcription failed is kept this long for a retry
const OTHERS = "Others";

export default async function activate(ctx) {
  const { DATA_DIR } = await ctx.import("core/firstRun.js");
  const root = path.join(DATA_DIR, "meeting-notes");
  await ctx.migrate(1, SCHEMA);
  const db = await ctx.db();
  const store = createStore(db);
  const settings = () => ctx.settings();
  const speechModel = () => (MODELS[settings().speechModel] ? settings().speechModel : "small");
  const { ownerFirstName, assistantName, languageName } = ctx.identity;

  // The calendar event running now (the mail & calendar plugin's sync; empty without it): the title and who is invited.
  const eventNow = db.prepare(`SELECT id, subject, attendees FROM calendar_events WHERE isAllDay = 0 AND startAt <= ? AND endAt >= ?
    ORDER BY startAt DESC LIMIT 1`);
  function currentEvent(now = Date.now()) {
    const e = eventNow.get(new Date(now + 5 * 60_000).toISOString(), new Date(now).toISOString());
    if (!e) return null;
    let attendees = [];
    try { attendees = JSON.parse(e.attendees ?? "[]").filter((a) => typeof a === "string"); } catch { /* none kept */ }
    return { id: e.id, title: e.subject, attendees };
  }

  let rec = null;             // the recording under way: { id, title, trigger, startedAt, levels, devices, stop }
  let offer = null;           // a watched app holds the microphone: { app, key }
  const declined = new Set(); // the microphone sessions the owner said no to
  let freeSince = null;       // since when the app of a recording it offered has let go of the microphone
  let setupRun = null;        // { done, total, error } while (or after) the download runs

  const brief = (m) => ({ id: m.id, title: m.title, startedAt: m.startedAt, endedAt: m.endedAt, state: m.state, error: m.error, trigger: m.trigger,
    decisions: m.notes?.decisions.length ?? 0, actions: m.notes?.actions.length ?? 0, facts: m.facts });
  function stateView() {
    const install = installState(root, speechModel());
    return {
      setup: { ...install, model: speechModel(), running: setupRun && !setupRun.finished ? setupRun : null, error: setupRun?.error ?? null },
      recording: rec && { id: rec.id, title: rec.title, trigger: rec.trigger, startedAt: rec.startedAt, levels: rec.levels, devices: rec.devices },
      offer: !rec && offer ? { app: offer.app } : null,
      recent: store.list(6).map(brief),
    };
  }
  const changed = () => ctx.orbit.broadcast("state", stateView()).catch((e) => ctx.log.warn(`[meeting-notes] broadcast: ${e.message}`));

  // ── recording ──
  async function start(trigger) {
    if (rec) throw new Error("a meeting is already being recorded");
    if (!installState(root, speechModel()).ready) throw new Error("set up the transcription first (the station's Set up)");
    const ev = currentEvent();
    const startedAt = new Date().toISOString();
    const title = ev?.title?.trim() || `Meeting ${new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: ctx.identity.timezone() })}`;
    const id = store.create({ title, eventId: ev?.id, attendees: ev?.attendees ?? [], trigger, startedAt, audioDir: null });
    const dir = path.join(root, "audio", String(id));
    store.update(id, { audioDir: dir });
    rec = { id, title, trigger, startedAt, levels: null, devices: null, stop: null };
    offer = null;
    freeSince = null;
    changed();
    try {
      const r = await startRecorder({
        dir, role: settings().device === "default" ? 0 : 2, cache: path.join(root, "recorder"),
        onLevel: (l) => { if (rec?.id === id) { rec.levels = l; ctx.orbit.broadcast("level", { id, ...l }).catch(() => {}); } },
        onExit: (done) => finished(id, done),
      });
      if (rec?.id === id) { rec.stop = r.stop; rec.devices = r.started; }
      if (r.started.system?.error && r.started.mic?.error) { await r.stop(); throw new Error(`no device could be opened: ${r.started.mic.error}`); }
      ctx.log.info(`[meeting-notes] recording "${title}" (${trigger}): mic ${r.started.mic?.device ?? r.started.mic?.error}, sound ${r.started.system?.device ?? r.started.system?.error}, ready in ${(r.readyMs / 1000).toFixed(1)} s`);
      changed();
      return { id };
    } catch (e) {
      if (rec?.id === id) rec = null;
      store.update(id, { state: "failed", error: e.message, endedAt: new Date().toISOString() });
      changed();
      throw e;
    }
  }

  async function stop(why) {
    if (!rec?.stop) throw new Error(rec ? "the recording is still starting" : "nothing is being recorded");
    ctx.log.info(`[meeting-notes] stopping "${rec.title}": ${why}`);
    await rec.stop();
  }

  // The recorder ended — stopped, or on its own: the meeting goes to its transcription.
  function finished(id, done) {
    if (rec?.id === id) rec = null;
    const m = store.get(id);
    if (!m || m.state !== "recording") return;
    const heard = ["mic", "system"].some((t) => (done?.[t]?.seconds ?? 0) > 0);
    store.update(id, { endedAt: new Date().toISOString(), audio: done, ...(heard ? { state: "transcribing" } : { state: "failed", error: done?.error ?? done?.mic?.error ?? "nothing was recorded" }) });
    if (heard) enqueue(id);
    changed();
  }

  // ── transcription and notes, one meeting at a time ──
  let chain = Promise.resolve();
  const queued = new Set();
  function enqueue(id) {
    if (queued.has(id)) return;
    queued.add(id);
    chain = chain.then(() => processMeeting(id)).catch((e) => {
      ctx.log.warn(`[meeting-notes] meeting ${id}: ${e.message}`);
      store.update(id, { state: "failed", error: e.message });
    }).finally(() => { queued.delete(id); changed(); });
  }

  async function processMeeting(id) {
    let m = store.get(id);
    if (!m || m.state === "done") return;
    const timings = { ...(m.timings ?? {}) };
    if (!m.transcript) {
      const files = ["mic", "system"].map((t) => path.join(m.audioDir ?? "", `${t}.wav`)).filter((f) => m.audioDir && fs.existsSync(f) && fs.statSync(f).size > 44);
      if (!files.length) throw new Error("its audio is gone");
      for (const f of files) if (sealWav(f)) ctx.log.warn(`[meeting-notes] meeting ${id}: ${path.basename(f)} was not finished by its recorder, sealed`);
      store.update(id, { state: "transcribing", error: null });
      changed();
      const seconds = Math.max(...files.map((f) => (fs.statSync(f).size - 44) / 32_000));
      const t0 = Date.now();
      const out = await transcribe({
        root, model: speechModel(), files, language: settings().language || "auto",
        prompt: glossary({ title: m.title, attendees: m.attendees, owner: ctx.identity.ownerName(), words: settings().words ?? [] }),
        timeoutMs: Math.max(10 * 60_000, seconds * 3000),
      });
      const of = (t) => out[path.join(m.audioDir, `${t}.wav`)];
      const lines = timeline({ mic: of("mic")?.segments, system: of("system")?.segments }, { me: ownerFirstName(), others: OTHERS });
      timings.transcribeMs = Date.now() - t0;
      timings.audioSeconds = Math.round(seconds);
      store.update(id, { transcript: lines, language: of("mic")?.language ?? of("system")?.language ?? null, timings });
      fs.rmSync(m.audioDir, { recursive: true, force: true });
      store.update(id, { audioDir: null });
      ctx.log.info(`[meeting-notes] "${m.title}": ${Math.round(seconds / 60)} min transcribed in ${Math.round(timings.transcribeMs / 1000)} s, ${lines.length} lines`);
      m = store.get(id);
    }
    if (!m.transcript.length) {
      store.update(id, { notes: { summary: "Nothing was said that the recognizer caught.", decisions: [], actions: [], questions: [] }, state: "done", doneAt: new Date().toISOString(), error: null });
      return;
    }
    store.update(id, { state: "writing", error: null });
    changed();
    const [{ callBrainLlm }, { chatModel }, { isReserved }] = await Promise.all([ctx.import("brain/llm.js"), ctx.import("core/llm.js"), ctx.import("assistant/claudeReserve.js")]);
    const t1 = Date.now();
    let r;
    try {
      r = await callBrainLlm({
        caller: "plugin:meeting-notes", model: settings().model || chatModel(), maxTurns: 1, disableThinking: true,
        systemInstruction: systemPrompt({ owner: ownerFirstName(), assistant: assistantName(), language: languageName() }),
        question: question({ title: m.title, date: m.startedAt.slice(0, 10), attendees: m.attendees, transcript: transcriptText(m.transcript) }),
      });
    } catch (e) {
      if (!isReserved(e)) throw e;
      store.update(id, { state: "waiting", error: e.message }); // the model's budget: tried again by the process task
      return;
    }
    const notes = parseNotes(r.text);
    timings.writeMs = Date.now() - t1;
    const title = !m.eventId && notes.title ? notes.title : m.title;
    let facts = 0;
    for (const f of notes.facts) {
      try { await ctx.memory.add(f); facts++; } catch (e) { ctx.log.warn(`[meeting-notes] a fact of "${title}" was not kept: ${e.message}`); }
    }
    const { facts: _f, title: _t, ...kept } = notes;
    store.update(id, { title, notes: kept, facts, timings, state: "done", doneAt: new Date().toISOString(), error: null });
    ctx.log.info(`[meeting-notes] "${title}": ${kept.decisions.length} decisions, ${kept.actions.length} action items, ${facts} facts`);
    ctx.orbit.broadcast("done", { id, title }).catch(() => {});
  }

  // ── the watch: a watched app's microphone, the longest a recording may run ──
  ctx.task({
    name: "watch",
    every: 10,
    delay: 20,
    run: async () => {
      const s = settings();
      if (rec && Date.now() - Date.parse(rec.startedAt) > Math.max(0.5, s.maxHours ?? 4) * 3_600_000) { await stop(`it ran ${s.maxHours ?? 4} h`); return; }
      if (!(s.watchApps ?? []).length) { if (offer) { offer = null; changed(); } return; }
      const holder = holderOf(await readMicUse(), s.watchApps);
      if (holder) {
        freeSince = null;
        const key = `${holder.key}|${holder.startedAt}`;
        if (!rec && !declined.has(key) && offer?.key !== key) { offer = { app: holder.app, key }; changed(); }
        return;
      }
      if (offer) { offer = null; changed(); }
      if (rec?.stop && rec.trigger !== "manual") {
        freeSince ??= Date.now();
        if (Date.now() - freeSince >= FREE_GRACE_MS) { freeSince = null; await stop(`${rec.trigger} let go of the microphone`); }
      }
    },
  });

  // Notes held for the model's budget; transcripts past their days; audio a failed run left behind.
  ctx.task({
    name: "tidy",
    every: 5 * 60,
    delay: 90,
    run: async () => {
      for (const m of store.inStates(["waiting"])) enqueue(m.id);
      const pruned = store.pruneTranscripts(new Date(Date.now() - Math.max(1, settings().keepTranscriptDays ?? 30) * DAY_MS).toISOString());
      for (const m of store.inStates(["failed"])) {
        if (m.audioDir && Date.now() - Date.parse(m.endedAt ?? m.startedAt) > AUDIO_KEEP_MS) { fs.rmSync(m.audioDir, { recursive: true, force: true }); store.update(m.id, { audioDir: null }); }
      }
      return { pruned };
    },
  });

  // A recording Kepler's last run left: its recorder died with Kepler, its files unfinished — processMeeting seals them.
  ctx.onStart(() => {
    for (const m of store.inStates(["recording"])) {
      const files = ["mic", "system"].map((t) => path.join(m.audioDir ?? "", `${t}.wav`)).filter((f) => m.audioDir && fs.existsSync(f));
      const end = files.length ? new Date(Math.max(...files.map((f) => fs.statSync(f).mtimeMs))).toISOString() : m.startedAt;
      store.update(m.id, { endedAt: end, ...(files.length ? { state: "transcribing" } : { state: "failed", error: "Kepler stopped before anything was recorded" }) });
    }
    for (const m of store.inStates(["transcribing", "writing"])) enqueue(m.id);
  });
  ctx.onStop(() => { rec?.stop?.(); });

  // ── the orbit ──
  ctx.orbit.on("state", () => stateView());
  ctx.orbit.on("start", async (d) => start(d?.offered && offer ? offer.app : "manual"));
  ctx.orbit.on("stop", async () => { await stop("the owner's click"); return stateView(); });
  ctx.orbit.on("decline", () => { if (offer) declined.add(offer.key); offer = null; changed(); return stateView(); });
  ctx.orbit.on("setup", () => {
    if (setupRun && !setupRun.finished) return stateView();
    setupRun = { done: 0, total: installState(root, speechModel()).bytes, error: null, finished: false };
    let last = 0;
    setup(root, speechModel(), {
      onProgress: (p) => { Object.assign(setupRun, p); if (Date.now() - last > 1000) { last = Date.now(); changed(); } },
    }).then(() => { ctx.log.info(`[meeting-notes] whisper.cpp and the ${speechModel()} model are set up`); },
      (e) => { setupRun.error = e.message; ctx.log.warn(`[meeting-notes] setup: ${e.message}`); })
      .finally(() => { setupRun.finished = true; changed(); });
    return stateView();
  });
  ctx.orbit.on("list", () => ({ meetings: store.list(100).map((m) => ({ ...brief(m), hasTranscript: m.hasTranscript, summary: m.notes?.summary ?? null })) }));
  ctx.orbit.on("meeting", (d) => {
    const m = store.get(Number(d?.id));
    if (!m) throw new Error("that meeting is gone");
    return { ...m, audioDir: undefined, markdown: notesMarkdown(m) };
  });
  ctx.orbit.on("retry", (d) => {
    const m = store.get(Number(d?.id));
    if (!m || !["failed", "waiting"].includes(m.state)) throw new Error("only a failed meeting can be tried again");
    enqueue(m.id);
    return { queued: m.id };
  });
  ctx.orbit.on("delete", (d) => {
    const m = store.get(Number(d?.id));
    if (!m) return { deleted: 0 };
    if (rec?.id === m.id || queued.has(m.id)) throw new Error("it is still being recorded or transcribed");
    if (m.audioDir) fs.rmSync(m.audioDir, { recursive: true, force: true });
    const n = store.remove(m.id);
    changed();
    return { deleted: n };
  });
  ctx.orbit.on("ask", (d) => {
    const m = store.get(Number(d?.id));
    if (!m?.notes) throw new Error("that meeting has no notes yet");
    const q = String(d?.question ?? "").trim();
    return { text: `${q || "What does this meeting mean for me, and what do I need to do?"}\n\nMy notes of the meeting:\n${notesMarkdown(m)}` };
  });

  // ── what the rest of Kepler reads ──
  const ownerAction = (m) => (m.notes?.actions ?? []).some((a) => a.who && ctx.identity.isOwner(a.who));
  ctx.feed({
    key: "meetings", label: "Meeting notes", how: "its own notes · no request",
    read: async ({ since }) => store.doneSince(since ?? new Date(Date.now() - 6 * 3_600_000).toISOString()).map((m) => ({
      id: `mn:${m.id}`, at: m.doneAt, text: `Notes of ${m.title}: ${m.notes.decisions.length} decisions, ${m.notes.actions.length} action items`,
      place: "Meetings", group: `meeting:${m.id}`, mine: true, level: ownerAction(m) ? "high" : "normal",
    })),
  });
  ctx.briefingSource({
    key: "meeting-notes", title: "Meetings",
    read: async ({ sinceIso }) => {
      const ms = store.doneSince(sinceIso);
      return ms.length ? ms.map(notesMarkdown).join("\n\n") : null;
    },
  });
  ctx.tool({
    name: "meetingNotes",
    description: "The owner's notes of recorded meetings (summary, decisions, action items, open questions). Without id: the latest meetings, optionally filtered by words in their title or summary. With id: that meeting's notes, and its transcript while it is kept (transcript: true).",
    schema: { id: z.number().int().optional(), search: z.string().optional(), transcript: z.boolean().optional() },
    ownerOnly: true,
    handler: async ({ id, search, transcript }) => {
      if (id != null) {
        const m = store.get(id);
        if (!m) return `No meeting ${id}.`;
        const t = transcript && m.transcript ? `\n\n## Transcript\n${transcriptText(m.transcript).slice(0, 20_000)}` : transcript ? "\n\n(The transcript is no longer kept.)" : "";
        return notesMarkdown(m) + t;
      }
      const words = String(search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const ms = store.list(100).filter((m) => words.every((w) => `${m.title} ${m.notes?.summary ?? ""}`.toLowerCase().includes(w))).slice(0, 15);
      return ms.length ? ms.map((m) => `#${m.id} ${m.startedAt.slice(0, 16).replace("T", " ")} UTC · ${m.title} (${m.state})${m.notes ? ` — ${m.notes.summary}` : ""}`).join("\n") : "No meetings found.";
    },
  });
}
