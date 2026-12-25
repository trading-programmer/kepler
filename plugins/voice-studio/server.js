// Voice studio: a recording becomes a voice Kepler speaks with. The station in the orbit (ui/studio.js), the same as a page
// of its own (the setup's voice step opens it), and what they ask of the server. Everything stays on this computer: the
// voice is spoken by the live voices' engine (assistant/liveVoice.js), the words are written down by the offline speech
// recognition, and what else it needs is fetched once, on the owner's click.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const UI = fileURLToPath(new URL("./ui/", import.meta.url));
const MOST_BYTES = 400e6;
const SHERPA = "https://github.com/k2-fsa/sherpa-onnx/releases/download";
export const TOOLS = {
  name: "The studio's tools", what: "voice studio's tools", tag: "voice-studio", from: "the Voice studio", folder: "voice-studio", revision: "1", base: SHERPA,
  files: {
    denoiser: { file: "dpdfnet8.onnx", url: `${SHERPA}/speech-enhancement-models/dpdfnet8.onnx`, size: 14_623_619, sha256: "2751c1f5a4e849d23a07c675b4c838158b249b42152f10cc318522dd339134f0" },
    apart: { file: "UVR-MDX-NET-Voc_FT.onnx", url: `${SHERPA}/source-separation-models/UVR-MDX-NET-Voc_FT.onnx`, size: 66_762_795, sha256: "e411182ce2c53541fefdcc99a8f46f2fe03978eb22038b9497c1d9d95a00fad4" },
  },
};
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const fail = (status, message) => Object.assign(new Error(message), { status });

export default async function activate(ctx) {
  const { DATA_DIR } = await ctx.import("core/firstRun.js");
  let made = null; // { studio, needs, fetchAll }: Kepler's voice modules are loaded with the first request
  const ready = () => (made ??= make());

  async function make() {
    const [{ createSttModel }, { offlineStt }, { SPEAKER_MODEL, createEmbedder }, { localTts }, { createVoiceCleaner }, { createEar }, { createApart }, { createStudio }] = await Promise.all([
      ctx.import("assistant/sttModel.js"), ctx.import("assistant/sttLocal.js"), ctx.import("assistant/ownerVoice.js"), ctx.import("assistant/ttsLocal.js"), ctx.import("assistant/voiceClean.js"),
      import("./lib/listen.js"), import("./lib/apart.js"), import("./lib/studio.js"),
    ]);
    const tools = createSttModel({ model: TOOLS }), speaker = createSttModel({ model: SPEAKER_MODEL }), stt = offlineStt().model;
    const embedder = createEmbedder(() => speaker.paths().model), apart = createApart({ model: () => tools.paths().apart });
    const live = () => localTts().live;

    // ffmpeg opens the recordings; one that is missing may have been installed meanwhile.
    let ffmpeg = null;
    const hasFfmpeg = async () => (ffmpeg ||= await new Promise((resolve) => { execFile("ffmpeg", ["-version"], { windowsHide: true, timeout: 10_000 }, (e) => resolve(!e)); }));
    let fetching = null, error = null;
    // What it needs and what of it is there: { support, ffmpeg, ready, fetching, error, parts: [{ label, ready, mb, done, note }] }.
    async function needs() {
      const engine = live().status(), part = (label, s) => ({ label, ready: s.state === "ready", mb: Math.round(s.total / 1e6), done: s.total ? s.done / s.total : 0, note: null });
      const parts = [part("Tools to clean up a recording", tools.status()), part("Telling voices apart", speaker.status()), part("Writing down the words", stt.status()),
        { label: "The voice engine", ready: engine.state === "ready", mb: 9000, done: engine.total ? engine.done / engine.total : 0, note: engine.note }];
      return { support: engine.support, ffmpeg: await hasFfmpeg(), ready: parts.every((p) => p.ready), fetching: !!fetching, error, parts };
    }
    // The small things first: what cannot be fetched is known at once.
    function fetchAll() {
      error = null;
      fetching ??= (async () => {
        for (const m of [tools, speaker, stt]) await m.download();
        await localTts().installLive(ctx.identity.language?.() ?? "en");
      })().catch((e) => { error = e.message; ctx.log.warn(`not everything was fetched: ${e.message}`); }).finally(() => { fetching = null; });
    }

    const studio = createStudio({
      dir: path.join(DATA_DIR, "voice-studio", "projects"), voices: path.join(DATA_DIR, "voices"), engine: () => live().engine(), cleaner: createVoiceCleaner(), denoiser: () => tools.paths().denoiser, log: ctx.log,
      ear: createEar({
        vad: () => offlineStt().vad(),
        // Without the owner's vocabulary: what is said, word for word, decides how the voice goes on.
        words: async (samples) => String(await offlineStt().transcribePcm({ samples, sampleRate: 16_000 }) ?? ""),
        embed: async (samples) => { const v = await embedder.embed(samples), n = Math.hypot(...v); return Array.from(v, (x) => x / n); },
        voiceOnly: apart.voiceOnly,
      }),
    });
    if ((await needs()).ready) studio.restore();
    return { studio, needs, fetchAll, warmEar: () => offlineStt().warm() };
  }

  ctx.router((r) => {
    const answer = (fn) => async (req, res) => {
      try { const out = await fn(await ready(), req, res); if (!res.headersSent) res.json(out ?? { ok: true }); } catch (e) {
        if (!e.status) ctx.log.error(`${req.method} ${req.path}: ${e.stack ?? e.message}`);
        if (!res.headersSent) res.status(e.status ?? 500).json({ error: e.status ? e.message : "Something went wrong here." });
      }
    };
    const page = (name, type) => (req, res) => res.set({ "Content-Security-Policy": CSP, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" }).type(type).sendFile(path.join(UI, name));
    r.get("/", page("page.html", "html"));
    r.get("/page.js", page("page.js", "js"));
    r.get("/studio.js", page("studio.js", "js"));
    r.get("/studio.css", page("studio.css", "css"));

    r.get("/needs", answer(({ needs }) => needs()));
    r.post("/needs", answer(async ({ needs, fetchAll }) => {
      const { support } = await needs();
      if (support.ok === false) throw fail(409, support.detail);
      fetchAll();
      return needs();
    }));
    r.post("/projects", answer(async ({ studio, needs, warmEar }, req) => {
      if (!(await needs()).ready) throw fail(409, "Something it needs is not there yet.");
      const tooLarge = fail(413, "That file is larger than 400 MB.");
      if (Number(req.headers["content-length"]) > MOST_BYTES) throw tooLarge;
      const { id, upload } = studio.open({ name: req.query.name, consent: req.query.consent === "1" });
      let got = 0;
      const counted = new Transform({ transform(chunk, _, next) { got += chunk.length; next(got > MOST_BYTES ? tooLarge : null, chunk); } });
      try {
        await pipeline(req, counted, fs.createWriteStream(upload));
        if (!got) throw fail(400, "That file is empty.");
        await warmEar();
      } catch (e) { studio.drop(id); throw e; }
      studio.listen(id);
      return { id };
    }));
    r.get("/projects/:id", answer(({ studio }, req) => studio.shown(req.params.id)));
    r.delete("/projects/:id", answer(({ studio }, req) => studio.drop(req.params.id)));
    r.post("/projects/:id/who", answer(({ studio }, req) => { studio.shown(req.params.id); studio.pick(req.params.id, req.body?.who).catch((e) => ctx.log.warn(e.message)); }));
    r.post("/projects/:id/takes", answer(({ studio }, req) => studio.again(req.params.id, req.body ?? {})));
    r.post("/projects/:id/voice", answer(({ studio }, req) => studio.keep(req.params.id, req.body ?? {})));
    r.delete("/projects/:id/voice", answer(({ studio }, req) => studio.undo(req.params.id)));
    r.get("/projects/:id/:name.wav", answer(({ studio }, req, res) => new Promise((resolve, reject) => {
      if (!/^[a-z0-9]+$/.test(req.params.name)) throw fail(404, "Not here.");
      res.sendFile(`${req.params.name}.wav`, { root: studio.folder(req.params.id), headers: { "Content-Type": "audio/wav", "Cache-Control": "no-cache" } }, (e) => (e && !res.headersSent ? reject(fail(404, "Not here.")) : resolve()));
    })));
  });
}
