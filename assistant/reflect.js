import fs from 'fs';
import path from 'path';
import { readRecentEvents } from "../git/gitActivity.js";
import { insertInsight, readRecentInsightRows, readRecentTeamsActivity, readRecentJenkinsAnalyses, readRecentAckedFeedback } from "../core/db.js";
import { callBrainLlm } from "../brain/llm.js";
import { aggregateUsage } from "../core/usage.js";
import { getConfig } from "../core/config.js";
import { readPrompt } from "../core/workspace.js";
import { filterJenkinsToOwnerRepos, isOwnerCommit } from "../git/identityResolver.js";
import { fastModel } from "../core/llm.js";
import { ownerFirstName } from "../core/identity.js";
import { phrase } from "../core/i18n.js";

// The summary of a reflection that found nothing, shown to the owner.
const PHRASES = {
  en: { allQuiet: "All quiet. Nothing notable in the last {hours}h." },
  de: { allQuiet: "Alles ruhig. Nichts Auffälliges in den letzten {hours}h." },
};

const REFLECTION_JENKINS_MIN_REPEATS = 3;
const NOISE_SUBJECT_MIN_LEN = 9;
const TICKET_KEY_ONLY = /^[A-Z]+-\d+\.?$/;

function isNoiseCommit(subject) {
  const s = String(subject ?? "").trim();
  if (s.length < NOISE_SUBJECT_MIN_LEN) return true;
  if (TICKET_KEY_ONLY.test(s)) return true;
  return false;
}

const STATE_FILE = path.resolve('data/reflection.state.json');

function loadReflectionState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function saveReflectionState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

// What is new since the last reflection: the newest of each source, by instant. Counts drift as old items leave the
// window, and the day's spend moved with every reflection's own cost: six runs on two quiet days, $0.54, and the facts
// they left were noise (2026-10-25). A commit by when it was collected: one fetched late keeps its older author date.
const newest = (xs, key) => xs.reduce((max, x) => { const t = Date.parse(x[key] ?? ""); return Number.isFinite(t) && t > max ? t : max; }, 0) || null;
export function computeFingerprint(events, teamsEntries, jenkinsAnalyses) {
  return {
    lastGitAt: newest(events, "collectedAt"),
    lastTeamsAt: newest(teamsEntries, "ts"),
    lastJenkinsAt: newest(jenkinsAnalyses, "ts"),
  };
}

export function fingerprintChanged(current, previous) {
  if (!previous) return true;
  return current.lastGitAt !== previous.lastGitAt || current.lastTeamsAt !== previous.lastTeamsAt || current.lastJenkinsAt !== previous.lastJenkinsAt;
}

function loadRecentInsights(limit = 10) {
  // readRecentInsightRows returns newest-first; reflection prompt expects
  // oldest-first for "so you don't repeat yourself" context.
  return readRecentInsightRows(limit).reverse();
}

function appendInsight(insight) {
  insertInsight(insight);
}

function formatEventsForPrompt(events) {
  // Group by repo, then split the owner's own commits from colleagues' so the LLM
  // can comment on each axis separately (own progress vs. team activity).
  // Drops noise commits (single-word WIP / bare ticket keys) — they only
  // dilute the signal for the reflection LLM.
  const byRepo = new Map();
  let droppedNoise = 0;
  for (const e of events) {
    if (isNoiseCommit(e.subject)) { droppedNoise++; continue; }
    if (!byRepo.has(e.repo)) byRepo.set(e.repo, { owner: [], others: [] });
    const bucket = isOwnerCommit(e) ? byRepo.get(e.repo).owner : byRepo.get(e.repo).others;
    bucket.push(e);
  }
  const fmt = (e) => {
    const time = new Date(e.ts).toISOString().replace("T", " ").slice(0, 16);
    const stats = e.files ? ` [${e.files}f +${e.insertions}/-${e.deletions}]` : "";
    const refs = e.refs ? ` (${e.refs})` : "";
    return `- ${time} ${e.author}: ${e.subject}${stats}${refs}`;
  };
  const parts = [];
  const me = ownerFirstName();
  for (const [repo, { owner, others }] of byRepo) {
    const total = owner.length + others.length;
    if (!total) continue;
    parts.push(`### ${repo} (${total} commits — ${me}: ${owner.length}, colleagues: ${others.length})`);
    if (owner.length) {
      parts.push(`#### ${me}`);
      for (const e of owner.slice(0, 20)) parts.push(fmt(e));
      if (owner.length > 20) parts.push(`  ... +${owner.length - 20} more`);
    }
    if (others.length) {
      parts.push(`#### Colleagues`);
      for (const e of others.slice(0, 20)) parts.push(fmt(e));
      if (others.length > 20) parts.push(`  ... +${others.length - 20} more`);
    }
  }
  if (droppedNoise) parts.push(`\n_(${droppedNoise} trivial commit${droppedNoise === 1 ? "" : "s"} filtered out)_`);
  return parts.join("\n");
}

function formatTeamsForPrompt(entries) {
  if (!entries.length) return "(no chat activity in this window)";

  // Group rows by chatId so contact messages and the owner's own replies stay
  // adjacent. Without this, 'owner-replied' rows (sender 'owner') would land
  // in their own bucket and the LLM could not see that the owner has actually
  // answered the contact in question.
  const byChat = new Map();
  for (const e of entries) {
    const key = e.chatId ?? `_no_chat_${e.sender ?? "unknown"}`;
    if (!byChat.has(key)) byChat.set(key, []);
    byChat.get(key).push(e);
  }

  const parts = [];
  for (const [, msgs] of byChat) {
    // Pick a label: prefer the sender who is not the owner, so groups read as "thread with X".
    const contact = msgs.find(m => (m.sender ?? "") !== "owner")?.sender
      ?? msgs[0].sender
      ?? "Unknown";
    parts.push(`### Chat — ${contact} (${msgs.length} message${msgs.length === 1 ? "" : "s"})`);
    for (const e of msgs) {
      const time = e.ts
        ? new Date(e.ts).toISOString().replace("T", " ").slice(0, 16)
        : "??:??";
      const text = e.message ?? e.incoming ?? e.text ?? "";
      const snippet = text.length > 100 ? text.slice(0, 100) + "..." : text;
      // 'owner-replied' / 'skipped-owner-replied' = the owner answered the contact
      // directly in the chat app. Strongest possible "replied" signal —
      // the LLM must not flag the corresponding thread as unanswered.
      const isOwnerDirect = e.action === "owner-replied" || e.action === "skipped-owner-replied";
      const isKeplerReplied = e.action === "sent" || e.action === "manual-reply" || e.action === "dry-run";
      let actionLabel;
      if (isOwnerDirect) actionLabel = `${ownerFirstName()} replied directly`;
      else if (isKeplerReplied) actionLabel = `${e.action} → replied`;
      else actionLabel = e.action;
      parts.push(`- ${time} [${actionLabel}]: "${snippet}"`);
    }
  }
  return parts.join("\n");
}

function formatJenkinsAnalysesForPrompt(analyses, hours) {
  if (!analyses.length) return `(no CI failure analyses in this window)`;

  const bySeverity = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const a of analyses) {
    const sev = (a.severity ?? 'medium').toLowerCase();
    if (bySeverity[sev] !== undefined) bySeverity[sev]++;
  }

  // Count failures per pipeline to surface repeat offenders.
  const repeats = new Map();
  for (const a of analyses) {
    const key = `${a.folder}/${a.jobName}`;
    repeats.set(key, (repeats.get(key) ?? 0) + 1);
  }

  const parts = [];
  parts.push(`### CI failure analyses (last ${hours}h): ${analyses.length} failure${analyses.length === 1 ? '' : 's'}`);
  parts.push(`Severity: critical=${bySeverity.critical}, high=${bySeverity.high}, medium=${bySeverity.medium}, low=${bySeverity.low}`);

  const hotPipelines = [...repeats.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);
  if (hotPipelines.length) {
    parts.push(`Repeat offenders: ${hotPipelines.map(([k, n]) => `${k} (${n}x)`).join(', ')}`);
  }
  parts.push('');

  for (const a of analyses.slice(0, 10)) {
    const time = new Date(a.ts).toISOString().replace('T', ' ').slice(0, 16);
    const sev = a.severity ? `[${a.severity}]` : '';
    const root = a.rootCause ? ` — ${a.rootCause}` : '';
    parts.push(`- ${time} ${sev} ${a.folder}/${a.jobName} #${a.buildNumber}${root}`);
  }
  if (analyses.length > 10) parts.push(`  ... +${analyses.length - 10} more`);

  return parts.join('\n');
}

function formatBudgetForPrompt() {
  const usage = aggregateUsage();
  // Always from the full config — callers may pass the brainReflection sub-block, which has no .budget.
  const budget = getConfig().budget ?? {};
  const dailyLimit = budget.dailyUsd ?? 3;
  const weeklyLimit = dailyLimit * 7;
  const warnThreshold = budget.warnThreshold ?? 0.7;

  const dailySpend = usage.totals?.today?.costUsd ?? 0;
  const weeklySpend = usage.totals?.last7d?.costUsd ?? 0;

  const dailyPct = dailySpend / dailyLimit;
  const weeklyPct = weeklySpend / weeklyLimit;

  const warnings = [];
  if (dailyPct >= warnThreshold) {
    warnings.push(`Daily spend $${dailySpend.toFixed(2)} is ${Math.round(dailyPct * 100)}% of $${dailyLimit.toFixed(2)} limit`);
  }
  if (weeklyPct >= warnThreshold) {
    warnings.push(`Weekly spend $${weeklySpend.toFixed(2)} is ${Math.round(weeklyPct * 100)}% of $${weeklyLimit.toFixed(2)} limit`);
  }
  if (dailyPct > 1.0 && weeklyPct > 1.0) {
    warnings.push(`OVER BUDGET: both daily and weekly limits exceeded`);
  }

  const lines = [
    `### Budget Status`,
    `Daily: $${dailySpend.toFixed(2)} / $${dailyLimit.toFixed(2)} (${Math.round(dailyPct * 100)}%)`,
    `Weekly: $${weeklySpend.toFixed(2)} / $${weeklyLimit.toFixed(2)} (${Math.round(weeklyPct * 100)}%)`,
  ];
  for (const w of warnings) {
    lines.push(`⚠️ WARNING: ${w}`);
  }

  return {
    text: lines.join('\n'),
    status: { dailySpend, dailyLimit, dailyPct, weeklySpend, weeklyLimit, weeklyPct, warnings },
  };
}

function formatPreviousInsights(insights) {
  if (!insights.length) return "(no prior insights yet)";
  return insights.map(i => {
    const obsLines = (i.observations ?? []).map(o => `    - ${o.title}: ${o.detail}`).join("\n");
    return `[${i.ts}] ${i.summary}${obsLines ? "\n" + obsLines : ""}`;
  }).join("\n\n");
}

function formatOwnerCorrections(corrections) {
  if (!corrections.length) return "";
  const lines = corrections.map(c =>
    `- [insight ${c.insightTs}] "${c.summary}"\n  → ${ownerFirstName()} clarified ${c.acknowledgedAt}: ${c.feedback}`
  ).join("\n");
  return `Corrections from ${ownerFirstName()} on prior insights (treat as ground truth — do NOT re-flag these as drift/risk):
${lines}

`;
}

/**
 * Run a reflection cycle. Reads `cfg` (the brainReflection module config; for
 * compatibility also accepts the legacy top-level config with `cfg.reflection`).
 *
 * Returns either:
 *   { insight, llmMeta: { tokensIn, tokensOut, cacheReadTokens, costUsd, durationMs } }
 *   { skipped: true, reason: string }
 */
export async function runReflection(cfg) {
  // Accept both new shape (cfg = brainReflection block) and legacy shape (cfg = full config).
  const refCfg = cfg?.reflection ?? cfg ?? {};
  const hours = refCfg.lookbackHours ?? 48;

  const events = readRecentEvents({ hours, limit: 500 });
  const teamsEntries = readRecentTeamsActivity(hours);
  const allJenkinsAnalyses = readRecentJenkinsAnalyses(hours);
  const extraRepos = getConfig().gitActivity?.myExtraRepos ?? [];
  const jenkinsAnalyses = filterJenkinsToOwnerRepos(allJenkinsAnalyses, {
    extraRepos,
    minRepeats: REFLECTION_JENKINS_MIN_REPEATS,
  });
  const cutoff = new Date(Date.now() - hours * 3600_000).toISOString();
  if (events.length === 0 && teamsEntries.length === 0 && jenkinsAnalyses.length === 0) {
    return { skipped: true, reason: "no recent events" };
  }

  // Fingerprint watermark: skip LLM if data hasn't changed since last reflection.
  const fingerprint = computeFingerprint(events, teamsEntries, jenkinsAnalyses);
  const prevState = loadReflectionState();

  if (!fingerprintChanged(fingerprint, prevState?.fingerprint)) {
    console.log(`[reflect] skipped — no new activity since last reflection at ${prevState?.lastRunAt}`);
    return { skipped: true, reason: 'no new activity since last reflection' };
  }

  const prior = loadRecentInsights(5);
  const jenkinsBlock = formatJenkinsAnalysesForPrompt(jenkinsAnalyses, hours);
  const budgetInfo = formatBudgetForPrompt();
  // Pull the owner's recent corrections from the same window the LLM is reflecting on,
  // plus a small overhang so a correction made minutes ago still applies.
  const correctionsSinceIso = new Date(Date.now() - (hours + 24) * 3600_000).toISOString();
  const corrections = readRecentAckedFeedback({ sinceIso: correctionsSinceIso, limit: 10 });
  const correctionsBlock = formatOwnerCorrections(corrections);
  const prompt = `${correctionsBlock}Recent git activity (last ${hours}h, ${events.length} commits):
${formatEventsForPrompt(events)}

Recent chat communication (last ${hours}h, ${teamsEntries.length} interactions):
${formatTeamsForPrompt(teamsEntries)}

Recent CI failures (last ${hours}h, ${jenkinsAnalyses.length} analyses):
${jenkinsBlock}

Budget tracking:
${budgetInfo.text}

Previous insights (so you don't repeat yourself):
${formatPreviousInsights(prior)}

Current time: ${new Date().toISOString()}

Reflect and return the JSON object as specified.`;

  const reflectionSystem = readPrompt('reflection.md');

  const llm = await callBrainLlm({
    caller: 'brain-reflection',
    model: refCfg.model ?? fastModel(),
    systemInstruction: reflectionSystem,
    question: prompt,
    maxTurns: 2,
  });

  const parsed = llm.json;
  const text = llm.text;

  const insight = {
    ts: new Date().toISOString(),
    eventsConsidered: events.length,
    teamsConsidered: teamsEntries.length,
    jenkinsConsidered: jenkinsAnalyses.length,
    lookbackHours: hours,
    summary: parsed?.summary ?? "",
    observations: parsed?.observations ?? [],
    tone: parsed?.tone ?? "calm",
    rawText: parsed ? undefined : text.slice(0, 2000),
    budgetStatus: budgetInfo.status,
  };

  if (!insight.summary && insight.observations.length === 0 && !insight.rawText) {
    insight.summary = phrase(PHRASES, "allQuiet", { hours });

  }

  // Suppress back-to-back empty insights. Fingerprint drift (budget, job state
  // ticks) can re-fire the LLM every cycle; if it keeps saying "nothing new"
  // we only want to record that once, not spam the feed.
  const isEmpty = insight.observations.length === 0;
  const [prevInsight] = readRecentInsightRows(1);
  const prevWasEmpty = prevInsight && (prevInsight.observations ?? []).length === 0;
  if (!(isEmpty && prevWasEmpty)) {
    appendInsight(insight);
  } else {
    console.log(`[reflect] suppressed duplicate empty insight (prev at ${prevInsight.ts})`);
  }

  saveReflectionState({
    fingerprint,
    lastRunAt: new Date().toISOString(),
  });

  return {
    insight,
    llmMeta: {
      tokensIn: llm.tokensIn,
      tokensOut: llm.tokensOut,
      cacheReadTokens: llm.cacheReadTokens,
      costUsd: llm.costUsd,
      durationMs: llm.durationMs,
    },
  };
}

export function readRecentInsights({ limit = 20 } = {}) {
  return readRecentInsightRows(limit);
}
