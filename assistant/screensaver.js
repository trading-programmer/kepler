// assistant/screensaver.js — the orbit's screensaver (the screensaver plugin; Windows): every screen black, the turning
// Earth large on the one the orbit is on, until a key or a click — then the assistant greets the owner. Not a lock:
// whoever presses a key is in. The windows are an Electron app (plugins/screensaver/window/main.js, one at a time);
// when it ends it asks here for the greeting: what came in while the owner was away (facts below) put in two sentences
// by the fast model, spoken by the TTS voice — the app plays it (no voice companion needed), and the orbit that started
// it shows the text (GET /api/orbit/screensaver: the host asks while it runs). Do-not-disturb keeps the speech, not the
// text.
import fs from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { getConfig } from "../core/config.js";
import { ownerFirstName, assistantName, languageName, locale, timezone } from "../core/identity.js";
import { phrase } from "../core/i18n.js";
import { settings } from "../plugins/screensaver/settings.js";

const PLUGIN_DIR = new URL("../plugins/screensaver/", import.meta.url);
const MAIN = fileURLToPath(new URL("window/main.js", PLUGIN_DIR));
const SOON_MIN = 180; // a meeting within 3 h is worth a word

// Electron is the plugin's own dependency (plugins/screensaver/package.json), not Kepler's: the path to its binary, or
// a clear error when it is not installed. The package is located, never loaded: loading it downloads a missing binary.
export function electronPath() {
  // The plugin system installs or repairs the components on such an error (core/plugins.js, core/pluginDeps.js).
  const missing = (incomplete) => Object.assign(new Error("Electron is missing: run npm install --prefix plugins/screensaver in Kepler's folder, then restart"),
    incomplete ? { depsIncomplete: true } : { depsMissing: true });
  let pkg;
  try { pkg = createRequire(new URL("package.json", PLUGIN_DIR)).resolve("electron/package.json"); } catch (e) {
    if (e.code === "MODULE_NOT_FOUND") throw missing();
    throw e;
  }
  const dir = path.dirname(pkg), pathFile = path.join(dir, "path.txt");
  const exe = fs.existsSync(pathFile) ? path.join(dir, "dist", fs.readFileSync(pathFile, "utf8").trim()) : null;
  if (!exe || !fs.existsSync(exe)) throw missing(true);
  return exe;
}

// The machine quiet while it runs: Windows 11's power mode "Best power efficiency" and the processors' maximum at 99 %
// (turbo off, the fan's biggest lever). What was set before is kept in data/screensaver-power.json and set back at the
// end — or at Kepler's next start, when it went down in between. No admin needed: both are the user's own (a policy
// that locks them: a WARN, and the screensaver runs as it is).
const POWER_FILE = path.resolve("data/screensaver-power.json");
export const EFFICIENCY = "961cc777-2547-4f9d-8174-7d86181b8a7a"; // the power mode overlay "Best power efficiency"
const NO_TURBO = 99;
const OVERLAY = `Add-Type -Namespace J -Name Pwr -MemberDefinition '
[DllImport("powrprof.dll")] public static extern uint PowerGetEffectiveOverlayScheme(out Guid g);
[DllImport("powrprof.dll")] public static extern uint PowerSetActiveOverlayScheme(Guid g);'`;
const ps = (script) => new Promise((ok, fail) => execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, timeout: 30_000 },
  (e, out, err) => (e ? fail(new Error(String(err || e.message).trim())) : ok(out.trim()))));
export const windowsPower = {
  // { overlay, ac, dc }: the power mode and the processors' maximum (%, on mains and on battery) as set now
  async read() {
    return JSON.parse(await ps(`${OVERLAY}
$g = [Guid]::Empty; if ([J.Pwr]::PowerGetEffectiveOverlayScheme([ref]$g) -ne 0) { throw "the power mode could not be read" }
$q = powercfg /q SCHEME_CURRENT SUB_PROCESSOR PROCTHROTTLEMAX | Out-String
# The words around the values are in Windows' language: they are told by their place, the last two (mains, battery).
$v = @([regex]::Matches($q, ':\\s*0x([0-9a-fA-F]+)') | ForEach-Object { $_.Groups[1].Value })
if ($v.Count -lt 2) { throw "powercfg named no processor maximum" }
$ac = $v[-2]; $dc = $v[-1]
@{ overlay = "$g"; ac = [Convert]::ToInt32($ac, 16); dc = [Convert]::ToInt32($dc, 16) } | ConvertTo-Json -Compress`));
  },
  async set({ overlay, ac, dc }) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(overlay) || ![ac, dc].every((v) => Number.isInteger(v) && v >= 0 && v <= 100)) {
      throw new Error(`not power settings: ${JSON.stringify({ overlay, ac, dc })}`);
    }
    await ps(`${OVERLAY}
if ([J.Pwr]::PowerSetActiveOverlayScheme([Guid]"${overlay}") -ne 0) { throw "the power mode was not set" }
powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR PROCTHROTTLEMAX ${ac}; if ($LASTEXITCODE) { throw "powercfg: $LASTEXITCODE" }
powercfg /setdcvalueindex SCHEME_CURRENT SUB_PROCESSOR PROCTHROTTLEMAX ${dc}; if ($LASTEXITCODE) { throw "powercfg: $LASTEXITCODE" }
powercfg /setactive SCHEME_CURRENT; if ($LASTEXITCODE) { throw "powercfg: $LASTEXITCODE" }`);
  },
};

// The screens dimmed at night (the plugin's night hours): every display that lets its brightness be set — an external
// one over DDC/CI (not every monitor supports it), a laptop's own panel over WMI — to at most 10 %: the backlight, so
// the black screens glow less too, not only the Earth. What was set before is kept in data/screensaver-brightness.json
// and set back like the power settings. Decided at the start (the page's colour filter follows the clock by the minute).
const BRIGHTNESS_FILE = path.resolve("data/screensaver-brightness.json");
const DIM = 10;
const DDC = `Add-Type -TypeDefinition @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Ddc {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct PHYSICAL_MONITOR { public IntPtr h; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string desc; }
  delegate bool EnumProc(IntPtr hMon, IntPtr hdc, ref RECT r, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, EnumProc proc, IntPtr data);
  [DllImport("dxva2.dll")] static extern bool GetNumberOfPhysicalMonitorsFromHMONITOR(IntPtr hMon, out uint n);
  [DllImport("dxva2.dll")] static extern bool GetPhysicalMonitorsFromHMONITOR(IntPtr hMon, uint n, [Out] PHYSICAL_MONITOR[] m);
  [DllImport("dxva2.dll")] static extern bool DestroyPhysicalMonitors(uint n, PHYSICAL_MONITOR[] m);
  [DllImport("dxva2.dll")] static extern bool GetMonitorBrightness(IntPtr h, out uint min, out uint cur, out uint max);
  [DllImport("dxva2.dll")] static extern bool SetMonitorBrightness(IntPtr h, uint v);
  public static Dictionary<string, uint> Read() {
    var d = new Dictionary<string, uint>();
    Each((key, h) => { uint a, c, b; if (GetMonitorBrightness(h, out a, out c, out b)) d[key] = c; });
    return d;
  }
  public static bool Set(string key, uint v) {
    bool ok = false;
    Each((k, h) => { if (k == key && SetMonitorBrightness(h, v)) ok = true; });
    return ok;
  }
  static void Each(Action<string, IntPtr> f) {
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr hMon, IntPtr hdc, ref RECT r, IntPtr data) => {
      uint n;
      if (!GetNumberOfPhysicalMonitorsFromHMONITOR(hMon, out n) || n == 0) return true;
      var m = new PHYSICAL_MONITOR[n];
      if (!GetPhysicalMonitorsFromHMONITOR(hMon, n, m)) return true;
      string key = (r.Right - r.Left) + "x" + (r.Bottom - r.Top) + "@" + r.Left + "," + r.Top;
      foreach (var p in m) f(key, p.h);
      DestroyPhysicalMonitors(n, m);
      return true;
    }, IntPtr.Zero);
  }
}
"@`;
export const windowsBrightness = {
  // [{ key, value }]: "ddc:<W>x<H>@<X>,<Y>" for an external display, "wmi:<instance>" for the laptop's panel
  async read() {
    return JSON.parse(await ps(`${DDC}
$out = @()
foreach ($kv in [Ddc]::Read().GetEnumerator()) { $out += @{ key = "ddc:" + $kv.Key; value = [int]$kv.Value } }
$panels = @(Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightness -ErrorAction SilentlyContinue)
foreach ($w in $panels) { $out += @{ key = "wmi:" + $w.InstanceName; value = [int]$w.CurrentBrightness } }
ConvertTo-Json -Compress -InputObject @($out)`));
  },
  // The keys not found any more (a display unplugged since).
  async set(list) {
    if (!Array.isArray(list) || !list.every((m) => /^(ddc|wmi):/.test(m?.key) && Number.isInteger(m.value) && m.value >= 0 && m.value <= 100)) {
      throw new Error(`not brightness settings: ${JSON.stringify(list)}`);
    }
    const b64 = Buffer.from(JSON.stringify(list)).toString("base64");
    return JSON.parse(await ps(`${DDC}
$list = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')) | ConvertFrom-Json
$missing = @()
foreach ($m in @($list)) {
  if ($m.key.StartsWith("ddc:")) { if (-not [Ddc]::Set($m.key.Substring(4), [uint32]$m.value)) { $missing += $m.key } }
  else {
    $i = Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightnessMethods | Where-Object { $_.InstanceName -eq $m.key.Substring(4) }
    if ($i) { Invoke-CimMethod -InputObject $i -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]0; Brightness = [byte]$m.value } | Out-Null } else { $missing += $m.key }
  }
}
ConvertTo-Json -Compress -InputObject @($missing)`));
  },
};

// The Electron app, its output in Kepler's log; at: "x,y", a point on the display for the Earth ("" for the largest).
function launchElectron({ base, at }) {
  const env = { ...process.env, KEPLER_SAVER_BASE: base, KEPLER_SAVER_AT: at };
  delete env.ELECTRON_RUN_AS_NODE; // set when Kepler was started from a VS Code terminal: Electron would run as plain Node
  const child = spawn(electronPath(), [MAIN], { env, stdio: ["ignore", "pipe", "pipe"] });
  for (const s of [child.stdout, child.stderr]) {
    s.setEncoding("utf8");
    s.on("data", (d) => d.split(/\r?\n/).filter((l) => l.trim()).forEach((l) => console.log(`[screensaver] ${l}`)));
  }
  return child;
}

// The hour (0–23) of a moment in the owner's timezone.
const hourOf = (ms) => Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: timezone() }).format(ms));

// Whether an hour is in the night that runs from `from` to `until` (across midnight when from > until).
export const isNight = (hour, { from, until }) => (from <= until ? hour >= from && hour < until : hour >= from || hour < until);

// What came in while the owner was away (since: ms) and what is coming, from the orbit's own reads: who wrote in Teams
// (a 1:1 by name, groups counted — unseen and newer than the leaving), the watchdog's alerts not answered, the sessions
// waiting, the mails waiting, the next meeting within 3 h.
export function facts({ since, now, sessions, cockpit, oncall, teams }) {
  const after = (iso) => since !== null && Date.parse(iso) > since;
  const fresh = (teams?.chats ?? []).filter((c) => after(c.lastTs) && (!c.lastSeenTs || Date.parse(c.lastTs) > Date.parse(c.lastSeenTs)));
  const next = (cockpit?.today ?? []).filter((m) => !m.isAllDay && Date.parse(m.startAt) > now).sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt))[0];
  const inMin = next ? Math.round((Date.parse(next.startAt) - now) / 60_000) : null;
  const hour = hourOf(now);
  return {
    localTime: new Date(now).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", timeZone: timezone() }),
    partOfDay: partOfDay(now),
    awayMinutes: since === null ? null : Math.round((now - since) / 60_000),
    teamsDirect: fresh.filter((c) => !c.isGroup).map((c) => c.contactName || c.title).slice(0, 4),
    teamsGroups: fresh.filter((c) => c.isGroup).length,
    oncallAlertsOpen: (oncall?.rounds ?? []).filter((r) => r.alertedAt && after(r.alertedAt) && !r.answeredAt).length,
    sessionsWaiting: (sessions?.sessions ?? []).filter((s) => s.status === "waiting").map((s) => s.title || s.repo).slice(0, 4),
    mailsWaiting: (cockpit?.mail ?? []).length,
    nextMeeting: next && inMin <= SOON_MIN ? { subject: next.subject, inMinutes: inMin } : null,
  };
}

export function partOfDay(now) {
  const hour = hourOf(now);
  return hour < 5 ? "night" : hour < 11 ? "morning" : hour < 14 ? "noon" : hour < 18 ? "afternoon" : hour < 23 ? "evening" : "night";
}
// The greeting opens with a salutation for the time of day, set here — left to the model it opened with the state of
// things — and the model writes what follows it. Alternatives are separated by "|"; one is picked at random.
const SALUTATIONS = {
  en: { morning: "Good morning", noon: "Good afternoon|Hello", afternoon: "Good afternoon", evening: "Good evening", night: "Good evening" },
  de: { morning: "Guten Morgen|Schönen guten Morgen", noon: "Mahlzeit|Guten Tag", afternoon: "Guten Tag|Schönen guten Tag", evening: "Guten Abend|Schönen guten Abend", night: "Guten Abend|Schönen guten Abend" },
};

// { text, address, formal }: the opening ("Good evening, Alex.") and whom it addresses — the owner's first name, or the
// honorific (formal), as the plugin's addressAs setting says. random: a test's own.
export function openingFor(partOfDay, random = Math.random, { addressAs, honorific } = settings()) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  const title = String(honorific ?? "").trim();
  const formal = !!title && (addressAs === "honorific" || (addressAs === "either" && pick([false, true])));
  const address = formal ? title : ownerFirstName();
  return { text: `${pick(phrase(SALUTATIONS, partOfDay).split("|"))}, ${address}.`, address, formal };
}

const system = () => `You are ${assistantName()}, ${ownerFirstName()}'s assistant: calm, competent, with a dry understatement.
${ownerFirstName()} has just come back to the desk (the screensaver ended). Your text is read aloud right after the greeting that already stands before it (opening, e.g. "Good evening, ${ownerFirstName()}.") — so do not greet again.
formal true: use the formal register (in German: Sie); false: the familiar one (in German: du). Do not use the name or the honorific again — the greeting did.
If the time away (awayMinutes) stands out, very short or very long, one short dry remark on it; then how things stand — who wrote, open alerts, what is waiting, a meeting coming up soon. If nothing is going on, say so in passing.
Rules: write in ${languageName()}. Two short sentences at most. No markdown, no lists, no emojis, no phrases like "How can I help?". Invent nothing that is not in the facts. The facts come as JSON.`;

// What follows the opening, in the model's words (facts carry opening and formal).
async function askFast(facts) {
  const { dispatchChat, fastModel } = await import("../core/llm.js");
  const { text } = await dispatchChat({
    useCase: "chat",
    caller: "screensaver-greeting",
    question: JSON.stringify(facts),
    systemInstruction: system(),
    claudeContext: { model: fastModel(), maxTurns: 1 },
  });
  const t = String(text ?? "").trim();
  if (!t) throw new Error("the model said nothing");
  return t;
}

// The speech in the assistant's voice (its playback the app reports: markState false).
async function speakAs(text) {
  const { synthesize } = await import("./tts.js");
  return synthesize({ text, markState: false });
}

// base: Kepler's own URL (the app's pages and the reads go there); options(): the plugin's settings; launch, ask, speak,
// read, now, silent, power, powerFile, brightness, brightnessFile, random: a test's own.
export function createScreensaver({ base, options = settings, launch = launchElectron, ask = askFast, speak = speakAs, read, now = Date.now, silent = () => !!getConfig().silentMode,
  power = windowsPower, powerFile = POWER_FILE, brightness = windowsBrightness, brightnessFile = BRIGHTNESS_FILE, random = Math.random }) {
  const get = read ?? (async (p) => {
    const res = await fetch(`${base}${p}`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`${p}: HTTP ${res.status}`);
    return res.json();
  });
  let run = null; // { startedAt, endedAt, child } of the last one
  let greeting = null; // { text, at } of the last end

  // The machine quiet and back, one after the other: an end right after the start waits for its switch. A kept file is
  // a machine still quiet — not read again over it (it would keep the quiet settings as the ones to go back to).
  let powerOps = Promise.resolve();
  const quiet = () => (powerOps = powerOps.then(async () => {
    if (!options().quiet || fs.existsSync(powerFile)) return;
    const before = await power.read();
    fs.mkdirSync(path.dirname(powerFile), { recursive: true });
    fs.writeFileSync(powerFile, JSON.stringify(before));
    await power.set({ overlay: EFFICIENCY, ac: Math.min(NO_TURBO, before.ac), dc: Math.min(NO_TURBO, before.dc) });
  }).catch((e) => console.warn(`[screensaver] the power settings stay as they are: ${e.message}`)));
  const back = () => (powerOps = powerOps.then(async () => {
    if (!fs.existsSync(powerFile)) return;
    await power.set(JSON.parse(fs.readFileSync(powerFile, "utf8")));
    fs.unlinkSync(powerFile);
  }).catch((e) => console.warn(`[screensaver] the power settings were not set back: ${e.message}`)));
  // The screens dimmed at night and back, in the same line.
  const nightHours = () => ({ from: options().nightFrom, until: options().nightUntil });
  const dim = () => (powerOps = powerOps.then(async () => {
    if (!isNight(hourOf(now()), nightHours()) || fs.existsSync(brightnessFile)) return;
    const before = await brightness.read();
    if (!before.length) return;
    fs.mkdirSync(path.dirname(brightnessFile), { recursive: true });
    fs.writeFileSync(brightnessFile, JSON.stringify(before));
    await brightness.set(before.map((m) => ({ ...m, value: Math.min(DIM, m.value) })));
  }).catch((e) => console.warn(`[screensaver] the screens stay as bright as they are: ${e.message}`)));
  const undim = () => (powerOps = powerOps.then(async () => {
    if (!fs.existsSync(brightnessFile)) return;
    const gone = await brightness.set(JSON.parse(fs.readFileSync(brightnessFile, "utf8")));
    if (gone.length) console.warn(`[screensaver] not there to set back: ${gone.join(", ")}`);
    fs.unlinkSync(brightnessFile);
  }).catch((e) => console.warn(`[screensaver] the screens' brightness was not set back: ${e.message}`)));
  // Kepler's start: one that went down while a screensaver ran left the machine quiet and the screens dim.
  back();
  undim();

  // A second start while one runs is the same one.
  function start({ x, y } = {}) {
    if (run && !run.endedAt) return state();
    const at = Number.isFinite(x) && Number.isFinite(y) ? `${Math.round(x)},${Math.round(y)}` : "";
    const child = launch({ base, at });
    const mine = { startedAt: now(), endedAt: null, child };
    run = mine;
    quiet();
    dim();
    child.on("exit", (code) => {
      back();
      undim();
      if (!mine.endedAt) { mine.endedAt = now(); console.warn(`[screensaver] its app ended without a greeting (exit ${code})`); }
    });
    return state();
  }

  // The app's end: the machine and the screens back as they were; the greeting's text (kept for the orbit) and speech
  // (base64 MP3, none in do-not-disturb). The greeting switched off: none.
  async function ended() {
    back();
    undim();
    const since = run?.startedAt ?? null;
    if (run && !run.endedAt) run.endedAt = now();
    if (!options().greeting) return { text: null, audio: null };
    const reads = await Promise.allSettled(["/api/sessions", "/api/cockpit", "/api/brain/modules/onCall/overview", "/api/teams/all-chats"].map(get));
    const [sessions, cockpit, oncall, teams] = reads.map((r) => (r.status === "fulfilled" ? r.value : null));
    reads.filter((r) => r.status === "rejected").forEach((r) => console.warn(`[screensaver] the greeting goes without: ${r.reason?.message ?? r.reason}`));
    const f = facts({ since, now: now(), sessions, cockpit, oncall, teams }), opening = openingFor(f.partOfDay, random, options());
    const text = `${opening.text} ${await ask({ ...f, opening: opening.text, formal: opening.formal })}`;
    greeting = { text, at: new Date(now()).toISOString() };
    if (silent()) return { text, audio: null };
    return { text, audio: (await speak(text)).toString("base64") };
  }

  // { running, startedAt, endedAt, greeting, night } — the orbit's host asks while the one it started runs; the
  // screensaver's page reads the night hours for its colour filter.
  function state() {
    return {
      running: !!run && !run.endedAt,
      startedAt: run ? new Date(run.startedAt).toISOString() : null,
      endedAt: run?.endedAt ? new Date(run.endedAt).toISOString() : null,
      greeting,
      night: nightHours(),
    };
  }
  // settled: the power and brightness switches done (a test waits for them).
  return { start, ended, state, settled: () => powerOps };
}
