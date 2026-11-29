// assistant/memoryReserve.js — memory Windows keeps for Kepler (the system-monitor plugin's memoryReserveMb): a hard
// minimum working set on the server's own process (SetProcessWorkingSetSizeEx with QUOTA_LIMITS_HARDWS_MIN_ENABLE) — its
// pages up to that size are not trimmed when the machine runs short: its heap and SQLite's page cache. Not the Claude
// sessions (processes of their own), not Windows's file cache; and no RAM is made — the other programs page more. Set
// through PowerShell (P/Invoke) on the process by its pid, read back to say what holds. 0 gives the minimum back.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileP = promisify(execFile);
export const DEFAULT_RESERVE_MB = 512;
const MB = 1024 * 1024;
// QUOTA_LIMITS_HARDWS_MIN_ENABLE / _MIN_DISABLE / _MAX_DISABLE; PROCESS_SET_QUOTA | PROCESS_QUERY_INFORMATION.
const MIN_ENABLE = 0x1, MIN_DISABLE = 0x2, MAX_DISABLE = 0x8, ACCESS = 0x0500;

const script = (pid, min, max, flags) => `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class KeplerWorkingSet {
  [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool SetProcessWorkingSetSizeEx(IntPtr h, UIntPtr min, UIntPtr max, uint flags);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool GetProcessWorkingSetSizeEx(IntPtr h, out UIntPtr min, out UIntPtr max, out uint flags);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
}
"@
$h = [KeplerWorkingSet]::OpenProcess(${ACCESS}, $false, ${pid})
if ($h -eq [IntPtr]::Zero) { throw "OpenProcess failed: Win32 error $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
try {
  if (-not [KeplerWorkingSet]::SetProcessWorkingSetSizeEx($h, [UIntPtr]::new(${min}), [UIntPtr]::new(${max}), ${flags})) {
    throw "SetProcessWorkingSetSizeEx failed: Win32 error $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
  }
  $min = [UIntPtr]::Zero; $max = [UIntPtr]::Zero; $f = [uint32]0
  if (-not [KeplerWorkingSet]::GetProcessWorkingSetSizeEx($h, [ref]$min, [ref]$max, [ref]$f)) { throw "GetProcessWorkingSetSizeEx failed" }
  "$($min.ToUInt64()) $($max.ToUInt64()) $f"
} finally { [void][KeplerWorkingSet]::CloseHandle($h) }
`;

async function powershell(text) {
  const { stdout } = await execFileP("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", text], { windowsHide: true, timeout: 30_000 });
  return stdout.trim();
}

// The reserve set to mb (0: given back), on pid: { minMb, hard } as Windows reads it back. Throws what Windows said — a
// hard minimum larger than the RAM it can spare now fails (ERROR_NO_SYSTEM_RESOURCES, 1450).
export async function reserveMemory(mb, { pid = process.pid, run = powershell } = {}) {
  if (!Number.isInteger(mb) || mb < 0) throw new Error(`memoryReserveMb: a whole number of MB, not ${mb}`);
  const [min, max, flags] = mb
    ? [mb * MB, mb * MB + 1024 * MB, MIN_ENABLE | MAX_DISABLE]
    : [1 * MB, 1024 * MB, MIN_DISABLE | MAX_DISABLE];
  const [gotMin, , gotFlags] = (await run(script(pid, min, max, flags))).split(/\s+/).map(Number);
  return { minMb: Math.round(gotMin / MB), hard: (gotFlags & MIN_ENABLE) !== 0 };
}

// Once a minute (the plugin's memory-reserve task): the setting as Windows should hold it — set at the start and when
// it changed; one that failed is tried again the next minute, its reason said once.
let applied = null, failedWith = null;
export async function memoryReserveTick({ desired = DEFAULT_RESERVE_MB, apply = reserveMemory, log = console } = {}) {
  if (process.platform !== "win32" && apply === reserveMemory) return null;
  if (desired === applied) return null;
  try {
    const r = await apply(desired);
    applied = desired;
    failedWith = null;
    log.log(desired ? `[memory] ${r.minMb} MB reserved for Kepler (a hard minimum working set${r.hard ? "" : " — Windows did not take it as hard"})` : "[memory] no memory reserved for Kepler");
    return r;
  } catch (e) {
    if (e.message !== failedWith) log.warn(`[memory] ${desired} MB not reserved: ${e.message} — again in a minute`);
    failedWith = e.message;
    return null;
  }
}
// A test's fresh start.
export const resetMemoryReserve = () => { applied = null; failedWith = null; };
