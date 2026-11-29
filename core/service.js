// Kepler in the background on Windows (scripts/install-autostart.ps1): a logon task starts the tray, which runs the
// supervisor and the server and shows the logs. The setup wizard reads its state and installs it. Elsewhere there is
// none yet (null).

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts", "install-autostart.ps1");
const psArgs = (...more) => ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, ...more];

// { installed, tray, up } for Kepler on this port, or null off Windows.
export function serviceStatus(port) {
  if (process.platform !== "win32") return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    execFile("powershell.exe", psArgs("-Status"), { timeout: 30_000, windowsHide: true, env: { ...process.env, PORT: String(port) } }, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(stderr).trim().split(/\r?\n/)[0] || err.message));
      resolve(JSON.parse(String(stdout).trim().split(/\r?\n/).pop()));
    });
  });
}

const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
const encoded = (script) => Buffer.from(script, "utf16le").toString("base64");

// Installs the task and starts the tray, its output in logs/install-autostart.log. It ends every running Kepler first —
// the one that asked included — and the tray starts Kepler again on the same port. So it runs outside this process's
// tree, started by WMI (Win32_Process.Create, hidden): as a child it would end with the job this server runs in, and
// PowerShell spawned detached, without a console, ran nothing and ended with 0.
export function installService(port) {
  if (process.platform !== "win32") throw Object.assign(new Error("Kepler runs in the tray on Windows only so far"), { status: 400 });
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`no port: ${port}`);
  const log = path.join(ROOT, "logs", "install-autostart.log");
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.appendFileSync(log, `\n${new Date().toISOString()} installing Kepler in the tray on port ${port}\n`);
  // Out-File as UTF-8: PowerShell 5.1's *>> writes UTF-16.
  // The node running this Kepler: a process WMI starts has the user's stored environment, not this one's PATH.
  const install = `& ${psQuote(SCRIPT)} -Port ${port} -Node ${psQuote(process.execPath)} *>&1 | Out-File -FilePath ${psQuote(log)} -Append -Encoding utf8`;
  const commandLine = `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand ${encoded(install)}`;
  const create = `$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ${psQuote(commandLine)}; CurrentDirectory = ${psQuote(ROOT)}; ProcessStartupInformation = $si }
if ($r.ReturnValue -ne 0) { throw "Windows did not start the installer (Win32_Process.Create: $($r.ReturnValue))" }`;
  return new Promise((resolve, reject) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded(create)], { timeout: 30_000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr).trim().split(/\r?\n/)[0] || err.message));
      else resolve();
    });
  });
}
