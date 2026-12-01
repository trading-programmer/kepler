// The curators' calls (integrations/spotify): the radio, the discoveries, the playlists and the drafts each under a
// caller of their own in Settings › Usage, on the fast model without thinking unless spotify.model names another; what
// the owner's click starts stays the owner's. The model is stubbed; core/db.js is in memory under node --test, with no
// taste, so no batch reaches Deezer or Spotify.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import { byOwner } from "../../assistant/claudeReserve.js";
import { askCuratorModel, curatorModel, recommendTracks, useCuratorChatForTests } from "../../integrations/spotify/recommender.js";
import { discover } from "../../integrations/spotify/discover.js";
import { startDraft, resetDraftsForTests } from "../../integrations/spotify/drafts.js";

const cfg = getConfig();
const kept = { model: cfg.model, fastModel: cfg.fastModel, spotify: cfg.spotify };
cfg.model = "main-model";
cfg.fastModel = "fast-model";
after(() => { Object.assign(cfg, kept); useCuratorChatForTests(null); resetDraftsForTests(); });

test("the curator runs on the fast model; spotify.model names another", () => {
  assert.equal(curatorModel(), "fast-model");
  cfg.spotify = { ...kept.spotify, model: "music-model" };
  try { assert.equal(curatorModel(), "music-model"); } finally { cfg.spotify = kept.spotify; }
  assert.equal(curatorModel(), "fast-model");
});

test("a curator's call: its caller, the fast model, one turn, no thinking", async () => {
  const seen = [];
  useCuratorChatForTests(async (p) => { seen.push(p); return { text: "[]" }; });
  try {
    await askCuratorModel({ caller: "spotify-radio", useCase: "recommender", question: "Q", systemInstruction: "S" });
  } finally { useCuratorChatForTests(null); }
  assert.deepEqual(seen, [{ caller: "spotify-radio", useCase: "recommender", question: "Q", systemInstruction: "S",
    claudeContext: { model: "fast-model", maxTurns: 1, disableThinking: true } }]);
});

test("the radio's picks are spotify-radio, more on request spotify-discover", async () => {
  const seen = [];
  useCuratorChatForTests(async (p) => { seen.push([p.caller, p.claudeContext.model, p.claudeContext.disableThinking]); return { text: "[]" }; });
  try {
    // Nothing comes back: three rounds asked, then the batch gives up.
    await assert.rejects(discover({ kind: "radio", count: 3 }), /found nothing new/);
    await assert.rejects(discover({ kind: "more", count: 3 }), /found nothing new/);
  } finally { useCuratorChatForTests(null); }
  assert.deepEqual(seen, [
    ...Array(3).fill(["spotify-radio", "fast-model", true]),
    ...Array(3).fill(["spotify-discover", "fast-model", true]),
  ]);
});

test("a playlist from chat or voice is spotify-playlist; a draft is spotify-drafts and the owner's", async () => {
  const callers = [];
  await recommendTracks({ request: "jazz", count: 1, curator: async (a) => { callers.push(a.caller); return { picks: [], name: null }; } });
  assert.deepEqual(callers, ["spotify-playlist", "spotify-playlist"], "two rounds, both under the default");

  const asked = [];
  const recommend = async (a) => { asked.push([a.caller, byOwner()]); return { tracks: [], missed: [], spares: [], name: null }; };
  startDraft({ genres: ["Jazz"], count: 5 }, { recommend });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(asked, [["spotify-drafts", true]]);
});
