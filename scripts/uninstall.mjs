// kepler remove (the command site/install.ps1 and install.sh make): ends Kepler and takes back what it put outside its own
// folder: the knowledge server in Claude Code and Copilot, the logon task, the entry in the Start or applications menu.
// Each only where it is this Kepler's. The folder stays, with the owner's data in it: deleting that is theirs to do.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stopKepler } from "./stop.js";

// As the system itself writes the folder: started from a short path (C:\\Users\\RUNNER~1) it would not know its own entries.
const root = fs.realpathSync.native(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")), win = process.platform === "win32";
process.chdir(root); // Kepler finds its data by the folder it runs in
const { unregisterMcp } = await import("../core/setup.js");
const say = (line) => console.log(`  ${line}`);

// A Start menu entry holds its paths in UTF-16, the .desktop file and the task's XML as text.
const names = (buf) => buf.includes(Buffer.from(root, "utf16le")) || buf.includes(root);

const task = win ? spawnSync("schtasks", ["/Query", "/TN", "kepler", "/XML"], { windowsHide: true }) : null;
if (task?.status === 0 && names(task.stdout)) {
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(root, "scripts", "install-autostart.ps1"), "-Uninstall", "-Node", process.execPath], { windowsHide: true, stdio: "ignore" });
  say("The logon task is gone, and Kepler has ended.");
} else stopKepler({ log: say });

const entry = win ? path.join(process.env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs", "Kepler.lnk")
  : path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "applications", "kepler.desktop");
if (fs.existsSync(entry) && names(fs.readFileSync(entry))) { fs.rmSync(entry); say("The entry in the menu is gone."); }

for (const where of await unregisterMcp({ server: path.join(root, "mcp", "knowledge-server.mjs") })) say(`${where} no longer knows Kepler's knowledge server.`);

// The installer's folder holds this one and a Node.js; a checkout is a folder of its own.
const folder = fs.existsSync(path.join(root, ".installed")) ? path.dirname(root) : root;
say(`What is left is the folder ${folder}. Delete it when you need nothing of it any more: ${path.join(root, "data")} holds your settings, your keys and all that Kepler remembers.`);
