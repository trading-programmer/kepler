// The owner's taste in words, for the radio's curator (integrations/spotify/discover.js). The radio's picks were rated low
// and stayed low for weeks: the curator got the ratings as a list of song names and never learnt what set the high ones
// apart from the low — what a genre the owner asks for means to the owner, which kind of version the owner rates highest.
// So a model writes from all of them what the owner loves and avoids, the sound, the voice, the tempo, the era, and the
// curator picks by that first.
// A judge that predicted each pick's rating from this profile was tried and dropped (2026-12-10): cross-validated on the
// owner's ratings, its guesses ranked them no better than chance (Spearman 0.09) — names alone do not carry the sound.

import { getMeta, setMeta, readRatedMusicRecs } from "../../core/db.js";
import { ownerFirstName } from "../../core/identity.js";
import { askCuratorModel } from "./recommender.js";

const META = "music:profile";   // { text, rated: how many ratings it was written from, at }
const REWRITE_AFTER = 5;        // new ratings before the profile is written again
export const MIN_RATED = 10;    // fewer ratings than this: no profile

export const ratedLine = (r) => `${r.rating}/10 ${r.artistName} — ${r.name}${r.batchRequest ? ` (asked for: ${r.batchRequest})` : ""}`;

const profileSystem = () => [
  `You know music deeply and write the taste profile a radio curator picks for ${ownerFirstName()} by. Below, "they" is ${ownerFirstName()}.`,
  "Their ratings of songs the radio played them (1 = turn it off, 10 = more of exactly this) are the whole truth here: read what the high ones share and what the low ones share, and where songs of one genre split, what separates them — sound, production, voice or none, tempo and energy, era, mood, how known the song is.",
  "Write it so a curator can act on it: concrete, with the songs that show it, never 'they like good music'. What the ratings do not show, leave out.",
  "Plain text, at most 250 words, three parts: Loves, Avoid, Notes (how strict they are, what the genres they ask for mean to them).",
].join("\n");

// The profile written from these ratings (newest first).
export async function writeProfile(rated, { caller = "spotify-profile" } = {}) {
  const res = await askCuratorModel({ caller, useCase: "recommender", systemInstruction: profileSystem(),
    question: `Their ratings (newest first):\n${rated.map(ratedLine).join("\n")}` });
  const text = String(res?.text ?? "").trim();
  if (!text) throw new Error("the taste profile came back empty");
  return text;
}

// The profile as it stands — written again once REWRITE_AFTER ratings came since —, null while fewer than MIN_RATED.
export async function currentProfile() {
  const rated = readRatedMusicRecs();
  if (rated.length < MIN_RATED) return null;
  const kept = JSON.parse(getMeta(META) ?? "null");
  if (kept && Math.abs(rated.length - kept.rated) < REWRITE_AFTER) return kept.text;
  const text = await writeProfile(rated);
  setMeta(META, JSON.stringify({ text, rated: rated.length, at: new Date().toISOString() }));
  console.log(`[radio] taste profile written from ${rated.length} ratings`);
  return text;
}
