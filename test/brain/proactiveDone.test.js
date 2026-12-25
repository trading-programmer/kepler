// A done-notice (assistant/proactiveDispatcher.js pushDone): on the phone always — one "phone" row, which the app
// notifies — and spoken at the PC as well where the voice route would speak, from that same row; silent mode and the
// mute window keep it in the chat. Work ordered from the phone is reported there alone. core/db.js is in memory under node --test; the route and the speech are stand-ins.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pushDone } from "../../assistant/proactiveDispatcher.js";
import db, { nextPendingVoiceMessage, markProactiveDispatched, retireStaleVoiceMessages, insertProactiveMessage, recentProactiveMessages } from "../../core/db.js";

const row = (id) => db.prepare("SELECT route, origin, audioPath, dispatchedAt FROM proactive_messages WHERE id = ?").get(id);
const notice = (cfg = {}) => ({ message: "“KQL retry” is done.", triggerSource: "operator", sources: ["operator"], cfg });
const never = async () => { throw new Error("not asked"); };

test("at the PC with the voice on: one phone row, spoken too — the companion claims its audio once", async () => {
  const spoken = [];
  const r = await pushDone(notice(), { route: async () => "voice", voice: async ({ id, message }) => { spoken.push(message); return `C:/audio/${id}.mp3`; } });
  assert.deepEqual([r.route, r.spoken], ["phone", true]);
  assert.deepEqual(spoken, ["“KQL retry” is done."]);
  assert.deepEqual(row(r.id), { route: "phone", origin: "pc", audioPath: `C:/audio/${r.id}.mp3`, dispatchedAt: null });
  assert.equal(nextPendingVoiceMessage().id, r.id);
  markProactiveDispatched(r.id); // as /api/voice/proactive/next does
  assert.equal(nextPendingVoiceMessage(), null);
  assert.equal(row(r.id).route, "phone", "the phone still shows it");
});

test("ordered from the phone: the phone row alone, silent at the PC even where the voice would speak; the app learns to read it aloud", async () => {
  const r = await pushDone({ ...notice(), origin: "phone" }, { route: async () => "voice", voice: never });
  assert.deepEqual([r.route, r.spoken], ["phone", false]);
  const { dispatchedAt, ...kept } = row(r.id);
  assert.deepEqual(kept, { route: "phone", origin: "phone", audioPath: null });
  assert.ok(dispatchedAt);
  assert.equal(nextPendingVoiceMessage(), null, "nothing for the companion to claim");
  assert.deepEqual([recentProactiveMessages(1)[0].origin, recentProactiveMessages(1)[0].place], ["phone", null]);
  await pushDone({ ...notice(), origin: "phone", place: "plugin:voice-studio:studio" }, { route: never, voice: never });
  assert.equal(recentProactiveMessages(1)[0].place, "plugin:voice-studio:studio", "what a tap on it opens");
  const quiet = await pushDone({ ...notice({ silentMode: true }), origin: "phone" }, { route: never, voice: never });
  assert.equal(row(quiet.id).route, "chat", "silent mode holds there too");
});

test("away from the PC, the voice off or in a meeting: the phone row alone, nothing spoken", async () => {
  for (const where of ["phone", "chat"]) {
    const r = await pushDone(notice(), { route: async () => where, voice: never });
    assert.deepEqual([r.route, r.spoken], ["phone", false]);
    assert.equal(row(r.id).route, "phone");
    assert.ok(row(r.id).dispatchedAt);
  }
});

test("silent mode keeps it in the chat, unspoken; speech that fails leaves the phone row", async () => {
  const quiet = await pushDone(notice({ silentMode: true }), { route: never, voice: never });
  assert.deepEqual([quiet.route, row(quiet.id).route], ["chat", "chat"]);
  const failed = await pushDone(notice(), { route: async () => "voice", voice: async () => { throw new Error("no TTS key"); } });
  assert.deepEqual([failed.route, failed.spoken, failed.error], ["phone", false, "no TTS key"]);
  assert.ok(row(failed.id).dispatchedAt);
  assert.equal(nextPendingVoiceMessage(), null);
});

test("a spoken notice too old to say is retired with its route kept; a voice row goes to the chat as before", async () => {
  const done = await pushDone(notice(), { route: async () => "voice", voice: async ({ id }) => `C:/audio/${id}.mp3` });
  const voice = insertProactiveMessage({ severity: "high", triggerSource: "test", message: "spoken only", route: "voice", sources: [], audioPath: "C:/audio/v.mp3" });
  const old = new Date(Date.now() - 60 * 60_000).toISOString();
  db.prepare("UPDATE proactive_messages SET createdAt = ? WHERE id IN (?, ?)").run(old, done.id, voice);
  assert.deepEqual(retireStaleVoiceMessages().map((x) => x.id).sort(), [done.id, voice].sort());
  assert.equal(row(done.id).route, "phone");
  assert.equal(row(voice).route, "chat");
  assert.ok(row(done.id).dispatchedAt && row(voice).dispatchedAt);
});
