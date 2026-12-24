// whisper.cpp's server for the live pieces: the model loaded once while live is on. whisper-cli read the 488 MB small
// model again for every piece — 7.6 s of a 9.7 s run; posted to the server, a piece takes 4 to 6 s (2026-12-17). It
// listens on 127.0.0.1 only, on a port free when it starts.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { serverPath, modelPath, vadPath, speechSegments, defaultThreads } from "./whisper.js";

const READY_TIMEOUT_MS = 90_000; // loading the model: seconds, more on a PC that pages

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once("error", reject);
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

// whisper-server's verbose_json → { language, segments } in milliseconds of the piece.
export function readServerReply(json) {
  const raw = (json.segments ?? []).map((s) => ({ from: Math.round((s.start ?? 0) * 1000), to: Math.round((s.end ?? 0) * 1000), text: s.text }));
  return { language: json.language ?? null, segments: speechSegments(raw) };
}

// language: "auto" or a code; prompt: names and words to spell right; onSpawn(pid): the server just started
// (core/fullSpeed.js). start() loads the model — again after close() or a crash; transcribe(files, { timeoutMs }) →
// { [file]: { language, segments } }, one file after the other, starting the server when it is not up.
export function createWhisperServer({ root, model, language = "auto", prompt = "", threads = defaultThreads(), onSpawn = () => {},
  readyTimeoutMs = READY_TIMEOUT_MS, spawnImpl = spawn, fetchImpl = fetch, port = null }) {
  let srv = null; // { child, url, log, exited, closed, ready }

  function launch() {
    const s = { child: null, url: null, log: "", exited: null, closed: false };
    s.ready = (async () => {
      const p = port ?? await freePort();
      if (s.closed) throw new Error("whisper-server was closed while it started");
      const args = ["-m", modelPath(root, model), "-t", String(threads), "-l", language || "auto", "--vad", "-vm", vadPath(root),
        "-bs", "1", "-bo", "1", "--host", "127.0.0.1", "--port", String(p)]; // greedy: a third faster than a beam of five
      if (prompt) args.push("--prompt", prompt, "--carry-initial-prompt");
      const child = spawnImpl(serverPath(root), args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      s.child = child;
      s.url = `http://127.0.0.1:${p}`;
      const gone = (why) => { s.exited ??= why; if (srv === s) srv = null; };
      for (const out of [child.stdout, child.stderr]) out?.on("data", (d) => { s.log = (s.log + d).slice(-4000); });
      child.on("error", (e) => gone(`whisper-server failed: ${e.message}`));
      child.on("exit", (code) => gone(`whisper-server ended with ${code}${s.log.trim() ? `: ${s.log.trim().split(/\r?\n/).slice(-2).join(" ")}` : ""}`));
      if (child.pid) {
        // A child takes Kepler's own class: the supervisor runs it below normal.
        try { os.setPriority(child.pid, os.constants.priority.PRIORITY_NORMAL); } catch { /* it ended already */ }
        onSpawn(child.pid);
      }
      const t0 = Date.now();
      for (;;) {
        if (s.exited) throw new Error(s.exited);
        try { if ((await fetchImpl(`${s.url}/`)).ok) return s; } catch { /* not listening yet */ }
        if (Date.now() - t0 > readyTimeoutMs) { child.kill(); throw new Error(`whisper-server was not up within ${readyTimeoutMs / 1000} s`); }
        await new Promise((r) => setTimeout(r, 250));
      }
    })();
    s.ready.catch(() => { if (srv === s) srv = null; });
    return s;
  }

  function start() {
    srv ??= launch();
    return srv.ready;
  }

  async function post(s, file, timeoutMs) {
    const form = new FormData();
    form.set("file", new Blob([fs.readFileSync(file)], { type: "audio/wav" }), path.basename(file));
    form.set("response_format", "verbose_json");
    form.set("temperature", "0.0");
    let res;
    try {
      res = await fetchImpl(`${s.url}/inference`, { method: "POST", body: form, signal: AbortSignal.timeout(Math.ceil(timeoutMs)) });
    } catch (e) {
      throw new Error(s.exited ?? (e.name === "TimeoutError" ? `whisper-server gave no answer within ${Math.round(timeoutMs / 1000)} s` : `whisper-server: ${e.message}`));
    }
    const text = await res.text();
    if (!res.ok) throw new Error(`whisper-server: ${res.status} ${text.slice(0, 200)}`);
    let json;
    try { json = JSON.parse(text); } catch { throw new Error(`whisper-server sent no JSON for ${path.basename(file)}: ${text.slice(0, 120)}`); }
    if (json.error) throw new Error(`whisper-server: ${json.error}`);
    return readServerReply(json);
  }

  return {
    start,
    async transcribe(files, { timeoutMs }) {
      const s = await start();
      const out = {};
      for (const f of files) out[f] = await post(s, f, timeoutMs);
      return out;
    },
    close() {
      const s = srv;
      srv = null;
      if (!s) return;
      s.closed = true;
      s.child?.kill();
    },
  };
}
