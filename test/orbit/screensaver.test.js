// The orbit's screensaver (assistant/screensaver.js): one app at a time, started at the orbit's point; at its end the
// greeting — what came in while the owner was away, put in words and spoken (no speech in do-not-disturb), its text kept
// for the orbit that started it.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { getConfig } from "../../core/config.js";
import { createScreensaver, facts, openingFor, isNight, EFFICIENCY } from "../../assistant/screensaver.js";

// The laptop's power settings as the test has them (never the real ones): what is set, and every set, in order.
function fakePower(now = { overlay: "00000000-0000-0000-0000-000000000000", ac: 100, dc: 100 }) {
  const p = { now: { ...now }, sets: [], failRead: false };
  p.read = async () => { if (p.failRead) throw new Error("locked by policy"); return { ...p.now }; };
  p.set = async (v) => { p.sets.push(v); p.now = { ...v }; };
  return p;
}
const powerFileIn = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kepler-saver-")), "screensaver-power.json");
// The screens' brightness as the test has it (never the real ones).
function fakeScreens(now = [{ key: "ddc:2560x1440@-2560,0", value: 65 }, { key: "wmi:PANEL", value: 70 }]) {
  const b = { now: now.map((m) => ({ ...m })), sets: [], reads: 0, gone: [] };
  b.read = async () => { b.reads++; return b.now.map((m) => ({ ...m })); };
  b.set = async (list) => { b.sets.push(list); b.now = list.filter((m) => !b.gone.includes(m.key)).map((m) => ({ ...m })); return list.filter((m) => b.gone.includes(m.key)).map((m) => m.key); };
  return b;
}
const EVENING = Date.parse("2026-11-17T19:00:00Z"), DAY = Date.parse("2026-11-17T11:00:00Z");

const T0 = Date.parse("2026-11-17T15:00:00Z"), NOW = Date.parse("2026-11-17T15:47:00Z");
const iso = (min) => new Date(T0 + min * 60_000).toISOString();

test("the facts are what came in while the owner was away: unseen chats since, open alerts, waiting sessions, a meeting soon", () => {
  const f = facts({
    since: T0, now: NOW,
    sessions: { sessions: [{ status: "waiting", title: "Release notes" }, { status: "idle", title: "Load test" }, { status: "waiting", repo: "web-app" }] },
    cockpit: { mail: [{}, {}], today: [
      { subject: "Daily", startAt: iso(-60), isAllDay: false },
      { subject: "Absence", startAt: iso(-600), isAllDay: true },
      { subject: "Release sync", startAt: iso(90), isAllDay: false },
      { subject: "Later", startAt: iso(120), isAllDay: false },
    ] },
    oncall: { rounds: [{ alertedAt: iso(10), answeredAt: null }, { alertedAt: iso(20), answeredAt: iso(21) }, { alertedAt: iso(-10), answeredAt: null }, { alertedAt: null }] },
    teams: { chats: [
      { isGroup: false, contactName: "Priya Nair", lastTs: iso(30), lastSeenTs: iso(-5) },
      { isGroup: false, contactName: "Seen", lastTs: iso(31), lastSeenTs: iso(31) },
      { isGroup: false, contactName: "Before", lastTs: iso(-1), lastSeenTs: null },
      { isGroup: true, title: "Platform team", lastTs: iso(40), lastSeenTs: null },
      { isGroup: true, title: "Ops", lastTs: iso(41), lastSeenTs: iso(2) },
    ] },
  });
  assert.equal(f.awayMinutes, 47);
  assert.equal(f.partOfDay, "afternoon", "15:47 in the owner's timezone (UTC here)");
  assert.equal(f.localTime, "03:47 PM");
  assert.equal(facts({ since: T0, now: Date.parse("2026-11-17T19:30:00Z") }).partOfDay, "evening");
  assert.deepEqual(f.teamsDirect, ["Priya Nair"]);
  assert.equal(f.teamsGroups, 2);
  assert.equal(f.oncallAlertsOpen, 1);
  assert.deepEqual(f.sessionsWaiting, ["Release notes", "web-app"]);
  assert.equal(f.mailsWaiting, 2);
  assert.deepEqual(f.nextMeeting, { subject: "Release sync", inMinutes: 43 });
});

test("a meeting more than 3 h off is no word, and reads that failed leave their facts empty", () => {
  const f = facts({ since: T0, now: NOW, sessions: null, cockpit: { mail: [], today: [{ subject: "Tomorrow", startAt: iso(400), isAllDay: false }] }, oncall: null, teams: null });
  assert.equal(f.nextMeeting, null);
  assert.deepEqual([f.teamsDirect, f.teamsGroups, f.oncallAlertsOpen, f.sessionsWaiting], [[], 0, 0, []]);
});

const OPTIONS = { greeting: true, addressAs: "name", honorific: "", quiet: true, nightFrom: 18, nightUntil: 7 };
function saver({ silent = false, failing = [], power = fakePower(), powerFile = powerFileIn(), screens = fakeScreens(), brightnessFile = powerFileIn().replace("power", "brightness"), at = T0, options = {} } = {}) {
  let t = at;
  const launched = [], asked = [], children = [];
  const s = createScreensaver({
    base: "http://127.0.0.1:1",
    options: () => ({ ...OPTIONS, ...options }),
    now: () => t,
    launch: (o) => { launched.push(o); const c = new EventEmitter(); children.push(c); return c; },
    read: async (p) => { if (failing.includes(p)) throw new Error(`${p}: HTTP 500`); return { "/api/sessions": { sessions: [{ status: "waiting", title: "web-app" }] } }[p] ?? {}; },
    ask: async (f) => { asked.push(f); return "All quiet."; },
    random: () => 0,
    speak: async (text) => Buffer.from(`mp3:${text}`),
    silent: () => silent,
    power,
    powerFile,
    brightness: screens,
    brightnessFile,
  });
  return { s, launched, asked, children, power, powerFile, screens, brightnessFile, pass: (min) => { t += min * 60_000; } };
}

test("while it runs the machine is quiet (best power efficiency, no turbo); at its end exactly as before", async () => {
  const { s, power, powerFile } = saver({ power: fakePower({ overlay: "00000000-0000-0000-0000-000000000000", ac: 100, dc: 80 }) });
  s.start({ x: 0, y: 0 });
  await s.settled();
  assert.deepEqual(power.sets, [{ overlay: EFFICIENCY, ac: 99, dc: 80 }], "a lower maximum stays");
  assert.deepEqual(JSON.parse(fs.readFileSync(powerFile, "utf8")), { overlay: "00000000-0000-0000-0000-000000000000", ac: 100, dc: 80 });
  await s.ended();
  await s.settled();
  assert.deepEqual(power.sets.at(-1), { overlay: "00000000-0000-0000-0000-000000000000", ac: 100, dc: 80 });
  assert.equal(fs.existsSync(powerFile), false);
});

test("an app that ends without a greeting sets the machine back too; a Kepler that went down sets it back at its start", async () => {
  const a = saver();
  a.s.start({ x: 0, y: 0 });
  await a.s.settled();
  const warn = console.warn;
  console.warn = () => {};
  try { a.children[0].emit("exit", 1); } finally { console.warn = warn; }
  await a.s.settled();
  assert.deepEqual(a.power.now, { overlay: "00000000-0000-0000-0000-000000000000", ac: 100, dc: 100 });
  // Down while quiet: the next start finds the kept settings and sets them back.
  const powerFile = powerFileIn(), power = fakePower({ overlay: EFFICIENCY, ac: 99, dc: 99 });
  fs.writeFileSync(powerFile, JSON.stringify({ overlay: "00000000-0000-0000-0000-000000000000", ac: 100, dc: 100 }));
  const b = saver({ power, powerFile });
  await b.s.settled();
  assert.deepEqual(power.sets, [{ overlay: "00000000-0000-0000-0000-000000000000", ac: 100, dc: 100 }]);
  assert.equal(fs.existsSync(powerFile), false);
});

test("power settings that cannot be read (a policy) stay as they are: a warning, the screensaver runs", async () => {
  const power = fakePower(), warns = [], warn = console.warn;
  power.failRead = true;
  console.warn = (m) => warns.push(m);
  try {
    const { s, launched, powerFile } = saver({ power });
    s.start({ x: 0, y: 0 });
    await s.settled();
    assert.equal(launched.length, 1);
    assert.deepEqual(power.sets, []);
    assert.equal(fs.existsSync(powerFile), false);
    assert.ok(warns.some((w) => w.includes("locked by policy")), warns.join("\n"));
  } finally {
    console.warn = warn;
  }
});

test("one app at a time, on the orbit's display; its end speaks the greeting and keeps its text for the orbit", async () => {
  const { s, launched, asked, pass } = saver();
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(s.start({ x: 3000.4, y: 700 }).running, true);
    s.start({ x: 1, y: 1 });
    assert.deepEqual(launched, [{ base: "http://127.0.0.1:1", at: "3000,700" }], "the second start is the same run");
    pass(25);
    const r = await s.ended();
    const said = `${asked[0].opening} All quiet.`;
    assert.equal(asked[0].opening, "Good afternoon, Alex.");
    assert.equal(asked[0].formal, false);
    assert.deepEqual(r, { text: said, audio: Buffer.from(`mp3:${said}`).toString("base64") });
    assert.equal(asked[0].awayMinutes, 25);
    assert.deepEqual(asked[0].sessionsWaiting, ["web-app"]);
    const st = s.state();
    assert.equal(st.running, false);
    assert.deepEqual(st.greeting, { text: said, at: new Date(T0 + 25 * 60_000).toISOString() });
    s.start({});
    assert.equal(launched[1].at, "", "no point: the largest display");
  } finally {
    console.warn = warn;
  }
});

test("in do-not-disturb the greeting is text only; a read that fails is left out, the greeting still comes", async () => {
  const warns = [], warn = console.warn;
  console.warn = (m) => warns.push(m);
  try {
    const { s, asked } = saver({ silent: true, failing: ["/api/teams/all-chats"] });
    s.start({ x: 0, y: 0 });
    const r = await s.ended();
    assert.deepEqual(r, { text: `${asked[0].opening} All quiet.`, audio: null });
    assert.deepEqual(asked[0].teamsDirect, []);
    assert.ok(warns.some((w) => w.includes("/api/teams/all-chats")), warns.join("\n"));
  } finally {
    console.warn = warn;
  }
});

test("the greeting opens with a salutation for the time of day in the owner's language, by first name or honorific", (t) => {
  const identity = getConfig().identity, lang = identity.language;
  t.after(() => { identity.language = lang; });
  assert.deepEqual(openingFor("evening", () => 0, { addressAs: "name", honorific: "Sir" }), { text: "Good evening, Alex.", address: "Alex", formal: false });
  assert.deepEqual(openingFor("evening", () => 0, { addressAs: "honorific", honorific: "Ma'am" }), { text: "Good evening, Ma'am.", address: "Ma'am", formal: true });
  assert.equal(openingFor("evening", () => 0, { addressAs: "honorific", honorific: "" }).text, "Good evening, Alex.", "no honorific: the name");
  assert.equal(openingFor("evening", () => 0.99, { addressAs: "either", honorific: "Sir" }).formal, true);
  identity.language = "de";
  assert.equal(openingFor("morning", () => 0.99, { addressAs: "name" }).text, "Schönen guten Morgen, Alex.");
  assert.equal(openingFor("noon", () => 0, { addressAs: "name" }).text, "Mahlzeit, Alex.");
});

test("the night runs across midnight or within a day; the greeting switched off gives none", async () => {
  assert.deepEqual([22, 3, 7, 12].map((h) => isNight(h, { from: 18, until: 7 })), [true, true, false, false]);
  assert.deepEqual([0, 1, 2].map((h) => isNight(h, { from: 1, until: 2 })), [false, true, false]);
  const { s, asked } = saver({ options: { greeting: false } });
  s.start({ x: 0, y: 0 });
  assert.deepEqual(await s.ended(), { text: null, audio: null });
  assert.equal(asked.length, 0);
  assert.deepEqual(s.state().night, { from: 18, until: 7 });
});

test("quiet off: the power settings are never touched", async () => {
  const { s, power } = saver({ options: { quiet: false } });
  s.start({ x: 0, y: 0 });
  await s.ended();
  await s.settled();
  assert.deepEqual(power.sets, []);
});

test("in the evening the screens go to at most 10 % while it runs, and back to exactly what they were", async () => {
  const screens = fakeScreens([{ key: "ddc:2560x1440@-2560,0", value: 65 }, { key: "wmi:PANEL", value: 5 }]);
  const { s, brightnessFile } = saver({ at: EVENING, screens });
  s.start({ x: 0, y: 0 });
  await s.settled();
  assert.deepEqual(screens.now, [{ key: "ddc:2560x1440@-2560,0", value: 10 }, { key: "wmi:PANEL", value: 5 }], "a darker one stays");
  assert.ok(fs.existsSync(brightnessFile));
  await s.ended();
  await s.settled();
  assert.deepEqual(screens.now, [{ key: "ddc:2560x1440@-2560,0", value: 65 }, { key: "wmi:PANEL", value: 5 }]);
  assert.equal(fs.existsSync(brightnessFile), false);
});

test("by day the screens are not touched", async () => {
  const { s, screens } = saver({ at: DAY });
  s.start({ x: 0, y: 0 });
  await s.ended();
  await s.settled();
  assert.deepEqual([screens.reads, screens.sets.length], [0, 0]);
});

test("a display gone by the end is named; a Kepler that went down sets the screens back at its start", async () => {
  const warns = [], warn = console.warn;
  console.warn = (m) => warns.push(m);
  try {
    const a = saver({ at: EVENING });
    a.s.start({ x: 0, y: 0 });
    await a.s.settled();
    a.screens.gone.push("wmi:PANEL");
    a.children[0].emit("exit", 0);
    await a.s.settled();
    assert.ok(warns.some((w) => w.includes("not there to set back: wmi:PANEL")), warns.join("\n"));
    assert.equal(fs.existsSync(a.brightnessFile), false);
    // Down while dim: the next start finds the kept brightness and sets it back.
    const screens = fakeScreens([{ key: "ddc:2560x1440@-2560,0", value: 10 }]), brightnessFile = powerFileIn().replace("power", "brightness");
    fs.writeFileSync(brightnessFile, JSON.stringify([{ key: "ddc:2560x1440@-2560,0", value: 65 }]));
    const b = saver({ screens, brightnessFile });
    await b.s.settled();
    assert.deepEqual(screens.now, [{ key: "ddc:2560x1440@-2560,0", value: 65 }]);
    assert.equal(fs.existsSync(brightnessFile), false);
  } finally {
    console.warn = warn;
  }
});
