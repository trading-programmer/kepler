// A bare "pause" (assistant/playing.js): the player that runs, the owner asked where two do.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { pausePlaying, pausedLately, resumePaused, resetPlayingForTests } from "../../assistant/playing.js";
import { musicPlays, musicUsed, resetMusicForTests } from "../../integrations/spotify/voice.js";

beforeEach(resetPlayingForTests);
const player = (key, state, done) => ({ key, label: () => key.toUpperCase(), playing: async () => { if (state instanceof Error) throw state; return state; }, pause: async () => { done.push(`pause ${key}`); }, resume: async () => { done.push(`resume ${key}`); } });

test("the one that plays is paused; two are asked about; one that cannot tell only when nothing else plays", async () => {
  for (const [tv, music, want] of [[true, false, "tv"], [false, true, "music"], [true, null, "tv"], [false, null, "music"], [null, true, "music"], [true, new Error("gone"), "tv"], [true, true, "ask"], [null, null, "ask"], [false, false, "none"]]) {
    const done = [], r = await pausePlaying({ players: [player("tv", tv, done), player("music", music, done)] });
    if (want === "ask") assert.deepEqual([r, done], [{ ask: ["TV", "MUSIC"] }, []]);
    else if (want === "none") assert.deepEqual([r, done], [{ none: true }, []]);
    else assert.deepEqual([r.paused, done], [want.toUpperCase(), [`pause ${want}`]], `${tv} ${music}`);
  }
});

test("\"go on\" is the one paused last, for an hour", async () => {
  const done = [], players = [player("tv", true, done), player("music", false, done)];
  assert.deepEqual(await resumePaused({ players }), { none: true });
  await pausePlaying({ players, now: 0 });
  assert.equal(pausedLately({ players, now: 61 * 60_000 }), null);
  assert.equal((await resumePaused({ players, now: 1000 })).resumed, "TV");
  assert.deepEqual(done, ["pause tv", "resume tv"]);
  assert.equal(pausedLately({ players, now: 1000 }), null);
});

test("the phone's Spotify says nothing: the last word by voice counts", async () => {
  resetMusicForTests();
  const phone = { connected: false, now: 1000 };
  assert.equal(await musicPlays(phone), null);
  musicUsed(1000, "play");
  assert.equal(await musicPlays(phone), true);
  musicUsed(1000, "pause");
  assert.equal(await musicPlays(phone), false);
  assert.equal(await musicPlays({ connected: true, playback: async () => ({ isPlaying: true }) }), true);
  assert.equal(await musicPlays({ connected: true, playback: async () => null }), false);
});
