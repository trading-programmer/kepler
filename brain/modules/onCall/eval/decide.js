// brain/modules/onCall/eval/decide.js — one decision on a past round's evidence, under a variant of the rules, and how
// the decisions score against the owner's answers. The investigation cannot be replayed (the tools answer with today's
// data); the decision can: alert or not, and what the alert says, on what the round found then.

import { languageName } from "../../../../core/identity.js";
import { formatLocalStamp } from "../../../../core/localTime.js";
import { parseVerdict, worthAlert } from "../rounds.js";

const BASE_RULES = `Alert only when a human should act before it hurts users more — with its most likely cause, not just the symptom.
Noise that is normal for its part of the environment is no alert. A source the investigation could not reach is no finding.
Do not raise again what an earlier round today already alerted on, unless it got worse or changed.`;

// The variants: rules added to the base, each one a common pattern behind a False alarm or an Ignore.
export const VARIANTS = {
  baseline: () => "",
  // The owner's earlier answers as experience: what they called right, a false alarm or not worth their time, and why.
  answers: (c, { history }) => {
    const past = history.filter((h) => h.answeredAt && h.answeredAt < c.at && h.id !== c.id).slice(-40);
    return past.length ? `The owner's answers to earlier alerts — learn what they count as worth their time:\n${past.map((h) =>
      `- ${h.at.slice(0, 10)}${h.verdict?.scope ? ` [${h.verdict.scope}]` : ""} ${h.verdict?.title ?? "?"} → ${h.answer}${h.reason ? `: ${h.reason.slice(0, 200)}` : ""}`).join("\n")}` : "";
  },
  // A release or stage switch the team runs explains its own transient errors.
  release: () => `A release, version switch or stage deployment that is under way explains the errors of its own window (pods
restarting, a stage switching, its configuration being imported): that is the team at work, not an incident — alert only
when it fails or hurts users beyond its window.`,
  // A level that was there before is chronic, not new.
  window: () => `Judge against the same time window on earlier workdays: a level that was there yesterday and the day before is a
chronic defect, not news — alert only on what is new or clearly worse than before. One user's or one device's behaviour
(a single account, a single customer, a test user) is no incident.`,
};
VARIANTS.all = (c, ctx) => [VARIANTS.answers(c, ctx), VARIANTS.release(), VARIANTS.window()].filter(Boolean).join("\n\n");

const tail = () => `End with exactly one fenced json block, nothing after it:
\`\`\`json
{"alert": true | false, "confidence": "low" | "medium" | "high", "scope": "the affected part (service, stage, region), or null",
 "title": "${languageName()}, at most 70 characters: what is wrong", "message": "${languageName()}, at most 250 characters: what happens since when, and the likely cause",
 "check": "${languageName()}, one short sentence: what the owner should check first"}
\`\`\``;

// draft: the round's own alert goes along, and the decision becomes a second opinion on it — whether it goes out. Without
// it the decision has to find the finding itself in up to 80k chars of evidence, and may pick another one.
export function decisionPrompt(c, variant, ctx) {
  const lines = [];
  for (const o of c.trigger.outliers ?? []) lines.push(`- signal ${o.name}${o.scope ? ` [${o.scope}]` : ""}: ${o.value}, usually ${o.usual} (threshold ${o.threshold})`);
  for (const e of c.trigger.events ?? []) lines.push(`- change (${e.signalName}): ${e.title ?? e.eventId} at ${e.at}`);
  if (c.trigger.morning) lines.push("- the morning round: anything from the last 24 hours that needs a human before the business day");
  const extra = VARIANTS[variant](c, ctx);
  const draft = ctx.draft && c.verdict?.alert ? c.verdict : null;
  const system = `You are the on-call engineer for the environment. Another engineer investigated what the watchdog saw; you get
their tool calls and what came back${draft ? ", and the alert they drafted" : " — the evidence, not their conclusion"}. ${draft
    ? "Decide whether their alert goes out to the owner: only when the evidence carries it and the rules below allow it."
    : "Decide whether the owner is alerted now."}

${BASE_RULES}${extra ? `\n\n${extra}` : ""}

${tail()}`;
  const question = `It is ${formatLocalStamp(c.at)} (${c.at}). The watcher started this round:
${lines.join("\n") || "- (no trigger recorded)"}

Earlier rounds today: ${c.earlier.length ? c.earlier.map((r) => `${r.createdAt.slice(11, 16)}Z ${r.kind}: ${r.verdict?.alert ? `alerted "${r.verdict.title}"` : "nothing"}`).join("; ") : "none"}.
${ctx.brief ? `The owner's brief — what to watch, in their words; where it disagrees with what you infer, it wins:\n${ctx.brief}\n` : ""}${c.ignores.length ? `The owner ignores these findings — never alert on them:\n${c.ignores.map((i) => `- ${i.what}`).join("\n")}\n` : ""}
${draft ? `Their draft alert (${draft.confidence} confidence${draft.scope ? `, ${draft.scope}` : ""}): ${draft.title}
${draft.message}${draft.check ? `\nFirst check: ${draft.check}` : ""}

` : ""}The evidence:
${c.evidence}`;
  return { system, question };
}

// One decision: { alert (worth an alert), verdict } — null when the answer had no verdict to read.
export function readDecision(text) {
  const v = parseVerdict(text);
  return v ? { alert: worthAlert(v), verdict: v } : null;
}

// How decisions score against the owner: right (or a notice's OK) means it should have alerted; wrong and ignore that it should not have.
// Rounds without his answer (quiet ones) count only as the alerts a variant would add.
export function score(results) {
  const s = { tp: 0, fp: 0, fn: 0, tn: 0, quietAlerts: 0, quiet: 0, undecided: 0 };
  for (const r of results) {
    if (!r.decision) { s.undecided++; continue; }
    if (!r.answer) { s.quiet++; if (r.decision.alert) s.quietAlerts++; continue; }
    if (r.answer === "other") continue;
    const should = r.answer === "right" || r.answer === "ok"; // a notice the owner took note of: worth telling them
    if (should && r.decision.alert) s.tp++;
    else if (should) s.fn++;
    else if (r.decision.alert) s.fp++;
    else s.tn++;
  }
  s.precision = s.tp + s.fp ? s.tp / (s.tp + s.fp) : null;
  s.recall = s.tp + s.fn ? s.tp / (s.tp + s.fn) : null;
  return s;
}
