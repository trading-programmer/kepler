// The FortiClient VPN (the vpn-forticlient plugin; Windows only). A FortiGate ends every SSL-VPN session after its
// authentication timeout (sent to FortiClient in fortisslvpn_xml.txt), whatever is under way, and the free FortiClient
// VPN has no "always up". This module knows when the session ends and logs in again when it ended at its timeout
// (assistant/vpnLogin.ps1: FortiClient's own SAML Login, the password from the Windows Credential Manager; a push
// confirmation the identity provider may ask for is the owner's), twice, then leaves it to the owner with one message
// to the phone. The orbit's VPN chip starts a login by hand.
//
// The state costs no process: FortiClient writes fortisslvpn_xml.txt at each connect (its time: the session's start;
// assigned-addr: the tunnel's address), and the tunnel's interface carries that address while it is up.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getConfig } from "../core/config.js";
import { phrase } from "../core/i18n.js";
import { settings } from "../plugins/vpn-forticlient/settings.js";

const XML = path.join(os.homedir(), "AppData", "Local", "FortiClient", "fortisslvpn_xml.txt");
const LOGIN_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "vpnLogin.ps1");
const AUTO_TRIES = 2;
// A drop this close to the session's end is the gateway's timeout; one earlier is the owner's Disconnect or the network.
const END_SLACK_MS = 5 * 60_000;
// The login window gone is no failure yet: FortiClient brings the tunnel up a moment after it (2026-12-01: "closed" at
// 07:02:41, the tunnel up at 07:02:42.3 — and the automatic login started a second SAML login and told the phone
// "VPN off"). Looked at each second for this long before "closed" stands.
const CLOSED_GRACE_MS = 10_000;
const GRACE_STEP_MS = 1000;

// The message to the phone when the automatic login did not connect, and why (by the login script's result).
const PHRASES = {
  en: {
    down: "VPN off: the session ended and the login did not get through ({why}). Connect again from the orbit.",
    timeout: "the sign-in was not confirmed", closed: "the login window closed", "no-password": "no password stored under {credential}",
    rejected: "the password was rejected",
  },
  de: {
    down: "VPN aus: die Sitzung ist abgelaufen, der Login kam nicht durch ({why}). Im Orbit neu verbinden.",
    timeout: "Anmeldung nicht bestätigt", closed: "Login-Fenster ging zu", "no-password": "kein Passwort unter {credential} hinterlegt",
    rejected: "Passwort abgelehnt",
  },
};

// { connected, since, endsAt } — since/endsAt of the session FortiClient last opened, null when it never did.
export function readSession({ xmlFile = XML, interfaces = os.networkInterfaces } = {}) {
  let xml, stat;
  try { stat = fs.statSync(xmlFile); xml = fs.readFileSync(xmlFile, "utf8"); } catch { return { connected: false, since: null, endsAt: null }; }
  const ip = /<assigned-addr[^>]*\bipv4\s*=\s*['"]([\d.]+)['"]/.exec(xml)?.[1];
  const timeout = Number(/<auth-timeout[^>]*\bval\s*=\s*['"](\d+)['"]/.exec(xml)?.[1]);
  const connected = !!ip && Object.values(interfaces()).some((list) => list?.some((a) => a.address === ip));
  const since = stat.mtimeMs;
  return { connected, since, endsAt: timeout ? since + timeout * 1000 : null };
}

// One login run (assistant/vpnLogin.ps1) with the plugin's settings: onStep(step) for each step it prints; resolves to
// its { done, detail }.
export function runLoginScript({ onStep = () => {}, s = settings() } = {}) {
  const timeoutSeconds = s.loginTimeoutSeconds;
  const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", LOGIN_SCRIPT, "-TimeoutSeconds", String(timeoutSeconds),
    "-Credential", s.credentialName, "-Exe", s.forticlientPath, "-SignInButton", s.signInButton,
    // An empty argument would read as a missing one: no connection named, no -Connection.
    ...(s.connectionName?.trim() ? ["-Connection", s.connectionName.trim()] : [])];
  return new Promise((resolve) => {
    const child = spawn("powershell.exe", args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let end = null, buf = "", err = "";
    const kill = setTimeout(() => child.kill(), (timeoutSeconds + 90) * 1000);
    child.stdout.on("data", (d) => {
      buf += d;
      for (let i; (i = buf.indexOf("\n")) >= 0;) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.done) end = m; else onStep(m);
      }
    });
    child.stderr.on("data", (d) => { err = (err + d).slice(-2000); });
    child.on("close", (code) => { clearTimeout(kill); resolve(end ?? { done: "error", detail: `the login script ended (${code}) without a result${err ? `: ${err.trim().slice(-300)}` : ""}` }); });
    // No PowerShell to start: the login's error, not the server's (an unhandled 'error' event is a crash).
    child.on("error", (e) => { clearTimeout(kill); resolve({ done: "error", detail: `the login script did not start: ${e.message}` }); });
  });
}

// The phone's message for a login that did not connect.
export function downMessage(r, credential = settings().credentialName) {
  const why = ["timeout", "closed", "no-password", "rejected"].includes(r.done) ? phrase(PHRASES, r.done, { credential }) : r.detail;
  return phrase(PHRASES, "down", { why });
}

// session(): readSession; login(onStep): one run's { done, detail }; push(message): a word to the phone; autoReconnect():
// the setting; available(): FortiClient is installed (no button, no watch without it).
export function createVpn({ session = readSession, login = (onStep) => runLoginScript({ onStep }), push = async () => {}, autoReconnect = () => true,
  available = () => fs.existsSync(settings().forticlientPath), message = downMessage, now = Date.now, everyMs = 30_000, log = console,
  graceMs = CLOSED_GRACE_MS, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let last = null;        // the session as the last tick saw it
  let run = null;         // { auto, attempt, step, startedAt } while a login runs
  let lastError = null;   // { at, done, detail } of the last login that did not connect
  let handled = null;     // the start of the session whose end was taken care of (one reconnect per end)

  // The session now; up, the last login's failure is history (the tunnel came up after it, or by the owner's hand).
  const read = () => {
    const s = session();
    if (s.connected) lastError = null;
    return s;
  };

  const state = () => {
    const s = read();
    return { available: available(), ...s, endsAt: s.connected ? s.endsAt : null, busy: run && { ...run }, lastError };
  };

  async function attempt(auto, n) {
    run = { auto, attempt: n, tries: auto ? AUTO_TRIES : 1, step: "starting", startedAt: new Date(now()).toISOString() };
    let r = await login((m) => { if (run) run.step = m.step; if (m.step === "page") log.log(`[vpn] login page: ${m.page.join(" · ")}`); });
    for (let waited = 0; r.done === "closed" && waited < graceMs; waited += GRACE_STEP_MS) {
      await wait(GRACE_STEP_MS);
      if (session().connected) r = { done: "up", detail: "signed in: the tunnel came up after the login window closed" };
    }
    log.log(`[vpn] login ${n}${auto ? " (auto)" : ""}: ${r.done} — ${r.detail}`);
    return r;
  }

  // auto: after the gateway's timeout — AUTO_TRIES runs, then one push; by hand: one run.
  async function connect({ auto = false } = {}) {
    if (!available()) throw Object.assign(new Error("FortiClient is not installed here"), { status: 404 });
    if (run) throw Object.assign(new Error("a VPN login is already under way"), { status: 409 });
    let r;
    try {
      for (let n = 1; n <= (auto ? AUTO_TRIES : 1); n++) {
        r = await attempt(auto, n);
        // A wrong password is not tried again (identity providers lock accounts), nor a missing one or a broken window.
        if (r.done === "up" || ["no-password", "rejected", "error"].includes(r.done)) break;
      }
    } finally { run = null; }
    lastError = r.done === "up" ? null : { at: new Date(now()).toISOString(), done: r.done, detail: r.detail };
    if (auto && lastError) await push(message(r)).catch((e) => log.warn(`[vpn] push failed: ${e.message}`));
    return state();
  }

  // Every everyMs: a session that just ended at its end time is logged in again (once), unless the setting is off.
  function tick() {
    if (!available()) return;
    const s = read();
    const was = last;
    last = s;
    if (!was?.connected || s.connected || run || !autoReconnect()) return;
    if (!was.endsAt || now() < was.endsAt - END_SLACK_MS || handled === was.since) return;
    handled = was.since;
    log.log("[vpn] the session ended at its timeout: logging in again");
    connect({ auto: true }).catch((e) => log.warn(`[vpn] reconnect failed: ${e.message}`));
  }

  let timer = null;
  return {
    state, connect, tick,
    // A tick that throws (a read of the interfaces) must not end the server from its timer: it says so and waits.
    start() {
      const safeTick = () => { try { tick(); } catch (e) { log.warn(`[vpn] watch: ${e.message}`); } };
      if (!timer) { safeTick(); timer = setInterval(safeTick, everyMs); timer.unref?.(); }
      return () => { clearInterval(timer); timer = null; };
    },
  };
}

// The one Kepler runs (the plugin starts its watch; api/orbit.js serves it while the plugin is active).
let shared = null;
export function sharedVpn() {
  return shared ??= createVpn({
    autoReconnect: () => settings().autoReconnect !== false,
    push: async (message) => {
      const { pushToPhone } = await import("./proactiveDispatcher.js");
      await pushToPhone({ message, severity: "high", sources: ["vpn"], triggerSource: "vpn", cfg: getConfig() });
    },
  });
}
