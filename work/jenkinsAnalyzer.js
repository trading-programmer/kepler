// The Jenkins failure analysis (task jenkins-analysis): each failed build of the analysed pipelines read once — the
// console's tail to the fast model, its root cause, summary and severity kept in the database for the morning edition,
// the proactive check and the chat. Nothing is pushed from here: a red pipeline is rarely urgent.
import { fetchAllPipelines, fetchConsoleLog, isConfigured, jobPathOfUrl } from "./jenkins.js";
import { insertJenkinsAnalysis, getJenkinsAnalysis, pruneJenkinsAnalyses } from "../core/db.js";
import { dispatchChat, fastModel } from "../core/llm.js";
import { languageName } from "../core/identity.js";
import { settings } from "../plugins/jenkins/settings.js";
import { isReserved } from "../assistant/claudeReserve.js";

export { isConfigured };

const SEVERITIES = new Set(["critical", "high", "medium", "low"]);

// One run at a time: the task and a manual trigger may overlap, and both would pay for the same analysis.
let running = false;

// The analysed pipelines: the watched ones, narrowed to those whose folder, name or branch (a multibranch pipeline's,
// e.g. master) contains an entry of the setting.
export function inScope(pipelines, patterns = settings().analysedPipelines ?? []) {
  const want = patterns.map((w) => String(w).toLowerCase()).filter(Boolean);
  if (!want.length) return pipelines;
  const branchOf = (p) => { try { return decodeURIComponent(p.branch ?? ""); } catch { return p.branch ?? ""; } };
  return pipelines.filter((p) => want.some((w) => [p.folder ?? "", p.name ?? "", branchOf(p)].some((part) => part.toLowerCase().includes(w))));
}

function prompt(p, logSnippet) {
  return `Analyze this Jenkins build failure log and give a concise root-cause analysis.

Pipeline: ${p.folder ? `${p.folder} / ` : ""}${p.name} (build #${p.buildNumber})

Console log tail:
\`\`\`
${logSnippet || "(empty log)"}
\`\`\`

Respond with a single JSON object, rootCause and summary written in ${languageName()}:
{
  "rootCause": "one-line root cause",
  "summary": "2-4 sentences: what failed and how to fix it",
  "severity": "critical|high|medium|low"
}`;
}

// The model's answer as { rootCause, summary, severity }; throws when it is not that JSON (the build is tried again next run).
export function parseAnalysis(text) {
  const json = String(text ?? "").match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new Error("the answer held no JSON");
  const a = JSON.parse(json);
  if (typeof a.rootCause !== "string" || typeof a.summary !== "string") throw new Error("the answer lacks rootCause or summary");
  return { rootCause: a.rootCause, summary: a.summary, severity: SEVERITIES.has(a.severity) ? a.severity : "medium" };
}

// Every new failure of the analysed pipelines: [{ folder, jobName, buildNumber, summary }] of those analysed now.
export async function analyzeJenkinsFailures() {
  if (!isConfigured()) throw new Error("Jenkins is not configured");
  if (running) {
    console.log("[jenkins-analyzer] skipped: already running");
    return [];
  }
  running = true;
  try {
    const pipelines = await fetchAllPipelines();
    const scope = inScope(pipelines);
    const failed = scope.filter((p) => p.status === "failed" || p.result === "FAILURE");
    console.log(`[jenkins-analyzer] ${failed.length} failed of ${scope.length} analysed pipelines (${pipelines.length} watched)`);

    const results = [];
    for (const p of failed) {
      if (!p.buildNumber || getJenkinsAnalysis(p.folder, p.name, p.buildNumber)) continue;
      try {
        // The same 2000 chars go to the model and into the database, so the stored evidence is what was judged.
        const logSnippet = (await fetchConsoleLog(jobPathOfUrl(p.url), p.buildNumber))?.slice(-2000) ?? null;
        const response = await dispatchChat({
          useCase: "jenkins-analyzer",
          caller: "jenkins-analysis",
          question: prompt(p, logSnippet),
          systemInstruction: "You analyze CI build failure logs. Respond with a single JSON object only, no prose, no markdown fences.",
          // maxTurns 2: a refused tool call on the first turn must not end the call before the answer; no thinking, so
          // the budget goes to the JSON.
          claudeContext: { model: fastModel(), maxTurns: 2, disableThinking: true },
        });
        const analysis = parseAnalysis(response.text);
        // Another run may have stored it during the model's round trip.
        if (getJenkinsAnalysis(p.folder, p.name, p.buildNumber)) continue;
        const info = insertJenkinsAnalysis({
          folder: p.folder, jobName: p.name, buildNumber: p.buildNumber, jobUrl: p.url,
          rootCause: analysis.rootCause, summary: analysis.summary, severity: analysis.severity, logSnippet,
        });
        if (info.changes === 0) continue;
        results.push({ folder: p.folder, jobName: p.name, buildNumber: p.buildNumber, summary: analysis.summary });
        console.log(`[jenkins-analyzer] ${p.name} #${p.buildNumber}: ${analysis.rootCause}`);
      } catch (e) {
        if (isReserved(e)) throw e; // Claude is held in reserve: the task waits, the rest next run
        console.error(`[jenkins-analyzer] ${p.name} #${p.buildNumber}: ${e.message}`);
      }
    }
    pruneJenkinsAnalyses(50);
    console.log(`[jenkins-analyzer] done: ${results.length} new analyses`);
    return results;
  } finally {
    running = false;
  }
}
