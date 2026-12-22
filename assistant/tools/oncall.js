// assistant/tools/oncall.js — the watchdog's findings (brain/modules/onCall) from the chat: what it alerted, and an
// answer to one as its card gives it — OK, False alarm, Real problem, or Ignore for good or some days, with a reason. A
// preference the owner states in the chat ("I don't care about these") changes nothing unless a tool records it; these
// do. Only alerted rounds: a held one waits for the end of the mute window, unseen. Registered by the watchdog plugin
// (plugins/watchdog), so they exist only while it is active; the module loads on the first call.

import { z } from "zod";

const store = () => import("../../brain/modules/onCall/store.js");
const alert = () => import("../../brain/modules/onCall/alert.js");

// The chat's answer, the card's words, the round's answer.
const ANSWERS = {
  "ok": { words: "OK", answer: "ok" },
  "false-alarm": { words: "False alarm", answer: "wrong" },
  "real-problem": { words: "Real problem", answer: "right" },
  "ignore": { words: "Ignore", answer: "ignore" },
};
const WORDS = { ok: "OK", wrong: "False alarm", right: "Real problem", ignore: "Ignore", other: "the owner's own words" };

const minute = (iso) => `${iso.slice(0, 16).replace("T", " ")}Z`;
const day = (iso) => iso.slice(0, 10);
const finding = (r) => {
  const v = r.verdict;
  return `#${r.id} ${minute(r.alertedAt ?? r.createdAt)} ${v.kind}${v.scope ? ` [${v.scope}]` : ""}: ${v.title} — ${v.message}${v.check ? ` (check: ${v.check})` : ""}`;
};
const answerOf = (r) => `${WORDS[r.answer] ?? r.answer}${r.reason ? `: ${r.reason}` : ""}`;

export default [
  {
    name: "readOnCallFindings",
    description: "Read what the watchdog alerted the owner about: the open findings still waiting for an answer, the answered ones of the last days, and the active ignores. Use before answering one with answerOnCallFinding, and when the owner asks what the watchdog found.",
    schema: {
      days: z.number().optional().describe("How many days back (default 7)"),
    },
    jsonSchema: {
      days: { type: "number", description: "How many days back (default 7)" },
    },
    required: [],
    handler: async ({ days }) => {
      const { readRounds, activeIgnores } = await store();
      const since = new Date(Date.now() - (days ?? 7) * 86_400_000).toISOString();
      const rounds = readRounds({ state: "alerted", since, limit: 50 });
      const kept = readRounds({ state: "kept", since, limit: 50 });
      const open = rounds.filter((r) => !r.answer);
      const done = rounds.filter((r) => r.answer);
      const ignores = activeIgnores();
      return [
        `Open (${open.length}):`, ...(open.length ? open.map(finding) : ["none"]),
        `Answered (${done.length}):`, ...(done.length ? done.map((r) => `${finding(r)} → ${answerOf(r)}`) : ["none"]),
        ...(kept.length ? [`Not sent, the owner was away (${kept.length}):`, ...kept.map(finding)] : []),
        `Active ignores (${ignores.length}):`, ...(ignores.length ? ignores.map((i) => `${i.what} — ${i.until ? `until ${day(i.until)}` : "for good"}${i.reason ? `; ${i.reason}` : ""}`) : ["none"]),
      ].join("\n");
    },
    ownerOnly: true,
    dashboardOnly: false,
  },
  {
    name: "answerOnCallFinding",
    description: "Answer a watchdog finding as the owner would on its card: ok (noted, judges nothing), false-alarm (its signals need more to alert again), real-problem (they alert a little sooner), or ignore (no round alerts on it again — for good, or for `days`). The owner's reason is kept as experience for the next rounds. Use when the owner says what to do with a finding (\"don't care\", \"false alarm\", \"ignore that for two weeks\"); when it is unclear which finding or which answer, ask. On a finding already answered only an ignore can still be added.",
    schema: {
      round: z.number().describe("The finding's number (#… from readOnCallFindings)"),
      answer: z.enum(["ok", "false-alarm", "real-problem", "ignore"]).describe("The card's answer"),
      days: z.number().optional().describe("Ignore only: for how many days; omit to ignore for good"),
      reason: z.string().optional().describe("The owner's reason in a few words, if they gave one"),
    },
    jsonSchema: {
      round: { type: "number", description: "The finding's number (#… from readOnCallFindings)" },
      answer: { type: "string", enum: ["ok", "false-alarm", "real-problem", "ignore"], description: "The card's answer" },
      days: { type: "number", description: "Ignore only: for how many days; omit to ignore for good" },
      reason: { type: "string", description: "The owner's reason in a few words, if they gave one" },
    },
    required: ["round", "answer"],
    handler: async ({ round: id, answer, days, reason }) => {
      const { getRound } = await store();
      const { answerRound, ignoreRound } = await alert();
      const round = getRound(Number(id));
      if (round?.state !== "alerted") return `No watchdog finding #${id} — readOnCallFindings lists them.`;
      const chosen = ANSWERS[answer];
      if (!chosen) throw new Error(`Unknown answer "${answer}"`);
      const why = reason?.trim() || null;
      const n = chosen.answer === "ignore" && days ? Math.max(1, Math.round(days)) : null;
      const ignored = (until) => `ignored ${until ? `until ${day(until)}` : "for good"} — no round alerts on it again`;
      if (round.answer) {
        if (chosen.answer !== "ignore") return `#${round.id} is already answered (${answerOf(round)}); nothing changed. Only an ignore can still be added.`;
        return `#${round.id} was already answered (${answerOf(round)}); now ${ignored(ignoreRound(round, { days: n, reason: why }))}.`;
      }
      try {
        await answerRound(round.id, { answer: chosen.answer, reason: why, days: n });
      } catch (e) {
        // Answered, only its experience is not stored yet: the next tick stores it (alert.js keepAnswers).
        if (!getRound(round.id).answer) throw e;
      }
      const until = n ? new Date(Date.now() + n * 86_400_000).toISOString() : null;
      return `#${round.id} answered: ${chosen.words}${why ? `: ${why}` : ""}${chosen.answer === "ignore" ? `; ${ignored(until)}` : ""}. Its card is gone.`;
    },
    ownerOnly: true,
    dashboardOnly: false,
  },
];
