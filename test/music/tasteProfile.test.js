// The radio's taste profile (integrations/spotify/tasteProfile.js): written from the owner's ratings, and again only once
// enough new ones came. The model is stubbed; core/db.js is in memory under node --test.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { insertMusicBatch, getMusicBatch, updateMusicRec, getMeta } from "../../core/db.js";
import { useCuratorChatForTests } from "../../integrations/spotify/recommender.js";
import { currentProfile, MIN_RATED } from "../../integrations/spotify/tasteProfile.js";
import { discover } from "../../integrations/spotify/discover.js";

after(() => useCuratorChatForTests(null));

let n = 0;
const rate = (ratings) => {
  const batch = getMusicBatch(insertMusicBatch({ kind: "radio", request: "genres Jazz",
    recs: ratings.map(() => { const id = `t${++n}`; return { trackId: id, uri: `spotify:track:${id}`, name: `Song ${id}`, artistName: `Artist ${id}` }; }) }));
  batch.recs.forEach((r, i) => updateMusicRec(r.id, { rating: ratings[i] }));
  return batch;
};

test("the profile waits for enough ratings, is written once, and again only after five new ones", async () => {
  const asked = [];
  useCuratorChatForTests(async (p) => { asked.push(p); return { text: `Loves: brushed drums (${asked.length})` }; });

  rate(Array(MIN_RATED - 1).fill(3));
  assert.equal(await currentProfile(), null, "too few ratings: no profile, no judge");
  assert.equal(asked.length, 0);

  rate([9]);
  assert.equal(await currentProfile(), "Loves: brushed drums (1)");
  assert.equal(asked[0].caller, "spotify-profile");
  assert.match(asked[0].question, /9\/10 Artist t\d+ — Song t\d+ \(asked for: genres Jazz\)/);
  assert.equal(JSON.parse(getMeta("music:profile")).rated, MIN_RATED);

  rate([2, 2, 2, 2]);
  assert.equal(await currentProfile(), "Loves: brushed drums (1)", "four new ratings: kept");
  rate([8]);
  assert.equal(await currentProfile(), "Loves: brushed drums (2)", "the fifth: written again");
  assert.equal(asked.length, 2);
});

test("the radio's curator picks by the profile first; other batches go without it", async () => {
  const asked = [];
  useCuratorChatForTests(async (p) => { asked.push(p); return { text: p.caller === "spotify-profile" ? "Loves: brushed drums" : "[]" }; });
  rate([4, 4, 4, 4, 4]); // enough new ones: written again
  await assert.rejects(discover({ kind: "radio", count: 2 }), /found nothing new/);
  await assert.rejects(discover({ kind: "more", count: 2 }), /found nothing new/);
  const radio = asked.filter((p) => p.caller === "spotify-radio"), more = asked.filter((p) => p.caller === "spotify-discover");
  assert.equal(asked[0].caller, "spotify-profile");
  assert.match(radio[0].question, /What they love and avoid, written from their ratings — pick by this first:\nLoves: brushed drums/);
  assert.doesNotMatch(more[0].question, /What they love and avoid/);
  assert.match(radio[0].systemInstruction, /A rework of a classic by another artist/);
});
