// A task the phone app does at once (assistant/phoneTasks.js), over the request it holds open and its report, and "play
// Spotify" on top of it (assistant/intentMatcher.js, integrations/spotify/phone.js).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import createChatRouter from "../../api/chat.js";
import createMobileRouter from "../../api/mobile.js";
import { askPhone } from "../../assistant/phoneTasks.js";
import "../../integrations/spotify/voice.js"; // the command loads it when it first needs it: here it would eat up the phone's wait

const app = express();
app.use(express.json());
app.use("/api", createChatRouter({ cfg: {}, phoneWaitMs: 1500 }), createMobileRouter());
const server = app.listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
after(() => server.close());
const base = `http://127.0.0.1:${server.address().port}/api`;
const wait = async (about = {}, signal) => (await fetch(`${base}/chat/proactive-wait?${new URLSearchParams({ since: new Date().toISOString(), ...about })}`, { signal })).json();
const report = async (body) => {
  const r = await fetch(`${base}/mobile/task`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const phone = { device: "Phone", tablet: "0", can: "play" }, tablet = { device: "Tablet", tablet: "1", can: "play" };
const quick = { betweenMs: 30, reportMs: 1500 };

test("the waiting phone gets the task, its report ends it", async () => {
  const waiting = wait(phone);
  await tick();
  const asked = askPhone("play", { app: "com.example.music" }, quick);
  const { fresh, task } = await waiting;
  assert.equal(fresh, false);
  assert.deepEqual({ kind: task.kind, app: task.app }, { kind: "play", app: "com.example.music" });
  assert.deepEqual((await report({ id: task.id, ok: true })).body, { awaited: true });
  assert.deepEqual(await asked, { device: "Phone" });
  assert.deepEqual((await report({ id: task.id, ok: true })).body, { awaited: false });
  assert.equal((await report({ id: task.id })).status, 400);
});

test("no phone, an app that knows no tasks, a phone that hung up: NO_PHONE", async () => {
  await assert.rejects(askPhone("play", {}, quick), { code: "NO_PHONE" });
  const old = wait(); // an app of before says nothing about itself
  await tick();
  await assert.rejects(askPhone("play", {}, quick), { code: "NO_PHONE" });
  assert.deepEqual(await old, { fresh: false });
  const gone = new AbortController(), left = wait(phone, gone.signal).catch(() => {});
  await tick();
  gone.abort();
  await left;
  await tick();
  await assert.rejects(askPhone("play", {}, quick), { code: "NO_PHONE" });
});

test("no report in time, and a report of a failure in the phone's own words", async () => {
  const silent = wait(phone);
  await tick();
  await assert.rejects(askPhone("play", {}, { ...quick, reportMs: 40 }), { code: "PHONE_SILENT" });
  await silent;
  const waiting = wait(phone);
  await tick();
  const asked = assert.rejects(askPhone("play", {}, quick), { code: "PHONE_FAILED", message: "no music was heard" });
  await report({ id: (await waiting).task.id, ok: false, error: "no music was heard" });
  await asked;
});

test("the phone before the tablet, unless the tablet is named", async () => {
  const onPhone = wait(phone);
  await tick();
  const onTablet = wait(tablet);
  await tick();
  const first = askPhone("play", {}, quick);
  await report({ id: (await onPhone).task.id, ok: true });
  assert.equal((await first).device, "Phone");
  const again = wait(phone);
  await tick();
  const second = askPhone("play", {}, { ...quick, device: "Tablet" });
  await report({ id: (await onTablet).task.id, ok: true });
  assert.equal((await second).device, "Tablet");
  assert.deepEqual(await again, { fresh: false });
});

test("a phone between two requests gets the task with its next one; a newer request stands for the one before", async () => {
  const asked = askPhone("play", {}, { betweenMs: 250, reportMs: 1500 });
  await tick();
  const waiting = wait(phone);
  await report({ id: (await waiting).task.id, ok: true });
  assert.equal((await asked).device, "Phone");
  const old = wait(phone); // its network is gone, the server does not know yet
  await tick();
  const fresh = wait(phone);
  await tick();
  const next = askPhone("play", {}, quick);
  await report({ id: (await fresh).task.id, ok: true });
  await next;
  assert.deepEqual(await old, { fresh: false });
});

test("\"play Spotify\" in its spoken forms starts it on the phone without a word aloud; a phone out of reach is said", async () => {
  const { matchIntent } = await import("../../assistant/intentMatcher.js");
  const on = { active: (id) => id === "spotify" };
  for (const said of ["Spiel Spotify.", "Spiele mal bitte Spotify", "Starte Spotify!", "Spotify an", "Mach Spotify an", "Spiel Musik auf Spotify", "Play Spotify", "please play some music on Spotify"]) {
    const waiting = wait(phone);
    await tick();
    const asked = matchIntent(said, on);
    const { task } = await waiting;
    assert.equal(task?.app, "com.spotify.music", said);
    await report({ id: task.id, ok: true });
    const { matched, silent, toolsUsed } = await asked;
    assert.deepEqual({ matched, silent, toolsUsed }, { matched: true, silent: true, toolsUsed: ["startSpotifyOnPhone"] }, said);
  }
  for (const said of ["Spiel Queen auf Spotify", "Was ist Spotify?"]) assert.equal((await matchIntent(said, on)).matched, false, said);
  assert.equal((await matchIntent("Spiel Spotify", { active: () => false })).matched, false);
  const { matched, silent, reply } = await matchIntent("Spiel Spotify", on);
  assert.ok(matched && !silent && reply);
});

test("the player's buttons by voice reach the phone while no account is connected", async () => {
  const { matchIntent } = await import("../../assistant/intentMatcher.js");
  const { musicUsed, resetMusicForTests } = await import("../../integrations/spotify/voice.js");
  const on = { active: (id) => id === "spotify" }, all = { ...phone, can: "play,pause,next,previous" };
  const keys = {
    pause: ["Pause.", "Musik aus", "Spotify Stopp!", "Musik stopp", "Stopp die Musik", "Mach mal bitte die Musik aus", "Spotify pausieren", "Halt die Musik an", "stop the music", "Pause please"],
    play: ["Musik an", "Spiel weiter", "Musik weiter", "Mach die Musik wieder an", "resume"],
    next: ["Nächstes Lied", "Nächster Song", "Das nächste Lied bitte", "Lied überspringen", "next song"],
    previous: ["Lied zurück", "Letztes Lied", "Vorheriger Song", "ein Lied zurück", "previous track"],
  };
  for (const [key, lines] of Object.entries(keys)) for (const said of lines) {
    const waiting = wait(all);
    await tick(15);
    const asked = matchIntent(said, on);
    const { task } = await waiting;
    assert.equal(task?.kind, key, said);
    await report({ id: task.id, ok: true });
    const { matched, silent } = await asked;
    assert.deepEqual({ matched, silent }, { matched: true, silent: true }, said);
  }
  for (const said of ["Mach mal Pause mit dem Test", "Mach das Licht aus", "Wie heißt das nächste Lied?"]) assert.equal((await matchIntent(said, on)).matched, false, said);
  // Words of any talk mean the music only a while after it was steered by voice.
  resetMusicForTests();
  for (const said of ["Weiter", "Zurück."]) assert.equal((await matchIntent(said, on)).matched, false, said);
  musicUsed();
  const waiting = wait(all);
  await tick(15);
  const asked = matchIntent("Weiter", on);
  const { task } = await waiting;
  assert.equal(task.kind, "play");
  await report({ id: task.id, ok: false, error: "no music was heard" });
  const failed = await asked;
  assert.ok(failed.matched && !failed.silent && failed.reply);
});
