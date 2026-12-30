// When an API request is worth a SLOW line (core/httpSlow.js, app.js): 1 s for Kepler's own routes, 5 s for those that
// wait on someone else — Teams (Graph) and Spotify were ~60 SLOW lines a day at 1 s (2026-12-01).
import { test } from "node:test";
import assert from "node:assert/strict";
import { slowAfterMs } from "../../core/httpSlow.js";

test("routes that wait on another service get 5 s, Kepler's own 1 s", () => {
  for (const p of ["/teams/messages", "/teams/all-chats", "/teams/attachment", "/spotify/playback", "/spotify/podcasts", "/plugins/flights/state", "/dictation", "/dictation/stop", "/sessions/wake"]) {
    assert.equal(slowAfterMs(p), 5000, p);
  }
  for (const p of ["/sessions", "/sessions/abc/messages", "/orbit/channel/x", "/state", "/brain/modules", "/teamsx", "/spotify", "/dictationx"]) {
    assert.equal(slowAfterMs(p), 1000, p);
  }
});
