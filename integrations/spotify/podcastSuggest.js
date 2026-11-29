// Shows the assistant suggests: podcasts the owner would enjoy or find useful. Spotify recommends no shows to a
// dev-mode app, so the curator does: the owner's followed shows and how much of each they play, what the knowledge net
// knows of their interests and work, every show they turned down with the reason. Each pick is checked on Spotify —
// the show of that name, an episode in the last 90 days — and the first four that hold are kept (table
// podcast_suggestions) with their cadence, length and newest episode. A round a week (task podcast-suggest) and on the
// owner's ask, with their words as its focus. Suggestions wait for nobody: the last two rounds show, older open ones
// fade (and are never suggested again).

import { dispatchChat } from "../../core/llm.js";
import { ownerFirstName, assistantName, languageName } from "../../core/identity.js";
import { searchMemories } from "../../assistant/memoryStore.js";
import { forOwner } from "../../assistant/claudeReserve.js";
import { insertPodcastSuggestions, readPodcastSuggestions, getPodcastSuggestion, decidePodcastSuggestion, lastPodcastRoundAt } from "../../core/db.js";
import { spotifyFetch } from "./client.js";
import { listeningProfile, followShow, showOf, episodeOf } from "./podcasts.js";
import { extractJsonArray, curatorModel } from "./recommender.js";

export const ROUND_DAYS = 7;
export const NOT_NOW = "Not now";   // the one reason that lets a show come back, after NOT_NOW_DAYS
const NOT_NOW_DAYS = 60;
const SHOWN = 4, ASKED = 8, ALIVE_DAYS = 90, DAY_MS = 86_400_000;

const norm = (s) => String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const systemInstruction = () => [
  `You suggest podcasts to ${ownerFirstName()}: shows they would enjoy, or that would be useful to them. You know the podcast world well, in every language. Below, "they" is ${ownerFirstName()}.`,
  'Return ONLY a JSON array, no prose, no code fences: [{"name":"…","publisher":"…","why":"…","because":["…"]}, …]',
  "Rules:",
  "- Only real shows that still run and that you are sure are on Spotify, under their exact title.",
  `- why: one or two short sentences in ${languageName()}, addressed to them directly, that make the connection to what is listed below — their shows, which of them they really listen to, their interests and their work. Not a description of the show.`,
  `- because: one or two short labels in ${languageName()} of what it builds on — the name of one of their shows, or e.g. "your work on the billing service", "your interest in sleep science".`,
  "- Never a show they follow, one suggested before, or one they turned down — and read their reasons as a lesson for the others.",
  "- Spread them: some close to the shows they play most, some for their interests and work beyond them.",
  `- Return exactly ${ASKED} items, the strongest first.`,
].join("\n");

async function askCurator({ shows, interests, declined, suggested, focus }) {
  const parts = [
    focus ? `This time they ask for: "${focus}". Every suggestion must answer that.` : "",
    shows.length
      ? `Their shows (how many of the latest episodes they played or started):\n${shows.map((s) => `- ${s.name}${s.publisher ? ` — ${s.publisher}` : ""} (${s.played} of ${s.of})${s.description ? `: ${s.description.slice(0, 140)}` : ""}`).join("\n")}`
      : "They follow no show yet.",
    interests.length ? `What ${assistantName()} knows about them:\n- ${interests.map((t) => t.slice(0, 220)).join("\n- ")}` : "",
    declined.length ? `Turned down (never again; their reason):\n${declined.map((s) => `- ${s.name}${s.reason ? ` — ${s.reason}` : ""}`).join("\n")}` : "",
    suggested.length ? `Suggested before (not again): ${suggested.map((s) => s.name).join("; ")}` : "",
  ];
  const result = await dispatchChat({
    useCase: "podcast-suggest",
    question: parts.filter(Boolean).join("\n\n"),
    systemInstruction: systemInstruction(),
    claudeContext: { model: curatorModel(), maxTurns: 1, disableThinking: true },
  });
  return extractJsonArray(result?.text ?? "");
}

// A pick on Spotify: the show of that name, alive, with its cadence (the middle gap between its newest episodes), its
// usual length and its newest episode to try. null when it is not there, gone quiet, or one to skip.
export async function verifyPick(pick, skip, now = Date.now()) {
  const want = norm(pick.name);
  if (!want) return null;
  const d = await spotifyFetch(`/search?${new URLSearchParams({ q: pick.name, type: "show", limit: "5" })}`);
  const hits = (d?.shows?.items ?? []).filter(Boolean);
  const show = hits.find((s) => norm(s.name) === want) ?? hits.find((s) => { const n = norm(s.name); return n.startsWith(want) || want.startsWith(n); });
  if (!show || skip.has(show.id)) return null;
  const s = showOf(show);
  const eps = ((await spotifyFetch(`/shows/${encodeURIComponent(show.id)}/episodes?limit=6`))?.items ?? []).filter(Boolean).map((e) => episodeOf(e, s));
  const days = eps.map((e) => Date.parse(e.releaseDate)).filter(Number.isFinite).sort((a, b) => b - a);
  if (!days.length || now - days[0] > ALIVE_DAYS * DAY_MS) return null;
  const gaps = days.slice(1).map((t, i) => (days[i] - t) / DAY_MS).sort((a, b) => a - b);
  const gap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : null;
  const durations = eps.map((e) => e.durationMs).filter(Boolean);
  const newest = eps.find((e) => Date.parse(e.releaseDate) === days[0]);
  return {
    showId: show.id, name: show.name, publisher: show.publisher ?? "", imageUrl: s.imageUrl,
    language: show.languages?.[0] ?? null,
    cadence: gap == null ? null : gap <= 2 ? "daily" : gap <= 9 ? "weekly" : gap <= 17 ? "every 2 weeks" : gap <= 40 ? "monthly" : "now and then",
    avgMinutes: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length / 60_000) : null,
    latestAt: newest?.releaseDate ?? null,
    why: String(pick.why ?? "").trim(),
    because: (Array.isArray(pick.because) ? pick.because : []).map(String).filter(Boolean).slice(0, 3),
    sample: newest ? { id: newest.id, uri: newest.uri, name: newest.name, durationMs: newest.durationMs, releaseDate: newest.releaseDate } : null,
  };
}

async function round({ focus, curator, recall, now }) {
  const shows = await listeningProfile();
  const past = readPodcastSuggestions(300);
  const declined = past.filter((s) => s.status === "declined");
  const suggested = past.filter((s) => s.status !== "declined");
  // Never again: what the owner follows, what was suggested, what the owner turned down — "not now" only for a while.
  const skip = new Set([...shows.map((s) => s.id), ...suggested.map((s) => s.showId),
    ...declined.filter((s) => s.reason !== NOT_NOW || now - Date.parse(s.decidedAt) < NOT_NOW_DAYS * DAY_MS).map((s) => s.showId)]);
  const interests = (await recall()).map((m) => m.content);
  const picks = await curator({ shows, interests, declined, suggested, focus });
  const found = [];
  for (const pick of picks) {
    if (found.length >= SHOWN) break;
    if (!pick?.name) continue;
    const hit = await verifyPick(pick, skip, now).catch((e) => { console.warn(`[podcasts] "${pick.name}" not checked: ${e.message}`); return null; });
    if (hit) { found.push(hit); skip.add(hit.showId); }
  }
  insertPodcastSuggestions(new Date(now).toISOString(), focus, found);
  console.log(`[podcasts] ${picks.length} suggested, ${found.length} on Spotify and running${focus ? ` — "${focus}"` : ""}`);
  return found.length;
}

let picking = null, lastError = null;

// A round: on the owner's ask (interactive — the reserve never holds it; answered at once, it runs on) or the week's.
// `curator` and `recall` (what the knowledge net knows of the owner): a test's own.
const recallInterests = () => searchMemories(`${ownerFirstName()}'s interests, goals and projects, their work and what they want to learn`, 10, 0.3, { countRecall: false });
export function startRound({ focus = "", curator = askCurator, recall = recallInterests, now = Date.now() } = {}, { interactive = true } = {}) {
  if (picking) throw Object.assign(new Error(`${assistantName()} is already looking`), { status: 409 });
  lastError = null;
  const run = () => round({ focus: String(focus ?? "").trim().slice(0, 200), curator, recall, now });
  picking = (interactive ? forOwner(run) : run())
    .catch((e) => { lastError = e.message; console.warn(`[podcasts] the suggestions failed: ${e.message}`); })
    .finally(() => { picking = null; });
  return picking;
}

export const roundRunning = () => !!picking;
export const roundDue = (now = Date.now()) => { const last = lastPodcastRoundAt(); return !last || now - Date.parse(last) >= ROUND_DAYS * DAY_MS; };

// What the station shows: the last two rounds' open and followed ones, the ones the owner turned down, whether one runs.
export function suggestionsView() {
  const all = readPodcastSuggestions(300);
  const rounds = new Set([...new Set(all.map((s) => s.roundAt))].slice(0, 2));
  const last = lastPodcastRoundAt();
  return {
    picking: !!picking, error: lastError, lastRoundAt: last,
    nextRoundAt: last ? new Date(Date.parse(last) + ROUND_DAYS * DAY_MS).toISOString() : null,
    shown: all.filter((s) => rounds.has(s.roundAt) && s.status !== "declined"),
    declined: all.filter((s) => s.status === "declined").slice(0, 50).map(({ id, name, reason, decidedAt }) => ({ id, name, reason, decidedAt })),
  };
}

// Follow (on Spotify too) or turn down with the owner's reason.
export async function decideSuggestion(id, { action, reason = null }) {
  const s = getPodcastSuggestion(id);
  if (!s) throw Object.assign(new Error("no such suggestion"), { status: 404 });
  if (action === "follow") { await followShow(s.showId, true); decidePodcastSuggestion(id, "followed"); }
  else if (action === "decline") decidePodcastSuggestion(id, "declined", String(reason ?? "").trim().slice(0, 80) || null);
  else throw Object.assign(new Error("action: follow or decline"), { status: 400 });
  return suggestionsView();
}

export function resetSuggestForTests() { picking = null; lastError = null; }
