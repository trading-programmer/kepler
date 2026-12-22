// Getting to know the owner (assistant/introduction.js, api/introduction.js): due once after the setup, skipped or
// done; the conversation turn by turn (the model a stub); the profile it writes, and where the prompts carry it.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { getConfig } from "../../core/config.js";
import { renderTemplate } from "../../core/identity.js";
import {
  introductionDue, ownerProfile, skipIntroduction, saveProfile, startTalk, answerTalk, finishTalk, introductionScript, _resetTalksForTests,
} from "../../assistant/introduction.js";
import createIntroductionRouter from "../../api/introduction.js";

const cfg = getConfig();
beforeEach(() => {
  delete cfg.ownerProfile;
  cfg.identity = { ...(cfg.identity ?? {}), ownerName: "Alex Morgan", assistantName: "Kepler", language: "en" };
  _resetTalksForTests();
});

test("due once after the setup: not after a skip, not with a profile; the prompts carry the profile or the default", () => {
  assert.equal(introductionDue(), true);
  assert.match(renderTemplate("{{profile}}"), /not known yet/);
  skipIntroduction();
  assert.equal(introductionDue(), false);
  assert.equal(ownerProfile(), null);
  saveProfile("## Portrait\nLikes it short.");
  assert.equal(introductionDue(), false);
  assert.equal(ownerProfile().source, "edited");
  assert.equal(renderTemplate("Profile: {{profile}}"), "Profile: ## Portrait\nLikes it short.");
  assert.throws(() => saveProfile("   "), /empty/);
});

test("the conversation: one question a turn from the model's JSON, closed by the model or at the hard end; the profile from it", async () => {
  const seen = [];
  let n = 0;
  const ask = async (system, question) => {
    seen.push({ system, question });
    n += 1;
    return `Sure. {"say": "Question ${n}?", "done": false}`;
  };
  const t = await startTalk({ ask });
  assert.equal(t.say, "Question 1?");
  assert.equal(t.done, false);
  assert.match(seen[0].system, /never one to answer with yes or no/);
  assert.match(seen[0].question, /Begin/);
  const second = await answerTalk(t.id, "I plan in the morning.", { ask });
  assert.equal(second.say, "Question 2?");
  assert.match(seen[1].question, /Alex: I plan in the morning\./);
  // On to the hard end: the 14th question closes whatever the model says.
  let last = second;
  for (let i = 0; i < 20 && !last.done; i++) last = await answerTalk(t.id, `answer ${i}`, { ask });
  assert.equal(last.done, true);
  assert.equal(last.asked, 14);

  const profile = await finishTalk(t.id, { ask: async (system, transcript) => {
    assert.match(system, /no psychological labels/);
    assert.match(transcript, /I plan in the morning/);
    return "```markdown\n## Portrait\nPlans in the morning.\n```";
  } });
  assert.equal(profile.text, "## Portrait\nPlans in the morning.");
  assert.equal(profile.source, "conversation");
  await assert.rejects(answerTalk(t.id, "more", { ask }), { status: 404 }, "the conversation ends with its profile");
});

test("nothing said yet, no profile; an empty answer is refused; the model's answer without JSON is an error", async () => {
  const t = await startTalk({ ask: async () => '{"say": "Hi?", "done": false}' });
  await assert.rejects(finishTalk(t.id, { ask: async () => "x" }), { status: 409 });
  await assert.rejects(answerTalk(t.id, "  ", { ask: async () => "x" }), { status: 400 });
  await assert.rejects(answerTalk(t.id, "hello", { ask: async () => "no json here" }), /no JSON/);
});

test("the script speaks the owner's language; the API says what is due and keeps the profile", async () => {
  cfg.identity.language = "de";
  assert.match(introductionScript().welcome[0], /Hallo Alex, ich bin Kepler/);
  assert.equal(introductionScript().tour[0].target, "#oCore");
  const wide = introductionScript().tour.find((s) => s.target === "@wide");
  assert.match(wide.text, /breiten Monitor, ab 21 zu 9/);
  assert.match(wide.textWide, /Du sitzt gerade an einem breiten Monitor/, "in the desk now: said so");
  cfg.identity.language = "en";

  const app = express().use(express.json()).use("/api", createIntroductionRouter({ ask: async () => '{"say": "How do you start your day?", "done": false}' }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api`;
  try {
    const state = await (await fetch(`${base}/introduction`)).json();
    assert.equal(state.due, true);
    assert.equal(state.script.welcome[0], "Hello Alex, I'm Kepler.");
    assert.deepEqual(Object.keys(state.voice).sort(), ["stt", "tts"]);
    const talk = await (await fetch(`${base}/introduction/talk`, { method: "POST" })).json();
    assert.equal(talk.say, "How do you start your day?");
    const saved = await (await fetch(`${base}/introduction/profile`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "## Rules\nBe brief." }) })).json();
    assert.equal(saved.profile.text, "## Rules\nBe brief.");
    await fetch(`${base}/introduction/profile`, { method: "DELETE" });
    assert.equal(ownerProfile(), null);
    assert.equal(introductionDue(), false, "deleted: not due again by itself");
  } finally {
    server.close();
  }
});

test("the introduction that comes by itself goes to one page: the first takes it, another after 30 minutes or once it is given back", async () => {
  const { claimIntroduction, releaseIntroduction } = await import("../../assistant/introduction.js");
  releaseIntroduction();
  const t0 = Date.parse("2026-11-29T15:00:00Z");
  assert.equal(claimIntroduction(t0), true);
  assert.equal(claimIntroduction(t0 + 60_000), false, "the second page meanwhile");
  assert.equal(claimIntroduction(t0 + 31 * 60_000), true, "a page closed in the middle: after 30 minutes");
  releaseIntroduction();
  assert.equal(claimIntroduction(t0 + 32 * 60_000), true, "given back");
  releaseIntroduction();
});

test("speech without an OpenAI key: offline listening and an offline voice count once they are ready", async () => {
  const { voiceReady } = await import("../../assistant/introduction.js");
  const { _useOfflineSttForTests } = await import("../../assistant/sttLocal.js");
  const { _useLocalTtsForTests } = await import("../../assistant/ttsLocal.js");
  const cfg = getConfig(), voice = cfg.voice, key = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  const tools = { sox: { ok: true } };
  try {
    cfg.voice = { tts: { provider: "local", localVoice: "mine" }, stt: { provider: "local" } };
    _useOfflineSttForTests({ problem: () => null });
    _useLocalTtsForTests({ problem: (id) => (id === "mine" ? null : "not there") });
    assert.deepEqual(await voiceReady({ tools }), { tts: true, stt: true });
    assert.deepEqual(await voiceReady({ tools: { sox: { ok: false } } }), { tts: true, stt: false }, "nothing records without SoX");
    _useOfflineSttForTests({ problem: () => "not downloaded" });
    _useLocalTtsForTests({ problem: () => "not downloaded" });
    assert.deepEqual(await voiceReady({ tools }), { tts: false, stt: false });
    cfg.voice = { tts: { provider: "openai" }, stt: { provider: "openai" } };
    assert.deepEqual(await voiceReady({ tools }), { tts: false, stt: false }, "OpenAI still needs its key");
  } finally {
    _useOfflineSttForTests(null);
    _useLocalTtsForTests(null);
    if (voice === undefined) delete cfg.voice; else cfg.voice = voice;
    if (key !== undefined) process.env.OPENAI_API_KEY = key;
  }
});
