// Windows puts a hidden background process under power throttling (EcoQoS): on a hybrid CPU its threads run on the
// efficiency cores at a low clock. A live piece took 55–71 s that way, 13–17 s without (i7-13700H, 2026-12-17). Node
// has no call for it, so one PowerShell compiles SetProcessInformation once and switches throttling off for each
// process id it reads — a meeting's live pieces (its transcription afterwards stays in the background), and Kepler
// itself where it listens offline (assistant/sttLocal.js).
import { spawn } from "node:child_process";
import os from "node:os";

// The first answer waits for Add-Type to compile: more than 15 s in a meeting (2026-12-17), so warm() starts the helper
// when live is switched on, well before the first piece.
const TIMEOUT_MS = 30_000;

// Each line read is a process id; the answer is "<pid> ok" or "<pid> ERR <why>". It ends when its stdin closes.
const SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class FullSpeed {
  [StructLayout(LayoutKind.Sequential)] public struct State { public uint Version; public uint ControlMask; public uint StateMask; }
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetProcessInformation(IntPtr h, int infoClass, ref State s, uint size);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  public static string Off(int pid) {
    IntPtr h = OpenProcess(0x0200, false, pid); // PROCESS_SET_INFORMATION
    if (h == IntPtr.Zero) return "ERR OpenProcess failed (" + Marshal.GetLastWin32Error() + ")";
    try {
      // ProcessPowerThrottling (4): execution speed taken out of the system's hands and not throttled.
      var s = new State { Version = 1, ControlMask = 1, StateMask = 0 };
      return SetProcessInformation(h, 4, ref s, 12) ? "ok" : "ERR SetProcessInformation failed (" + Marshal.GetLastWin32Error() + ")";
    } finally { CloseHandle(h); }
  }
}
"@ | Out-Null
while ($null -ne ($p = [Console]::In.ReadLine())) {
  try { $a = "$p $([FullSpeed]::Off([int]$p))" } catch { $a = "$p ERR $($_.Exception.Message)" }
  [Console]::Out.WriteLine($a)
  [Console]::Out.Flush()
}
`.trim();

// At normal priority: it would take Kepler's below-normal class, and compile under Windows' throttling with it.
function startHelper() {
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", SCRIPT], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  if (child.pid) try { os.setPriority(child.pid, os.constants.priority.PRIORITY_NORMAL); } catch { /* it ended already */ }
  return child;
}

// warm() starts the helper ahead; off(pid) resolves once the process runs unthrottled and rejects with why it does not;
// close() ends the helper. A helper that ended is started again by the next warm() or off().
export function createFullSpeed({ start = startHelper, timeoutMs = TIMEOUT_MS } = {}) {
  let helper = null;

  function begin() {
    const child = start();
    const h = { child, waiting: new Map(), err: "" };
    let buf = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) { answer(h, buf.slice(0, i).trim()); buf = buf.slice(i + 1); }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => { h.err = (h.err + d).slice(-2000); });
    const end = (why) => {
      if (helper === h) helper = null;
      for (const w of h.waiting.values()) { clearTimeout(w.timer); w.fail(new Error(why)); }
      h.waiting.clear();
    };
    child.on("close", (code) => end(`the throttling helper ended (exit ${code})${h.err.trim() ? `: ${h.err.trim().split(/\r?\n/)[0]}` : ""}`));
    child.on("error", (e) => end(`the throttling helper failed: ${e.message}`));
    child.stdin.on("error", () => {});
    return h;
  }

  function answer(h, line) {
    const m = /^(\d+) (.*)$/.exec(line.replace(/^﻿/, ""));
    const w = m && h.waiting.get(m[1]);
    if (!w) return; // not an answer, or one to an ask that timed out
    h.waiting.delete(m[1]);
    clearTimeout(w.timer);
    if (m[2] === "ok") w.done();
    else w.fail(new Error(m[2].startsWith("ERR ") ? m[2].slice(4) : `bad answer: ${m[2].slice(0, 80)}`));
  }

  return {
    warm() { helper ??= begin(); },
    off(pid) {
      const h = (helper ??= begin());
      const key = String(pid);
      return new Promise((done, fail) => {
        const timer = setTimeout(() => { h.waiting.delete(key); fail(new Error(`no answer within ${timeoutMs / 1000} s`)); }, timeoutMs);
        h.waiting.set(key, { done, fail, timer });
        h.child.stdin.write(`${key}\n`);
      });
    },
    close() {
      const h = helper;
      helper = null;
      if (!h) return;
      h.child.stdin.end();
      h.child.kill();
    },
  };
}
