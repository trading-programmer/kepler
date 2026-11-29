// assistant/colleague.js — the assistant as a colleague, not an announcer. An offer is one action, asked about in the
// moment:
//   1. Never into a queue: an offer expires after offerTtlMinutes; unanswered means dropped, not kept for later.
//   2. Short, the action inside the question ("Shall I re-run …?"); a yes is enough.
//   3. Only reversible, machine-bounded actions (ACTIONS).
//   4. Never twice: a declined offer is remembered for 7 days.
// And the moment is picked: no voice while the owner codes (a hot VS Code transcript), sits in a meeting, or has
// do-not-disturb on.

import { getConfig } from "../core/config.js";
import { ownerFirstName } from "../core/identity.js";
import { phrase } from "../core/i18n.js";
import {
  readPendingOffer, setOfferStatus, expireStaleOffers, countOffersSince,
  getMeta, setMeta, isOrchestratedSession,
} from "../core/db.js";

const DAY = 86_400_000;

// What the owner reads in the cockpit (and the chat model relays) after answering an offer.
const PHRASES = {
  en: {
    rerunStarted: "The failed jobs of {repo} #{runId} are running again: {url}",
    noOffer: "No offer is open any more: it expired or was answered.",
    declined: "Offer dropped{note}. I won't offer it again for 7 days.",
    gone: "The offered action no longer exists.",
    failed: "That did not work: {error}",
  },
  de: {
    rerunStarted: "Die fehlgeschlagenen Jobs von {repo} #{runId} laufen neu: {url}",
    noOffer: "Es ist kein Angebot mehr offen: es ist abgelaufen oder schon beantwortet.",
    declined: "Angebot verworfen{note}. Ich biete es die nächsten 7 Tage nicht wieder an.",
    gone: "Die angebotene Aktion gibt es nicht mehr.",
    failed: "Das hat nicht geklappt: {error}",
  },
};

// ── The only things an offer can do ─────────────────────────────────
// Keep this list short and every action reversible; nothing here touches other people or production.
export const ACTIONS = {};

// Re-running the FAILED jobs of a CI run: reversible, machine-verifiable, the typical colleague move for a flaky red
// build. Deploy and release workflows are never offered: a re-run would deploy again.
ACTIONS.rerun_failed_jobs = {
  summary: "re-run only the failed jobs of a GitHub Actions run (for flaky/transient failures; NEVER for deploy/release workflows)",
  args: "{ repo: 'web-app' (or 'owner/web-app'), runId: 12345678, workflowName: '<name of the run>' }",
  validate: (a) => typeof a?.repo === "string" && /^([\w.-]+\/)?[\w.-]+$/.test(a.repo)
    && Number.isFinite(Number(a.runId)) && !/deploy|release/i.test(String(a.workflowName ?? "")),
  run: async (a) => {
    const { rerunFailedJobs } = await import("../work/github.js");
    const r = await rerunFailedJobs(a.repo, Number(a.runId));
    return phrase(PHRASES, "rerunStarted", { repo: r.repo, runId: a.runId, url: r.url });
  },
};

export function actionCatalogForPrompt() {
  return Object.entries(ACTIONS)
    .map(([name, a]) => `- ${name}: ${a.summary}. args: ${a.args}`)
    .join("\n");
}

// ── Never ask twice ──────────────────────────────────────────────────
// What was declined: the action and what it was about — a re-run's repo and run, so one declined re-run does not hold
// back every other.
export function offerKey(offer) {
  const a = offer?.args ?? {};
  const about = a.ticketKey || a.repoName || (a.repo && a.runId ? `${a.repo}#${a.runId}` : String(a.task ?? "").slice(0, 40).toLowerCase());
  return `${offer?.action}:${about}`;
}
export function wasDeclinedRecently(offer) {
  const at = getMeta(`offerDeclined:${offerKey(offer)}`);
  return !!at && Date.now() - Date.parse(at) < 7 * DAY;
}
// For the proactive prompt: an open offer means no second one now.
export function recentlyDeclinedForPrompt() {
  const pending = readPendingOffer();
  return pending ? `An offer is already open: "${pending.message}". Make NO other offer now.` : "";
}

// An offer the model proposed, checked: a clean offer, or null.
export function acceptableOffer(raw) {
  const cfg = getConfig().colleague ?? {};
  if (cfg.enabled === false || !raw || typeof raw !== "object") return null;
  if (getConfig().silentMode) return null; // do-not-disturb: a colleague doesn't ask then
  const action = ACTIONS[raw.action];
  if (!action || !action.validate(raw.args)) return null;
  const offer = { action: raw.action, args: raw.args };
  if (wasDeclinedRecently(offer)) return null;
  if (readPendingOffer()) return null; // one open offer at a time
  const since = new Date(); since.setHours(0, 0, 0, 0);
  if (countOffersSince(since.toISOString()) >= (cfg.maxOffersPerDay ?? 3)) return null;
  return offer;
}

export function offerExpiry() {
  const ttl = getConfig().colleague?.offerTtlMinutes ?? 15;
  return new Date(Date.now() + ttl * 60_000).toISOString();
}

// ── Conversation continuity ──────────────────────────────────────────
// A prompt block, so the model knows what the owner's "yes, do it" refers to.
export function pendingOfferBlock() {
  const p = readPendingOffer();
  if (!p) return "";
  const who = ownerFirstName();
  const ageMin = Math.max(0, Math.round((Date.now() - Date.parse(p.createdAt)) / 60_000));
  return `\n\n=== OPEN OFFER (you asked ${who} ${ageMin} min ago) ===\nYou said: "${p.message}"\nOffered action: ${p.offer.action} ${JSON.stringify(p.offer.args)}\nIf ${who}'s message answers this (yes / no / later / "do it"), call respondToOffer — accept=true to execute, accept=false to drop it. If the message is about something else, ignore this block.\n=== END OPEN OFFER ===`;
}

export async function respondToOffer({ accept, note }) {
  const p = readPendingOffer();
  if (!p) return phrase(PHRASES, "noOffer");
  if (!accept) {
    setOfferStatus(p.id, "declined");
    setMeta(`offerDeclined:${offerKey(p.offer)}`, new Date().toISOString());
    return phrase(PHRASES, "declined", { note: note ? ` (${note})` : "" });
  }
  const action = ACTIONS[p.offer.action];
  if (!action) { setOfferStatus(p.id, "failed"); return phrase(PHRASES, "gone"); }
  try {
    const result = await action.run(p.offer.args);
    setOfferStatus(p.id, "accepted");
    return result;
  } catch (e) {
    setOfferStatus(p.id, "failed");
    return phrase(PHRASES, "failed", { error: e.message });
  }
}

// ── Picking the moment ───────────────────────────────────────────────
// True while the owner is working in a VS Code Claude session (its transcript changed in the last 2 min) — not counting
// the assistant's own orchestrated runs, which write transcripts too.
export async function isInFlow() {
  try {
    const { listVsSessions } = await import("../sessions/store.js");
    return listVsSessions({ limit: 6, idleMinutes: 2 })
      .some((s) => s.active && !isOrchestratedSession(s.sessionId));
  } catch { return false; }
}

export function colleagueTick() {
  expireStaleOffers();
}
