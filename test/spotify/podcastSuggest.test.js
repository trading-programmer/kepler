// Shows Kepler suggests (integrations/spotify/podcastSuggest.js): the curator's picks checked on Spotify — the show of
// that name, running (an episode in the last 90 days), not one he follows, was offered or turned down —, the first four
// kept with cadence, length and newest episode; his reasons go into the next round; "Not now" lets a show come back
// after 60 days; Follow follows on Spotify too. Spotify stubbed (fetch), the curator and the knowledge net fakes.
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import db, { upsertSpotifyTokens } from "../../core/db.js";
import createSpotifyRouter from "../../api/spotify.js";
import { startRound, suggestionsView, decideSuggestion, verifyPick, resetSuggestForTests, NOT_NOW } from "../../integrations/spotify/podcastSuggest.js";
import { resetPodcastsForTests } from "../../integrations/spotify/podcasts.js";
import { useCuratorChatForTests } from "../../integrations/spotify/recommender.js";
import { byOwner } from "../../assistant/claudeReserve.js";
import { getConfig } from "../../core/config.js";

upsertSpotifyTokens({ accessToken: "a", refreshToken: "r", expiresAt: new Date(Date.now() + 3600_000).toISOString(), scope: "user-library-read user-library-modify user-read-playback-position" });

const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const show = (id, name, lang = "en") => ({ id, uri: `spotify:show:${id}`, name, publisher: `${name} Media`, languages: [lang], images: [{ url: "big" }, { url: `${id}-mid` }, { url: "small" }], total_episodes: 100, description: `${name} is a show` });
const ep = (id, n, minutes) => ({ id, uri: `spotify:episode:${id}`, name: `Episode ${id}`, release_date: day(n), duration_ms: minutes * 60_000, images: [], resume_point: { resume_position_ms: 0, fully_played: true } });
const SHOWS = {
  s1: { show: show("s1", "Hard Fork"), eps: [ep("h1", 2, 60), ep("h2", 9, 60)] },
  ls: { show: show("ls", "Latent Space"), eps: [3, 10, 17, 24, 31].map((n, i) => ep(`l${i}`, n, 70)) },
  lnp: { show: show("lnp", "Logbuch:Netzpolitik", "de"), eps: [null, ep("n0", 5, 110), ep("n1", 19, 110), ep("n2", 33, 110)] },
  acq: { show: show("acq", "Acquired"), eps: [ep("a0", 12, 180), ep("a1", 45, 180), ep("a2", 75, 180)] },
  dead: { show: show("dead", "Dead Show"), eps: [ep("d0", 200, 30)] },
  f5: { show: show("f5", "Fifth Show"), eps: [ep("f0", 1, 20), ep("f1", 2, 20)] },
  f6: { show: show("f6", "Sixth Show"), eps: [ep("g0", 1, 20)] },
};
const followed = new Set(["s1"]);
const calls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).startsWith("https://api.spotify.com/v1")) return realFetch(url, init);
  const u = new URL(String(url)), path = u.pathname.replace("/v1", ""), method = init.method ?? "GET";
  calls.push([method, `${path}${u.search}`]);
  if (path === "/me/shows" && method === "GET") return Response.json({ items: [...followed].map((id) => ({ show: SHOWS[id].show })), next: null });
  if (path === "/me/shows" && method === "PUT") { followed.add(u.searchParams.get("ids")); return new Response(null, { status: 200 }); }
  const m = /^\/shows\/(\w+)\/episodes$/.exec(path);
  if (m) return Response.json({ items: SHOWS[m[1]].eps, next: null });
  if (path === "/search") {
    const q = u.searchParams.get("q");
    const hit = Object.values(SHOWS).find((x) => x.show.name === q);
    return Response.json({ shows: { items: hit ? [null, hit.show] : [] } });
  }
  throw new Error(`no stub for ${method} ${path}`);
};
after(() => { globalThis.fetch = realFetch; });

const app = express();
app.use(express.json());
app.use("/api", createSpotifyRouter({ cfg: {} }));
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
after(() => server.close());
const base = `http://127.0.0.1:${server.address().port}/api/spotify`;

let asked = [];
const curatorOf = (names) => async (input) => { asked.push(input); return names.map((name) => ({ name, why: `Weil ${name}`, because: ["Hard Fork"] })); };
const recall = async () => [{ content: "Alex Morgan is building a home automation project." }];
const PICKS = ["Hard Fork", "Latent Space", "Dead Show", "Ghost Show", "Logbuch:Netzpolitik", "Acquired", "Fifth Show", "Sixth Show"];

beforeEach(() => { db.exec("DELETE FROM podcast_suggestions"); resetSuggestForTests(); resetPodcastsForTests(); followed.clear(); followed.add("s1"); asked = []; calls.length = 0; });

test("the first four that are on Spotify and running are kept; what he follows, dead and missing shows are not", async () => {
  await startRound({ curator: curatorOf(PICKS), recall });
  const v = suggestionsView();
  assert.deepEqual(v.shown.map((s) => s.name).sort(), ["Acquired", "Fifth Show", "Latent Space", "Logbuch:Netzpolitik"]);
  const ls = v.shown.find((s) => s.name === "Latent Space"), acq = v.shown.find((s) => s.name === "Acquired"), lnp = v.shown.find((s) => s.name === "Logbuch:Netzpolitik");
  assert.deepEqual([ls.cadence, ls.avgMinutes, ls.language, ls.sample.id, ls.imageUrl], ["weekly", 70, "en", "l0", "ls-mid"]);
  assert.deepEqual([acq.cadence, acq.avgMinutes], ["monthly", 180]);
  assert.deepEqual([lnp.cadence, lnp.language], ["every 2 weeks", "de"]);
  assert.deepEqual([ls.why, ls.because], ["Weil Latent Space", ["Hard Fork"]]);
  assert.equal(v.picking, false);
  assert.ok(v.lastRoundAt);
  const input = asked[0];
  assert.deepEqual(input.shows.map((s) => [s.name, s.played, s.of]), [["Hard Fork", 2, 2]]);
  assert.deepEqual(input.interests, ["Alex Morgan is building a home automation project."]);
});

test("his reasons go into the next round; nothing comes twice; Not now comes back after 60 days", async () => {
  // Each round its own time: two in one millisecond are one round (CI on a fast macOS runner, 2026-12-13).
  const t0 = Date.now();
  await startRound({ curator: curatorOf(PICKS), recall, now: t0 });
  const by = (name) => suggestionsView().shown.find((s) => s.name === name);
  await decideSuggestion(by("Latent Space").id, { action: "decline", reason: "Too long" });
  await decideSuggestion(by("Fifth Show").id, { action: "decline", reason: NOT_NOW });
  await startRound({ curator: curatorOf(PICKS), recall, now: t0 + 1000 });
  const second = asked[1];
  assert.deepEqual(second.declined.map((s) => [s.name, s.reason]).sort(), [["Fifth Show", NOT_NOW], ["Latent Space", "Too long"]]);
  assert.deepEqual(second.suggested.map((s) => s.name).sort(), ["Acquired", "Logbuch:Netzpolitik"]);
  assert.deepEqual(suggestionsView().shown.map((s) => s.name), ["Sixth Show", "Acquired", "Logbuch:Netzpolitik"], "the new round holds only Sixth; the last two rounds show");
  db.prepare("UPDATE podcast_suggestions SET decidedAt = ? WHERE name = 'Fifth Show'").run(new Date(Date.now() - 70 * 86_400_000).toISOString());
  await startRound({ curator: curatorOf(PICKS), recall, now: t0 + 2000 });
  assert.deepEqual(suggestionsView().shown.filter((s) => s.status === "open").map((s) => s.name), ["Fifth Show", "Sixth Show"], "Not now, 70 days on: back");
  assert.deepEqual(suggestionsView().declined.map((d) => d.name), ["Fifth Show", "Latent Space"]);
});

test("Follow follows on Spotify and keeps the card as followed; a round under way refuses a second", async () => {
  await startRound({ curator: curatorOf(PICKS), recall });
  const acq = suggestionsView().shown.find((s) => s.name === "Acquired");
  const r = await (await realFetch(`${base}/podcasts/suggestions/${acq.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "follow" }) })).json();
  assert.ok(calls.some(([m, p]) => m === "PUT" && p === "/me/shows?ids=acq"));
  assert.equal(r.shown.find((s) => s.name === "Acquired").status, "followed");
  let release;
  const slow = (input) => new Promise((ok) => { release = () => ok([]); });
  const first = startRound({ curator: slow, recall });
  assert.throws(() => startRound({ curator: slow, recall }), (e) => e.status === 409);
  assert.equal(suggestionsView().picking, true);
  await new Promise((r) => setTimeout(r, 20));
  release();
  await first;
  assert.equal(suggestionsView().picking, false);
});

// On the main model (Opus 5.5 on one PC) the curators thought anyway and counted as the owner's chat.
test("the curator's call is spotify-podcasts on the fast model without thinking; only the owner's ask is the owner's", async () => {
  const cfg = getConfig(), kept = { model: cfg.model, fastModel: cfg.fastModel };
  Object.assign(cfg, { model: "main-model", fastModel: "fast-model" });
  const seen = [];
  useCuratorChatForTests(async (p) => { seen.push([p.caller, p.claudeContext.model, p.claudeContext.disableThinking, byOwner()]); return { text: "[]" }; });
  try {
    await startRound({ recall }, { interactive: false }); // the week's
    await startRound({ recall });                         // the owner's ask
  } finally {
    useCuratorChatForTests(null);
    Object.assign(cfg, kept);
  }
  assert.deepEqual(seen, [["spotify-podcasts", "fast-model", true, false], ["spotify-podcasts", "fast-model", true, true]]);
});

test("a name that only resembles a show finds nothing; Spotify's nulls are no shows", async () => {
  assert.equal(await verifyPick({ name: "Ghost Show" }, new Set()), null);
  assert.equal((await verifyPick({ name: "Logbuch:Netzpolitik" }, new Set())).showId, "lnp");
  assert.equal(await verifyPick({ name: "Logbuch:Netzpolitik" }, new Set(["lnp"])), null, "one to skip");
});
