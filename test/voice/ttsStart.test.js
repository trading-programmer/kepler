// At start (assistant/tts.js prewarmTts) a live voice that is to be kept ready is loaded at once, not at the first of the
// checks a minute apart: until it is there, the small voice speaks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import { prewarmTts } from "../../assistant/tts.js";
import { _useLocalTtsForTests } from "../../assistant/ttsLocal.js";

test("kept ready: loaded at start; not wished: left alone", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const kept = [], before = getConfig().voice;
  t.after(() => { getConfig().voice = before; _useLocalTtsForTests(null); });
  _useLocalTtsForTests({ warm: async () => {}, keep: async (id) => { kept.push(id); } });
  getConfig().voice = { tts: { provider: "local", localVoice: "clara" } };
  prewarmTts();
  assert.deepEqual(kept, []);
  getConfig().voice.tts.keepReady = true;
  prewarmTts();
  assert.deepEqual(kept, ["clara"]);
});
