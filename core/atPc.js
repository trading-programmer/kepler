// "Is the owner at the PC?" — used by the proactive module to decide whether to
// speak (TTS) or push to the phone. Implementation: on Windows GetLastInputInfo,
// asked of one PowerShell that compiled it once and stays up (below); on macOS the
// HID system's idle time (ioreg); other platforms: unknown. Returns seconds since
// last keyboard/mouse activity. Result is cached for CACHE_TTL_MS so neither is
// asked on every routing decision.

import { spawn, execFile } from "child_process";

// A minute: the proactive routing, the fact checks and the atlas's "away" ask it.
const CACHE_TTL_MS = 60_000;
const DEFAULT_MAX_IDLE_SEC = 300; // 5 minutes
// An answer is one P/Invoke call. Only a new helper's first waits for Add-Type to compile the snippet with csc: ~1.2 s
// idle, beyond 5 s while the disk is busy (worktree clean-up), which read as "away" and pushed to the phone. Compiled
// on every probe, 39 probes in two days ran past this on a PC that pages (2026-12-01).
const PROBE_TIMEOUT_MS = 15_000;
// A helper that left this many asks in a row unanswered is ended: the next ask starts a new one.
const MAX_MISSED = 2;

// Compiles the snippet once, then answers each line it reads — the ask's number — with "<number> <idle seconds>", or
// "<number> ERR <why>". It ends when its stdin closes, so with Kepler (on Windows a child outlives its parent; the pipe
// closes with it).
const HELPER_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class IdleTime {
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
  [DllImport("kernel32.dll")] public static extern uint GetTickCount();
  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO {
    public uint cbSize;
    public uint dwTime;
  }
  public static uint GetIdleSeconds() {
    var info = new LASTINPUTINFO();
    info.cbSize = (uint)Marshal.SizeOf(info);
    GetLastInputInfo(ref info);
    return (GetTickCount() - info.dwTime) / 1000;
  }
}
"@ | Out-Null
while ($null -ne ($n = [Console]::In.ReadLine())) {
  try { $a = "$n $([IdleTime]::GetIdleSeconds())" } catch { $a = "$n ERR $($_.Exception.Message)" }
  [Console]::Out.WriteLine($a)
  [Console]::Out.Flush()
}
`.trim();

const startHelper = () => spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", HELPER_SCRIPT],
  { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });

// One helper kept up and asked by number (start: a test's own child process). ask() resolves with the idle seconds and
// rejects when the helper answers with an error, ends, or is silent for timeoutMs — a late answer is dropped, never
// taken for the next ask's. A helper that ended is started again by the next ask.
export function createIdleProbe({ start = startHelper, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  let helper = null;
  let asked = 0;

  function begin() {
    const child = start();
    const h = { child, waiting: new Map(), missed: 0, err: "" };
    // The helper holds neither Kepler nor a test open: an ask under way does, by its timer.
    child.unref?.();
    for (const s of [child.stdin, child.stdout, child.stderr]) s.unref?.();
    let buf = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) { answer(h, buf.slice(0, i).trim()); buf = buf.slice(i + 1); }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => { h.err = (h.err + d).slice(-2000); });
    // No PowerShell to start, or one that ended: its asks fail now — never the server's end (an unhandled 'error' is a
    // crash). 'close', not 'exit': by then its stderr is read, and the reason with it.
    const end = (why) => {
      if (helper === h) helper = null;
      for (const w of h.waiting.values()) { clearTimeout(w.timer); w.fail(new Error(why)); }
      h.waiting.clear();
    };
    child.on("close", (code) => end(`the helper ended (exit ${code})${h.err.trim() ? `: ${h.err.trim().split(/\r?\n/)[0]}` : ""}`));
    child.on("error", (e) => end(`the helper failed: ${e.message}`));
    child.stdin.on("error", () => {});
    return h;
  }

  function answer(h, line) {
    const m = /^(\d+) (.*)$/.exec(line);
    if (!m) return;
    h.missed = 0; // it answers, if late
    const w = h.waiting.get(Number(m[1]));
    if (!w) return; // the answer to an ask that timed out
    h.waiting.delete(Number(m[1]));
    clearTimeout(w.timer);
    if (/^\d+$/.test(m[2])) w.done(Number(m[2]));
    else w.fail(new Error(m[2].startsWith("ERR ") ? m[2].slice(4) : `bad idle output: ${m[2].slice(0, 80)}`));
  }

  function stopHelper(h) {
    if (helper === h) helper = null;
    h.child.stdin.end();
    h.child.kill();
  }

  function ask() {
    const h = (helper ??= begin());
    const n = ++asked;
    return new Promise((done, fail) => {
      const timer = setTimeout(() => {
        h.waiting.delete(n);
        if (++h.missed >= MAX_MISSED) stopHelper(h);
        fail(new Error(`timed out after ${timeoutMs / 1000} s`));
      }, timeoutMs);
      h.waiting.set(n, { done, fail, timer });
      h.child.stdin.write(`${n}\n`);
    });
  }

  return { ask };
}

// macOS: the IOHIDSystem's HIDIdleTime, nanoseconds since the last keyboard, mouse or trackpad input — no permission
// needed. One ioreg per ask (a few ms), within the same time limit as the Windows helper.
export function idleFromIoreg(text) {
  const ns = /"HIDIdleTime"\s*=\s*(\d+)/.exec(String(text))?.[1];
  if (ns === undefined) throw new Error("ioreg named no HIDIdleTime");
  return Math.floor(Number(ns) / 1e9);
}

export function askIoreg({ timeoutMs = PROBE_TIMEOUT_MS, run = execFile } = {}) {
  return new Promise((done, fail) => {
    run("ioreg", ["-c", "IOHIDSystem", "-d", "4"], { timeout: timeoutMs, maxBuffer: 4 << 20 }, (err, stdout) => {
      if (err) return fail(new Error(err.killed ? `timed out after ${timeoutMs / 1000} s` : `ioreg failed: ${err.message}`));
      try { done(idleFromIoreg(stdout)); } catch (e) { fail(e); }
    });
  });
}

let probe = null;
let cachedIdleSec = null;
let cachedAt = 0;
let probing = null; // the probe under way: callers meanwhile wait for it instead of starting their own

/**
 * Seconds since last keyboard/mouse input on the local machine. Cached for
 * CACHE_TTL_MS to avoid asking the helper on hot paths.
 *
 * On platforms other than Windows and macOS, or any failure (PowerShell missing,
 * P/Invoke blocked, ioreg without an answer, etc.) returns null — callers should
 * treat null as "unknown" and fall back to a conservative default (e.g. assume away).
 * platform, ioreg: a test's own.
 */
export async function getIdleSeconds({ platform = process.platform, ioreg = askIoreg } = {}) {
  if (platform !== "win32" && platform !== "darwin") return null;
  const now = Date.now();
  if (cachedIdleSec !== null && now - cachedAt < CACHE_TTL_MS) {
    // Cache stores the idle measurement; extrapolate by adding elapsed time.
    return cachedIdleSec + Math.floor((now - cachedAt) / 1000);
  }
  probing ??= (platform === "darwin" ? ioreg() : (probe ??= createIdleProbe()).ask())
    .then((idle) => {
      cachedIdleSec = idle;
      cachedAt = now;
      return idle;
    }, (e) => {
      console.warn("[atPc] idle probe failed:", e.message);
      return null;
    })
    .finally(() => { probing = null; });
  return probing;
}

/**
 * True iff the owner is plausibly at the PC right now. Default policy: idle
 * <= 5 minutes. Returns false on detection failure (conservative — better to
 * push to mobile than to talk to an empty office).
 */
export async function isAtPc({ maxIdleSec = DEFAULT_MAX_IDLE_SEC } = {}) {
  const idle = await getIdleSeconds();
  if (idle === null) return false;
  return idle <= maxIdleSec;
}
