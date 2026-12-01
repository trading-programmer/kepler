// LLM-driven playlist curator. Spotify's own /v1/recommendations endpoint
// 403s for dev-mode apps since Nov 2024, so Claude picks the tracks from
// the owner's request plus their listening data (top artists/tracks over three time
// ranges, recent plays, remembered music preferences). Every pick is then
// resolved via /v1/search and verified — right artist and title, no karaoke,
// cover, live or DJ-mix uploads (see findTrack).

import { getLatestSpotifyTaste, readRecentSpotifyListens } from "../../core/db.js";
import { dispatchChat, fastModel } from "../../core/llm.js";
import { getConfig } from "../../core/config.js";
import { ownerFirstName, assistantName, languageName } from "../../core/identity.js";
import { searchMemories } from "../../assistant/memoryStore.js";
import { findTrack, findArtistTrack } from "./search.js";

// The curators' model — playlists, the radio and the discoveries, podcasts: spotify.model, else the fast model. Not the
// main model: one that always thinks drops the "disabled" (core/llm.js), and on Opus 5.5 a radio round took 42–229 s.
// Every pick is checked on Spotify, and a title that does not exist is asked for again.
export const curatorModel = (cfg = getConfig()) => cfg.spotify?.model || fastModel(cfg);

// The curators' one call: a JSON answer, no tools, no thinking, under its own caller in Settings › Usage (without one it
// counted as the owner's chat). `chat`: a test's own (useCuratorChatForTests).
let chat = dispatchChat;
export const useCuratorChatForTests = (fn) => { chat = fn ?? dispatchChat; };
export const askCuratorModel = ({ caller, useCase, question, systemInstruction }) =>
  chat({ caller, useCase, question, systemInstruction, claudeContext: { model: curatorModel(), maxTurns: 1, disableThinking: true } });

const SEARCH_CONCURRENCY = 6;

const RANGES = [["short_term", "last 4 weeks"], ["medium_term", "last 6 months"], ["long_term", "all time"]];

export function buildTasteSummary(taste) {
  if (!taste) return "No taste snapshot available yet.";
  const p = taste.profile ?? {};
  const lines = [];
  for (const [range, label] of RANGES) {
    const artists = (p.topArtists?.[range] ?? []).slice(0, 15).map((a) => a.name);
    const tracks = (p.topTracks?.[range] ?? []).slice(0, 10).map((t) => `${t.artistName} — ${t.name}`);
    if (artists.length) lines.push(`Top artists (${label}): ${artists.join(", ")}`);
    if (tracks.length) lines.push(`Top tracks (${label}): ${tracks.join("; ")}`);
  }
  const genres = (p.genreCounts ?? []).slice(0, 15).map((g) => g.genre);
  if (genres.length) lines.push(`Favourite genres: ${genres.join(", ")}`);
  return lines.join("\n");
}

function buildRecentSummary(rows) {
  const seen = new Set();
  const items = [];
  for (const r of rows) {
    const key = `${r.artistName} — ${r.trackName}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(key);
    if (items.length >= 50) break;
  }
  return items.length ? `Recently played (newest first): ${items.join("; ")}` : "";
}

// A German reason quotes „like this" with an ASCII closing quote, which ends the JSON string, and a trailing comma
// slips in now and then: both are repaired before the parse gives up.
const closeGermanQuotes = (s) => s.replace(/„([^"„“\n]*)"/g, "„$1“");
const dropTrailingCommas = (s) => s.replace(/,\s*([\]}])/g, "$1");

export function extractJsonArray(text) {
  // Claude sometimes wraps JSON in ```json fences or prose. Grab the first
  // outer [...] block.
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf("[");
  const end = body.lastIndexOf("]");
  if (start < 0 || end < 0 || end <= start) {
    throw new Error("no JSON array in LLM response");
  }
  const raw = body.slice(start, end + 1);
  const repaired = (s) => JSON.parse(dropTrailingCommas(closeGermanQuotes(s)));
  try { return JSON.parse(raw); } catch (e) {
    try { return repaired(raw); } catch { /* the original error says where */ }
    // A reply that corrects itself — a draft array, "Let me verify and correct the list", the answer: its last array
    // (else each would cost a second call).
    const last = [...body.matchAll(/\[\s*\{/g)].at(-1)?.index;
    if (last > start) { try { return repaired(body.slice(last, end + 1)); } catch { /* the original error says where */ } }
    const at = Number(/position (\d+)/.exec(e.message)?.[1]);
    throw new Error(`the curator's reply is no valid JSON (${e.message})${Number.isFinite(at) ? ` near: ${raw.slice(Math.max(0, at - 70), at + 30)}` : ""}`);
  }
}

const FORMAT = 'Return ONLY a JSON array, no prose, no code fences: [{"artist":"…","title":"…"}, …]';
// The Media station's playlists: each track says why it is there, and the playlist gets a name.
const formatExplained = () => [
  `First line: "Name: <a short name for the playlist, at most 40 characters, in ${languageName()}>". Then ONLY a JSON array, no code fences: [{"artist":"…","title":"…","genre":"…","why":"…"}, …]`,
  "- genre: the one of their requested genres the track stands for, spelled as they wrote it (none requested: the track's genre).",
  `- why: one short sentence in ${languageName()}, at most 12 words, why it fits them — from their listening data, not a description of the song.`,
].join("\n");
const systemInstruction = (explain) => [
  `You curate Spotify playlists for ${ownerFirstName()} and know music deeply. Below, "they" is ${ownerFirstName()}.`,
  explain ? formatExplained() : FORMAT,
  "Rules:",
  "- Follow their request exactly: genre, era, language, mood, occasion, artists or songs they name. Songs they name must be in the list.",
  "- If the request gives no direction, build the playlist from what they actually listen to (listening data below). Never fall back to generic focus, ambient or chill music.",
  "- Mix about 40% tracks they already know and play (from their top tracks and recent plays) with 60% discoveries in the same lane, unless the request asks for only new music or only their favourites.",
  "- Only real, released tracks. Use the exact official title and the primary artist as listed on Spotify. No karaoke, covers, live recordings, DJ-mix or radio-show cuts unless they ask for them.",
  "- At most 2 tracks per artist, unless the request is about specific artists.",
  "- Order for flow: a strong opener, energy that builds and varies sensibly, no jarring genre jumps.",
].join("\n");

const trackLine = (t) => `${t.artistName} — ${t.name}`;

async function askCurator({ request, count, discover, existing, retry, explain, caller }) {
  const taste = getLatestSpotifyTaste();
  const recent = readRecentSpotifyListens(120);
  const owner = ownerFirstName();
  const memories = await searchMemories(`${owner}'s music taste, Spotify, playlists. ${request ?? ""}`, 6, 0.3);

  const parts = [
    `${owner}'s request: "${request || "a playlist they will enjoy right now"}"`,
    discover ? "They want recommendations: only tracks that are NOT in their top tracks or recent plays." : "",
    "Listening data:",
    buildTasteSummary(taste),
    buildRecentSummary(recent),
    memories.length ? `What ${assistantName()} remembers about their music taste:\n- ${memories.map((m) => m.content).join("\n- ")}` : "",
    existing?.length ? `Already in the playlist (don't repeat, match its spirit unless the request says otherwise): ${existing.slice(0, 100).map(trackLine).join("; ")}` : "",
    retry ? [
      "Second round — the playlist is still short.",
      `Already chosen: ${retry.have.map(trackLine).join("; ")}`,
      `Not found on Spotify under that artist (wrong artist or made-up title): ${retry.missed.map((m) => `${m.artist} — ${m.title}`).join("; ")}`,
      "Suggest only tracks you are certain exist with exactly that primary artist, nothing from either list.",
    ].join("\n") : "",
    `Return exactly ${count} items.`,
  ];

  const result = await askCuratorModel({
    caller,
    useCase: "recommender",
    question: parts.filter(Boolean).join("\n\n"),
    systemInstruction: systemInstruction(explain),
  });
  const text = result?.text ?? "";
  return { picks: extractJsonArray(text), name: explain ? /^\s*Name:\s*(.+?)\s*$/m.exec(text)?.[1]?.replace(/^["„]|["“]$/g, "").slice(0, 60) ?? null : null };
}

export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// Curate `count` tracks for a request and resolve them to verified Spotify
// tracks, in the curator's order. The curator is asked for ~40% extra picks so
// unresolved or duplicate ones don't shrink the playlist, and a pick whose
// title doesn't exist falls back to the artist's best-known track. If it is
// still short, one more round asks for the gap and names the picks that
// didn't exist. `discover` limits the picks to music the owner doesn't play yet;
// `existing` (tracks already in a playlist) is excluded and handed to the
// curator as context. `explain`: each pick with its genre and why, and a name for the playlist; `onTrack` hears each
// track as it is taken, in the curator's order; the verified picks beyond `count` come back as `spares`. `caller`: whose
// call it is in Settings › Usage. `curator`: the model's call (a test's own).
export async function recommendTracks({ request, count = 20, discover = false, existing = [], explain = false, onTrack = null, caller = "spotify-playlist", curator = askCurator } = {}) {
  const target = Math.min(50, Math.max(1, count));
  const startedAt = Date.now();

  const excluded = new Set(existing.map((t) => t.id));
  if (discover) for (const r of readRecentSpotifyListens(200)) if (r.trackId) excluded.add(r.trackId);

  const tracks = [];
  const spares = [];
  const seen = new Set();
  const perArtist = new Map();
  const take = (hit, pick) => {
    const key = `${hit.artists[0]}|${hit.name}`.toLowerCase();
    if (excluded.has(hit.id) || seen.has(hit.id) || seen.has(key)) return false;
    const track = {
      uri: hit.uri,
      id: hit.id,
      name: hit.name,
      artistName: hit.artistName,
      albumName: hit.albumName,
      albumImageUrl: hit.albumImageUrl,
      durationMs: hit.durationMs,
      suggestedAs: pick,
    };
    seen.add(hit.id);
    seen.add(key);
    if (tracks.length >= target) { spares.push(track); return false; }
    for (const a of hit.artists) perArtist.set(a.toLowerCase(), (perArtist.get(a.toLowerCase()) ?? 0) + 1);
    tracks.push(track);
    onTrack?.(track);
    return true;
  };

  const notFound = [];
  const missed = [];
  let pickCount = 0, standIns = 0, name = null;
  for (let round = 0; round < 2 && tracks.length < target; round++) {
    const asked = await curator({
      request, discover, existing, explain, caller,
      count: Math.min(70, Math.ceil((target - tracks.length) * 1.4)),
      retry: round ? { have: tracks, missed: notFound } : null,
    });
    const picks = asked.picks;
    name ??= asked.name;
    pickCount += picks.length;
    // Each pick is taken as soon as it and the ones before it are looked up: the order stays the curator's, and a
    // listener sees the playlist grow instead of waiting for the slowest search.
    const hits = new Array(picks.length);
    const roundMisses = [];
    let next = 0;
    const flush = () => {
      for (; next < picks.length && hits[next] !== undefined; next++) {
        if (hits[next]) take(hits[next], picks[next]); else roundMisses.push(picks[next]);
      }
    };
    await mapLimit(picks.map((_, i) => i), SEARCH_CONCURRENCY, async (i) => { hits[i] = (await findTrack(picks[i])) ?? null; flush(); });
    notFound.push(...roundMisses);

    // Right artist, wrong title (common in niche genres): the artist's
    // best-known track stands in, at most two per artist.
    for (const pick of roundMisses) {
      if (tracks.length >= target) { missed.push(pick); continue; }
      const hit = await findArtistTrack(pick.artist, new Set([...seen, ...excluded]));
      if (hit && (perArtist.get(hit.artists[0].toLowerCase()) ?? 0) < 2 && take(hit, pick)) standIns++;
      else missed.push(pick);
    }
  }
  console.log(`[recommender] ${pickCount} picks → ${tracks.length}/${target} tracks (${standIns} artist stand-ins), ${missed.length} dropped (${((Date.now() - startedAt) / 1000).toFixed(1)}s)`);
  return { tracks, missed, spares, name };
}
