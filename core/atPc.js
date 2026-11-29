// "Is the owner at the PC?" — used by the proactive module to decide whether to
// speak (TTS) or push to the phone. Implementation: Win32 (other platforms: unknown)
// GetLastInputInfo via a one-shot PowerShell snippet, returns seconds since
// last keyboard/mouse activity. Result is cached for CACHE_TTL_MS so we don't
// spawn powershell on every routing decision.

import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

// A minute: the proactive routing, the fact checks and the atlas's "away" ask it, and each probe compiles C# (below).
const CACHE_TTL_MS = 60_000;
const DEFAULT_MAX_IDLE_SEC = 300; // 5 minutes
// Add-Type compiles the snippet with csc on every probe: ~1.2 s idle, beyond 5 s while
// the disk is busy (worktree clean-up), which read as "away" and pushed to the phone.
const PROBE_TIMEOUT_MS = 15_000;

const PS_SCRIPT = `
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
"@ -ErrorAction SilentlyContinue | Out-Null
[IdleTime]::GetIdleSeconds()
`.trim();

let cachedIdleSec = null;
let cachedAt = 0;
let probing = null; // the probe under way: callers meanwhile wait for it instead of starting their own

async function spawnIdleProbe() {
  const { stdout } = await execFileAsync(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", PS_SCRIPT],
    { timeout: PROBE_TIMEOUT_MS, windowsHide: true }
  );
  const n = parseInt(stdout.trim(), 10);
  if (!Number.isFinite(n)) throw new Error(`bad idle output: ${stdout.slice(0, 80)}`);
  return n;
}

/**
 * Seconds since last keyboard/mouse input on the local machine. Cached for
 * CACHE_TTL_MS to avoid spawning PowerShell on hot paths.
 *
 * On non-Windows platforms or any failure (PowerShell missing, P/Invoke
 * blocked, etc.) returns null — callers should treat null as "unknown" and
 * fall back to a conservative default (e.g. assume away).
 */
export async function getIdleSeconds() {
  if (process.platform !== "win32") return null;
  const now = Date.now();
  if (cachedIdleSec !== null && now - cachedAt < CACHE_TTL_MS) {
    // Cache stores the idle measurement; extrapolate by adding elapsed time.
    return cachedIdleSec + Math.floor((now - cachedAt) / 1000);
  }
  probing ??= spawnIdleProbe()
    .then((idle) => {
      cachedIdleSec = idle;
      cachedAt = now;
      return idle;
    }, (e) => {
      // Not e.message: execFile puts the whole script in it.
      const why = e.killed ? `timed out after ${PROBE_TIMEOUT_MS / 1000} s` : String(e.stderr ?? "").trim().split("\n")[0] || e.message.split("\n")[0];
      console.warn("[atPc] idle probe failed:", why);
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
