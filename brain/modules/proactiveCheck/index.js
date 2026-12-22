// Proactive brain module. Inspects recent state (git, chats, CI, mail, the atlas's code signals, the active plugins'
// signals) and asks the LLM: "Is there anything the owner genuinely needs to hear right now?" If yes — ONE short line
// in the owner's language plus a severity. The decision feeds the proactive dispatcher (separate concern), which
// routes to TTS+chat / chat-only / phone based on at-PC state and the silent toggle.

import { readRecentEvents } from "../../../git/gitActivity.js";
import {
  readRecentTeamsActivity,
  mutedChatIds,
  readRecentJenkinsAnalyses,
  recentProactiveMessages,
  readRecentGithubFailures,
  readNeedsYouMail,
  attachOffer,
} from "../../../core/db.js";
import { getConfig } from "../../../core/config.js";
import { callBrainLlm } from "../../llm.js";
import { chatModel } from "../../../core/llm.js";
import { contributions } from "../../../core/plugins.js";
import { assistantName, ownerFirstName, languageName, timezone } from "../../../core/identity.js";
import { dispatchProactiveDecision } from "../../../assistant/proactiveDispatcher.js";
import { sourceLabels } from "../../../assistant/mailCalendar.js";
import { filterJenkinsToOwnerRepos } from "../../../git/identityResolver.js";
import { formatLocalDayTime as fmtTime, formatLocalStamp } from "../../../core/localTime.js";
import { awayRule } from "../../../core/away.js";

export const configKey = "brainProactive";
// The periodic floor when the config names none: a config with only `enabled`
// ran a check every tick (60 s). Events and the morning kickoff come on top.
export const intervalSeconds = 3600;

// How a closing offer question starts, per language the message may be in.
const OFFER_QUESTIONS = {
  en: ["shall i", "should i", "do you want me to", "want me to"],
  de: ["soll ich"],
};
const OFFER_QUESTION = new RegExp(`\\s*[,;—–-]\\s*(${Object.values(OFFER_QUESTIONS).flat().join("|")})\\b[^?]*\\?\\s*$`, "i");
// A message's closing offer question cut to a statement: "… — shall I X?" or "…, shall I X?" ends at its point.
export const withoutOfferQuestion = (message) => (message == null ? message
  : String(message).replace(OFFER_QUESTION, ".").replace(/\?\s*$/, "."));

function systemPrompt() {
  const owner = ownerFirstName();
  return `You are ${assistantName()}, ${owner}'s personal assistant. In this call you look at the current state of the day and decide: is there anything ${owner} genuinely needs to know RIGHT NOW?

IMPORTANT: you have NO tools in this call. Read no files, run no commands — all the relevant data is in the user prompt below. Answer with the JSON object only — no explanation before or after.

What is worth saying?
- A red CI run that concerns ${owner} (the block is pre-filtered: their own runs or the main branches). Name the cause from the log in half a sentence. If it looks flaky or transient (timeout, network, runner), offer rerun_failed_jobs; if it looks like a real failure (compile, test assertion), name only the cause. NEVER offer to rerun deploy or release workflows.
- A mail ${owner} needs (the block is pre-filtered: read and triaged as "needs you"). In one sentence: who, what it is about, what to do, by when. Report [time-critical] ones right away, the rest only when nothing more important is pending — and never a mail an earlier proactive message already covered. If an action from the catalog fits, offer it.
- A chat message with high urgency or from an important person.
- A plugin signal that is urgent or affects ${owner}'s work now.
- Something notable that changed since the last check.
- A structural signal from the code that ${owner} CANNOT see themselves: a topic that suddenly explodes, or a new link between two areas that were separate so far (that is where incidents tend to sit). Only when it has a concrete consequence — not "topic X is active", but what stands out about it.

What NOT?
- Routine commits without drama
- Chat small talk
- Repetitions — what a recent proactive message already said
- Speculation or filler out of politeness
- CI failures that are hours old and simply persist in the background — those belong in the morning briefing, not a proactive push

When nothing is really worth mentioning, say NOTHING. Better silent than annoying.

Speak like a colleague, not an announcer. When an action from the action catalog CONCRETELY helps, offer it — then the message ends as a yes/no question ("… — shall I rerun the failed jobs?") and you attach exactly that ONE action as "offer". No "offer", no question: what is not in the catalog you cannot offer here. ${owner} answers "yes" and you do it. Offer only what makes a real difference; plain information needs no offer. Never more than one offer per message.

Format (strict JSON):
{
  "speak": true|false,
  "message": "ONE short sentence in ${languageName()}, max 25 words (with an offer: as a question)" | null,
  "severity": "low"|"med"|"high" | null,
  "sources": ["git"|"chat"|"ci"|"mail"|"plugin"|"knowledge"],
  "offer": { "action": "<name from the catalog>", "args": { ... } } | null,
  "rationale": "1 sentence: why this is worth mentioning now (or why not)"
}

If speak=false: message=null, severity=null, sources=[], offer=null.

Severity:
- "low" — nice to know, no pressure
- "med" — should reach ${owner} today
- "high" — should reach ${owner} NOW (a broken build, a blocking direct message)`;
}

function formatGit(events) {
  if (!events.length) return "(no git activity)";
  const byRepo = new Map();
  for (const e of events) {
    if (!byRepo.has(e.repo)) byRepo.set(e.repo, []);
    byRepo.get(e.repo).push(e);
  }
  const parts = [];
  for (const [repo, evs] of byRepo) {
    parts.push(`### ${repo} (${evs.length} commits)`);
    for (const e of evs.slice(0, 8)) {
      parts.push(`- ${fmtTime(e.ts)} ${e.author}: ${e.subject}`);
    }
    if (evs.length > 8) parts.push(`  ... +${evs.length - 8}`);
  }
  return parts.join("\n");
}

function formatTeams(entries) {
  if (!entries.length) return "(no chat activity)";
  const parts = [];
  for (const e of entries.slice(0, 25)) {
    const sender = e.sender ?? e.from ?? "?";
    const text = (e.message ?? e.incoming ?? e.text ?? "").slice(0, 140);
    // 'owner-replied' / 'skipped-owner-replied' = the owner answered directly in
    // the chat app, the strongest "this thread is handled" signal. Mark
    // distinctly so the proactive LLM does not nudge the owner about something
    // already replied to.
    let marker = "";
    if (e.action === "owner-replied" || e.action === "skipped-owner-replied") {
      marker = ` [${ownerFirstName()} replied directly]`;
    } else if (e.action === "sent" || e.action === "manual-reply" || e.action === "dry-run") {
      marker = " [replied]";
    }
    parts.push(`- ${fmtTime(e.ts)} ${sender}${marker}: "${text}"`);
  }
  if (entries.length > 25) parts.push(`  ... +${entries.length - 25}`);
  return parts.join("\n");
}

function formatJenkins(analyses) {
  if (!analyses.length) return "(no CI failures)";
  return analyses.slice(0, 10).map(a =>
    `- ${fmtTime(a.ts)} [${a.severity ?? "?"}] ${a.folder}/${a.jobName} #${a.buildNumber}${a.rootCause ? ` — ${a.rootCause}` : ""}`
  ).join("\n");
}

function formatPriorMessages(messages) {
  if (!messages.length) return "(nothing said proactively yet)";
  return messages.slice(0, 8).map(m =>
    `- ${fmtTime(m.createdAt)} [${m.severity}/${m.route}] ${m.message}`
  ).join("\n");
}

// Module-level in-flight guard: the brain scheduler AND the event-trigger
// path (assistant/proactiveTriggers.js) both call evaluate() — without this
// they can overlap and produce duplicate proactive messages.
let _evalInFlight = false;

export async function evaluate({ symbol, config }) {
  if (_evalInFlight) return { outcome: "skipped-concurrent-run" };
  _evalInFlight = true;
  try {
    return await evaluateInner({ symbol, config });
  } finally {
    _evalInFlight = false;
  }
}

async function evaluateInner({ symbol, config }) {
  const hours = config?.lookbackHours ?? 24;
  const cutoff = new Date(Date.now() - hours * 3600_000).toISOString();

  const events = readRecentEvents({ hours, limit: 200 });
  const muted = mutedChatIds();
  const teamsEntries = readRecentTeamsActivity(hours).filter((e) => !muted.has(e.chatId)); // a muted chat is no nudge
  const allJenkinsAnalyses = readRecentJenkinsAnalyses(hours);
  const extraRepos = getConfig().gitActivity?.myExtraRepos ?? [];
  const jenkinsAnalyses = filterJenkinsToOwnerRepos(allJenkinsAnalyses, { extraRepos });
  const jenkinsFiltered = allJenkinsAnalyses.length - jenkinsAnalyses.length;
  const priorMessages = recentProactiveMessages(8);

  // Code signals: the only input here that nobody reported — the atlas's view of
  // what the code is doing (bursts, busy code nobody wrote about, regroupings). No LLM.
  let structureBlock = "";
  try {
    const { formatAtlasSignals } = await import("../../../assistant/atlas/index.js");
    structureBlock = formatAtlasSignals();
  } catch (e) { console.warn("[proactive] code signals unavailable:", e.message); }

  // CI: red runs relevant to the owner, the cause already pulled from the failed job's log (the GitHub plugin's sync).
  let githubBlock = "";
  let githubFailCount = 0;
  try {
    const fails = readRecentGithubFailures(cutoff, 8);
    githubFailCount = fails.length;
    githubBlock = fails.length
      ? fails.map(f => `- ${fmtTime(f.updated_at)} ${f.repo} · "${f.name}" · branch ${f.branch} · runId ${f.run_id}${f.attempt > 1 ? ` (attempt ${f.attempt})` : ""}\n  cause: ${String(f.failure_summary ?? "(not read yet)").replace(/\n/g, " / ").slice(0, 300)}`).join("\n")
      : "";
  } catch (e) { console.warn("[proactive] CI runs unavailable:", e.message); }

  // Mail: read and triaged by assistant/mailTriage.js — only what needs the owner,
  // only the last 6h (older ones belong in the briefing, not a push).
  let mailBlock = "";
  let mailCount = 0;
  try {
    const mails = readNeedsYouMail(new Date(Date.now() - 6 * 3600_000).toISOString(), 8);
    mailCount = mails.length;
    mailBlock = mails.length
      ? mails.map(m => `- ${fmtTime(m.receivedAt)} from ${m.fromAddr ?? "?"}: "${m.subject ?? "(no subject)"}" — ${m.summary ?? ""}${m.action ? ` → ${m.action}` : ""}${m.due ? ` (by ${m.due})` : ""}${m.notify ? " [time-critical]" : ""}`).join("\n")
      : "";
  } catch (e) { console.warn("[proactive] mail unavailable:", e.message); }

  // What the active plugins report (core/pluginContext.js proactiveSignals): a plugin that fails is left out.
  const pluginSignals = [];
  for (const c of contributions("proactive")) {
    try {
      for (const sig of (await c.fn()) ?? []) if (sig?.text) pluginSignals.push({ ...sig, plugin: c.plugin });
    } catch (e) {
      console.warn(`[proactive] plugin ${c.plugin}: its signals failed, left out: ${e.message}`);
    }
  }
  const pluginBlock = pluginSignals.slice(0, 15)
    .map((s) => `- ${s.at ? `${fmtTime(s.at)} ` : ""}[${s.plugin}/${s.severity ?? "low"}] ${String(s.text).slice(0, 300)}`).join("\n");


  let colleagueCatalog = "", colleagueNote = "";
  try {
    const colleague = await import("../../../assistant/colleague.js");
    if (getConfig().colleague?.enabled !== false) {
      colleagueCatalog = colleague.actionCatalogForPrompt();
      colleagueNote = colleague.recentlyDeclinedForPrompt();
    }
  } catch (e) { console.warn("[proactive] colleague catalog unavailable:", e.message); }

  // Fast skip: nothing happened since the lookback window started AND we've
  // already produced a recent proactive message that covers this state. Saves
  // an LLM call on quiet hours.
  const totalSignals = events.length + teamsEntries.length + jenkinsAnalyses.length + githubFailCount + mailCount + pluginSignals.length;
  if (totalSignals === 0) {
    return {
      outcome: "no-signal",
      stages: [{
        name: "skip",
        reason: "no recent state",
        jenkinsFiltered,
      }],
    };
  }

  const section = (title, body) => (body ? [title, body, ""] : []);
  const userPrompt = [
    `Now: ${formatLocalStamp(new Date())} (all times below in ${timezone()})`,
    "",
    ...section("## Away", awayRule()),
    `## State of the day (last ${hours}h)`,
    "",
    "### Git",
    formatGit(events),
    "",
    ...section("### Chats", teamsEntries.length ? formatTeams(teamsEntries) : ""),
    ...section(`### CI (red runs relevant to ${ownerFirstName()} — cause from the log)`, githubBlock),
    ...section(`### Mail (${sourceLabels().mailShort}, read and triaged — needs ${ownerFirstName()}, last 6h)`, mailBlock),
    ...section("### CI failure analyses", jenkinsAnalyses.length ? formatJenkins(jenkinsAnalyses) : ""),
    ...section("### Plugin signals", pluginBlock),
    ...section("### Code signals (derived from the atlas, not reported by anyone)", structureBlock),
    `## Action catalog (what you can offer ${ownerFirstName()})`,
    colleagueCatalog || "(no actions available — no offer)",
    ...(colleagueNote ? [colleagueNote] : []),
    "",
    "## What you said proactively lately (do not repeat!)",
    formatPriorMessages(priorMessages),
    "",
    "What do you say NOW?",
  ].join("\n");

  const llmStart = Date.now();
  // maxTurns=2 absorbs the SDK's refused-tool_use crash on stricter models.
  // The prompt forbids tools explicitly so the second turn rarely fires;
  // it's purely a safety floor.
  const result = await callBrainLlm({
    caller: "brain-proactive",
    model: config?.model ?? chatModel(),
    systemInstruction: systemPrompt(),
    question: userPrompt,
    maxTurns: 2,
    disableThinking: true,
  });
  const llmDuration = Date.now() - llmStart;

  const decision = result.json;
  const stages = [{
    name: "decide",
    durationMs: result.durationMs ?? llmDuration,
    tokensIn: result.tokensIn,
    tokensOut: result.tokensOut,
    costUsd: result.costUsd,
    jenkinsFiltered,
    output: decision,
  }];

  if (!decision || typeof decision.speak !== "boolean") {
    return {
      outcome: "parse-error",
      stages,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      cacheReadTokens: result.cacheReadTokens,
      costUsd: result.costUsd,
    };
  }

  if (!decision.speak) {
    return {
      outcome: "silence",
      stages,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      cacheReadTokens: result.cacheReadTokens,
      costUsd: result.costUsd,
    };
  }

  const cleanDecision = {
    message: decision.message,
    severity: decision.severity ?? "low",
    sources: Array.isArray(decision.sources) ? decision.sources : [],
    rationale: decision.rationale ?? null,
  };

  // Dispatch right here so scheduler-tick, trigger-debouncer and morning
  // kickoff all flow through this single path. We need the full app config
  // (silentMode + tts), not just the module sub-block the scheduler passes.
  // Validate the offer BEFORE dispatch: an offer that fails validation (cap
  // reached, declined recently, unknown action) must not leave a question
  // hanging in the message — strip the question to a plain statement then.
  let offer = null;
  try {
    const { acceptableOffer } = await import("../../../assistant/colleague.js");
    offer = acceptableOffer(decision.offer);
  } catch (e) { console.warn("[proactive] offer validation failed:", e.message); }
  // No acceptable offer, none at all included: a question with nothing behind it ("…, shall I analyse it?" with offer
  // null) would leave the owner's "yes" with nothing to do.
  if (!offer) cleanDecision.message = withoutOfferQuestion(cleanDecision.message);

  let dispatchInfo = null;
  try {
    dispatchInfo = await dispatchProactiveDecision({
      decision: cleanDecision,
      triggerSource: config?._triggerSource ?? null,
      cfg: getConfig(),
    });
  } catch (e) {
    console.error("[proactive] dispatch failed:", e.message);
  }
  if (offer && dispatchInfo?.id) {
    const { offerExpiry } = await import("../../../assistant/colleague.js");
    attachOffer(dispatchInfo.id, offer, offerExpiry());
    console.log(`[colleague] offer attached to #${dispatchInfo.id}: ${offer.action} ${JSON.stringify(offer.args)}`);
  }

  stages.push({ name: "dispatch", output: dispatchInfo });

  return {
    outcome: "spoken",
    decision: cleanDecision,
    dispatch: dispatchInfo,
    stages,
    tokensIn: result.tokensIn,
    tokensOut: result.tokensOut,
    cacheReadTokens: result.cacheReadTokens,
    costUsd: result.costUsd,
  };
}
