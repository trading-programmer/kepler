// brain/modules/onCall/alert.js — an alert: a card on the deck and a notification, held back through the owner's mute
// window and silent mode; the owner's answer judges the alert and the signals behind it, and stays as experience for
// the next rounds.

import { getConfig } from "../../../core/config.js";
import { REPO_ROOT } from "../../../core/workspace.js";
import { phrase } from "../../../core/i18n.js";
import { ownerFirstName } from "../../../core/identity.js";
import { awayNow } from "../../../core/away.js";
import { createCard, bindCard, setCardHandler, dropSession } from "../../../assistant/deck.js";
import { getRound, updateRound, getSignal, updateSignal, addIgnore, readUnkeptAnswers, ANSWER_DAYS } from "./store.js";

const PHRASES = {
  en: {
    alertTitle: "Watchdog alert", noticeTitle: "Watchdog notice", alertQuestion: "Worth alerting you?", noticeQuestion: "Noted?",
    alertLead: "Watchdog", noticeLead: "Notice", check: "Check", label: "Watchdog",
    right: "Real problem", ok: "OK", wrong: "False alarm", ignore: "Ignore",
  },
  de: {
    alertTitle: "Watchdog-Alarm", noticeTitle: "Watchdog-Hinweis", alertQuestion: "War das einen Alarm wert?", noticeQuestion: "Gesehen?",
    alertLead: "Watchdog", noticeLead: "Hinweis", check: "Prüfen", label: "Watchdog",
    right: "Echtes Problem", ok: "OK", wrong: "Fehlalarm", ignore: "Ignorieren",
  },
};

// The words an answer starts with, in every language the card can be in: the owner may answer in either.
const ANSWER_WORDS = {
  en: {
    ignore: ["ignore"], for: ["for"], weeks: ["w", "wk", "wks", "week", "weeks"], days: ["d", "day", "days"],
    ok: ["ok", "okay", "seen", "noted"], wrong: ["false alarm", "wrong", "no", "noise"], right: ["real problem", "real", "right", "yes", "correct"],
  },
  de: {
    ignore: ["ignorieren", "ignorier"], for: ["für", "fuer"], weeks: ["wo", "woche", "wochen"], days: ["t", "tag", "tage"],
    ok: ["gesehen"], wrong: ["fehlalarm", "falsch", "nein"], right: ["echtes problem", "echt", "richtig", "ja", "stimmt", "korrekt"],
  },
};
const words = (key) => Object.values(ANSWER_WORDS).flatMap((w) => w[key]).sort((a, b) => b.length - a.length);
const alternatives = (key) => words(key).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
const SEP = "[\\s:,.;–-]*";
const IGNORE = new RegExp(`^(?:${alternatives("ignore")})\\b(?:${SEP}(?:${alternatives("for")})?\\s*(\\d+)\\s*(${[...words("weeks"), ...words("days")].join("|")})\\b)?${SEP}`, "iu");
const LEADS = ["ok", "wrong", "right"].map((answer) => [answer, new RegExp(`^(?:${alternatives(answer)})\\b${SEP}`, "iu")]);

// The deck entry a round's card sits on, one per round: on a shared entry a second card would replace the first, and
// answering either would drop the entry with the other still open.
export const sessionOf = (roundId) => `on-call:${roundId}`;
// An incident's card asks whether the alert was worth the owner's attention, not whether its words are true: Real problem,
// OK (seen, nothing to do — judges nothing), False alarm, or Ignore — no round alerts on it again, for good or typed with a
// time ("Ignore 3w"). A notice is a fact to know, nothing to judge: OK. The owner's own words are an answer on either.
export const options = () => ["right", "ok", "wrong", "ignore"].map((k) => phrase(PHRASES, k));
export const cardOf = (v) => (v.kind === "notice"
  ? { title: phrase(PHRASES, "noticeTitle"), question: phrase(PHRASES, "noticeQuestion"), options: [phrase(PHRASES, "ok")] }
  : { title: phrase(PHRASES, "alertTitle"), question: phrase(PHRASES, "alertQuestion"), options: options() });

export const alertText = (v) => `${phrase(PHRASES, v.kind === "notice" ? "noticeLead" : "alertLead")}${v.scope ? ` ${v.scope}` : ""}: ${v.title}\n${v.message}${v.check ? `\n${phrase(PHRASES, "check")}: ${v.check}` : ""}`;

const muted = async () => {
  const cfg = getConfig();
  const { inMuteWindow } = await import("../../../assistant/proactiveDispatcher.js");
  return !!cfg.silentMode || inMuteWindow(cfg);
};

export function showCard(round) {
  const { title, question, options: opts } = cardOf(round.verdict);
  const id = createCard({ cwd: REPO_ROOT, result: alertText(round.verdict), question, options: opts, owner: { kind: "oncall", roundId: round.id, label: phrase(PHRASES, "label"), title } });
  bindCard(id, sessionOf(round.id));
  updateRound(round.id, { cardId: id });
  return id;
}

// A card on the deck and a notification on the owner's channels (voice at the PC, the chat, the phone), unless muted:
// then it waits for the first tick after. While the owner is away from work only an incident it is sure of; anything
// else is kept for the edition of their first day back, not sent after them then.
const canWait = (v) => !!awayNow() && !(v.kind === "incident" && v.confidence === "high");
export async function deliver(round, { isMuted = muted, push = null } = {}) {
  if (canWait(round.verdict)) { updateRound(round.id, { state: "kept" }); return false; }
  if (await isMuted()) { if (round.state !== "held") updateRound(round.id, { state: "held" }); return false; }
  const cardId = showCard(round);
  const send = push ?? (async (message) => {
    const { dispatchProactiveDecision } = await import("../../../assistant/proactiveDispatcher.js");
    await dispatchProactiveDecision({ decision: { message, severity: "high", sources: ["watchdog"] }, triggerSource: "watchdog", cfg: getConfig() });
  });
  // Under node --test nothing leaves the process unless the test hands its own push.
  const { question, options: opts } = cardOf(round.verdict);
  if (!process.env.NODE_TEST_CONTEXT || push) await send(alertText(round.verdict), { id: cardId, question, options: opts });
  updateRound(round.id, { state: "alerted", alertedAt: new Date().toISOString() });
  return true;
}

// The owner's words on a card: Ignore (with a time in days or weeks), OK, False alarm, Real problem — the card's own words
// or the short forms — else words of their own.
export function readAnswer(text) {
  const t = String(text ?? "").trim();
  const ignore = IGNORE.exec(t);
  if (ignore) {
    const days = ignore[1] ? Number(ignore[1]) * (words("weeks").includes(ignore[2].toLowerCase()) ? 7 : 1) : null;
    return { answer: "ignore", days, reason: t.slice(ignore[0].length).trim() || null };
  }
  for (const [answer, re] of LEADS) {
    const m = re.exec(t);
    if (m) return { answer, reason: t.slice(m[0].length).trim() || null };
  }
  return { answer: "other", reason: t };
}

export const experienceOf = (round, answer, reason) => {
  const v = round.verdict;
  const who = ownerFirstName();
  const what = answer === "right" ? `${who}: a real problem` : answer === "wrong" ? `${who}: a false alarm` : who;
  return `Watchdog ${round.createdAt.slice(0, 10)}${v.scope ? ` (${v.scope})` : ""}: ${v.title} — ${v.message} ${what}${reason ? `: ${reason}` : ""}.`;
};

// Selection: a signal whose outlier led to a false alarm needs more to speak up, one that was right a little less (an OK
// judges nothing).
export function judgeSignals(round, answer) {
  for (const o of round.trigger.outliers ?? []) {
    const s = getSignal(o.signal);
    if (!s) continue;
    if (answer === "wrong") updateSignal(s.id, { factor: Math.min(10, s.factor * 1.5) });
    else if (answer === "right") updateSignal(s.id, { factor: Math.max(2, s.factor * 0.9) });
  }
}

// The scope a watchdog fact was written for, read from its text as experienceOf wrote it ("Watchdog <date> (<scope>): …",
// no parentheses without one). Cut to the words before any detail in parentheses, which the rounds word anew each time
// ("eu base layer (rg-base-eu)", the next day "eu, base layer (rg-base-eu-west-x1)"). null: no watchdog fact.
const scopeOfFact = (text) => {
  const m = /^Watchdog \d{4}-\d{2}-\d{2}(?: \(([^()]*))?/.exec(text);
  return m ? (m[1] ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim() : null;
};

// The newest answer on a finding holds: the earlier lesson it resembles is archived, not the answer dropped as its
// duplicate — only one of its own scope, so one region's answer never archives another's.
const rememberAnswer = async (fact, roundId) => {
  const { addMemory } = await import("../../../assistant/memoryStore.js");
  const scope = scopeOfFact(fact);
  // A verdict on a stage's state holds while the stage does: half a year, then the hygiene lets it go.
  await addMemory(fact, { kind: "oncall", context: `round ${roundId}` }, null, { source: "oncall", supersedes: (m) => m.source === "oncall" && scopeOfFact(m.content) === scope, validDays: ANSWER_DAYS });
};

// The answer as experience for the next rounds, marked kept only once it is stored: an answer whose store failed stays
// owed, and the next tick stores it (keepAnswers). A bare Ignore is no fact (every round's prompt lists the ignores), nor
// is a bare OK (it judges nothing); a reason on either is a lesson past it and is kept.
const NO_FACT_BARE = new Set(["ignore", "ok"]);
export async function keepAnswer(round, { remember = rememberAnswer } = {}) {
  if (!NO_FACT_BARE.has(round.answer) || round.reason) await remember(experienceOf(round, round.answer, round.reason), round.id);
  updateRound(round.id, { keptAt: new Date().toISOString() });
}

// The answers still owed, on every tick until their store holds; one answered within the last minute is still being
// stored (an embedding gives up after 10 s).
export async function keepAnswers(now = Date.now()) {
  for (const r of readUnkeptAnswers(new Date(now - 60_000).toISOString())) {
    try { await keepAnswer(r); } catch (e) { console.warn(`[watchdog] answer to round ${r.id} still not kept: ${e.message}`); }
  }
}

// No round alerts on the finding again, for good or for `days`; also on a round already answered (the chat's Ignore
// after an OK on the card, assistant/tools/oncall.js). Its end, or null for good.
export function ignoreRound(round, { days = null, reason = null } = {}) {
  const v = round.verdict;
  const until = days ? new Date(Date.now() + days * 86_400_000).toISOString() : null;
  addIgnore({ roundId: round.id, what: `${v.scope ? `[${v.scope}] ` : ""}${v.title} — ${v.message}`, reason, until });
  return until;
}

// The owner's words on the card, or their answer from the chat already read (assistant/tools/oncall.js: no reason read
// as a time).
export const answered = (roundId, text, opts) => answerRound(roundId, readAnswer(text), opts);
export async function answerRound(roundId, { answer, reason = null, days = null }, { remember } = {}) {
  const round = getRound(roundId);
  if (!round || round.answer) return;
  updateRound(roundId, { answer, reason, answeredAt: new Date().toISOString() });
  dropSession(sessionOf(roundId));
  judgeSignals(round, answer);
  if (answer === "ignore") ignoreRound(round, { days, reason });
  await keepAnswer(getRound(roundId), { remember });
}

setCardHandler("oncall", (owner, answer) => {
  answered(owner.roundId, answer).catch((e) => console.warn(`[watchdog] answer to round ${owner.roundId} not kept yet (the next tick tries again): ${e.message}`));
});
