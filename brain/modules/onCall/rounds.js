// brain/modules/onCall/rounds.js — the rounds: a fresh worker run, strictly read-only, that explains what the
// watcher saw (or surveys where to look), and its verdict. Nothing here knows the environment: the worker learns it
// from the owner's brief, the knowledge net and the tools it has.

import { REPO_ROOT } from "../../../core/workspace.js";
import { languageName, assistantName } from "../../../core/identity.js";
import { formatLocalStamp } from "../../../core/localTime.js";
import { insertRound, readSignals, insertSignal, updateSignal, getSignal, dropMeasurements } from "./store.js";
import { specProblem, readSignal } from "./signals.js";
import { saturated } from "./watcher.js";

const SPEC_FORMAT = `A signal: {"name": "short", "kind": "health" | "change", "scope": "free label, e.g. a service and stage", "why": "one line",
 "source": {"type": "mcp", "server": "<server>", "tool": "<tool>", "args": {...}}
         | {"type": "plugin", "tool": "<plugin tool>", "args": {...}}
         | {"type": "feed", "feed": "github_runs", "match": {"name": "<substring>", "repo": "<substring>", "event": "<substring>"}}
         | {"type": "http", "url": "https://…", "headers": {"<name>": "env:<VARIABLE>"}},
 "measure": health: {"count": "<path to a list in the answer>"} | {"value": "<path to a number>"} | {"matches": "<regex counted in the answer's text>"}
                  | {"failed": true} | {"latencyMs": true} (the last two for http)
          change: {"list": "<path>", "id": "<field>", "at": "<field>", "title": "<field>"} (a feed needs none)}
Paths are dotted ("rows", "data.items", "" for the whole answer); a text answer takes "matches". The watcher repeats the same
call every few minutes and judges a health value against the signal's own history, so the call must cover a fixed recent
window (e.g. the last two hours), not "all time".`;

// The alert is read on a phone and must be grasped in ten seconds: plain words, no ids or hashes in the text — the
// evidence list carries those, the Watchdog station shows it.
const JSON_TAIL = (extra) => `End with exactly one fenced json block, nothing after it:
\`\`\`json
{"alert": true | false, "kind": "incident" | "notice", "confidence": "low" | "medium" | "high", "scope": "the affected part (service, stage, region), a few words, or null",
 "title": "${languageName()}, plain words, at most 70 characters: what is wrong (a notice: what changed)",
 "message": "${languageName()}, at most two short sentences and 250 characters: what happens since when, and the likely cause — no resource ids, hashes, file paths or line numbers; a short resource name where it matters",
 "check": "${languageName()}, one short sentence: the one thing to check or do first, named so it can be found (the job's or the resource's name) — never a bare number like a build or round number", "evidence": ["short: time, source, finding — the ids and numbers go here"],
 "plan": {"add": [<signal>], "fix": [{"id": <signal id>, ...the corrected signal}], "retire": [{"id": <signal id>, "why": "…"}]}${extra}}
\`\`\``;

const readOnly = () => `Read only, everywhere: no writes, deploys, restarts, triggers, ticket or page changes; the fence refuses them. Load MCP tool
schemas with ToolSearch. What ${assistantName()} knows about the environment is in its knowledge net (knowledge_search), the owner's
verdicts on earlier alerts included; a CLAUDE.md in your working directory (${REPO_ROOT}) may describe it too.`;

// The owner's brief (setting "What should I watch?"): what matters and where things show, in their words.
const briefBlock = (brief) => (String(brief ?? "").trim()
  ? `
The owner's brief — what to watch, in their words; where it disagrees with what you infer, it wins:
${String(brief).trim()}
`
  : `
The owner gave no brief: watch what looks like production — what users or customers depend on — and leave test and
development stages alone unless nothing else is reachable.
`);

// Each signal with where it reads, so a round reads the same thing instead of guessing a path.
const sourceOf = (s) => {
  const src = s.spec.source;
  if (src.type === "mcp") return `${src.server}/${src.tool} ${JSON.stringify(src.args ?? {})}`;
  if (src.type === "plugin") return `plugin tool ${src.tool} ${JSON.stringify(src.args ?? {})}`;
  return src.type === "feed" ? `feed ${src.feed}` : `http ${src.url}`;
};
const planLines = (signals) => (signals.length
  ? signals.map((s) => `- #${s.id} ${s.name}${s.scope ? ` [${s.scope}]` : ""} (${s.kind}, ${s.state}${s.lastError ? `, last error: ${s.lastError}` : ""}) — ${sourceOf(s).slice(0, 200)}`).join("\n")
  : "- (none yet)");

// What rounds or the owner retired, and why: not added again unless what retired it changed; a fix by its id brings
// one back.
const RETIRED_SHOWN = 20;
const retiredLines = () => {
  const retired = readSignals({ state: "retired" }).slice(-RETIRED_SHOWN);
  return retired.length ? `\nRetired lately — do not add them again; a fix by id brings one back if what retired it changed:\n${retired.map((s) => `- #${s.id} ${s.name}${s.scope ? ` [${s.scope}]` : ""}: ${s.why ?? "retired"}`).join("\n")}\n` : "";
};

// What this machine cannot reach, and why: the watcher's last pass, and Kepler's own check of the work network.
// offWork: that check says off; unknown says nothing.
const reachBlock = ({ unreached = [], offWork = false }) => [
  offWork ? "This machine is OFF the work network right now (${assistantName()}'s own check says so). Everything only reachable through it — internal build servers, the company's git host, ticket systems — cannot answer from here: that is no finding about the environment. Never report it, and never fix or retire a signal because it cannot be read now." : "",
  unreached.length ? `The watcher's last pass could not reach ${unreached.join(", ")}${offWork ? "" : " (the network or a VPN is likely down)"}: spend no calls on them, judge by the rest.` : "",
].filter(Boolean).map((l) => `${l}\n`).join("");

// The tools a survey can build on: the MCP servers' reading tools (and the ones not listed as reading), the active
// plugins' reading tools with a sample answer, Kepler's feeds.
function toolsBlock({ mcp = {}, unlisted = {}, plugin = [] }, feeds) {
  const out = [`The reading MCP tools of the owner's Claude setup: ${JSON.stringify(mcp)}`];
  const hidden = Object.entries(unlisted);
  if (hidden.length) {
    out.push(`MCP tools here that are not listed as reading — neither you nor the watcher may call them; name any you would need in "gaps"
(the owner can allow them under Settings › Agents & Sessions › Runs › Reading tools): ${hidden.map(([s, ts]) => `${s}: ${ts.slice(0, 30).join(", ")}${ts.length > 30 ? ", …" : ""}`).join("; ")}`);
  }
  if (plugin.length) {
    out.push(`Reading tools of ${assistantName()}'s active plugins (source type "plugin"). You cannot call them in this run; ${assistantName()} proves each
signal with one reading before it counts. A sample answer is given for those that need no arguments:
${plugin.map((t) => `- ${t.name} (plugin ${t.plugin}${t.required.length ? `; requires ${t.required.join(", ")}` : ""}): ${t.description}${t.sample ? `\n  sample answer: ${JSON.stringify(t.sample)}` : t.sampleError ? `\n  sample failed: ${t.sampleError}` : ""}`).join("\n")}`);
  }
  if (feeds.includes("github_runs")) out.push(`${assistantName()}'s feed github_runs: the watched repositories' finished workflow runs (repo, name, conclusion, event, time).`);
  return out.join("\n");
}

// The survey: where this environment shows that something is wrong, and that something changed.
export function surveyPrompt({ tools = {}, feeds = [], signals, brief = "", unreached = [], offWork = false, lastSurvey = [] }) {
  return `You set up ${assistantName()}'s watchdog for its owner. The watcher repeats read-only calls every few minutes, without an
LLM, and calls a round (a worker like you) when a value breaks with its own history or when something changed.

${readOnly()}
${briefBlock(brief)}
${reachBlock({ unreached, offWork })}A tool that does not answer you — not connected, the network or a VPN down — tells nothing about the environment:
never report your own reach (alert stays false for it), keep the signals you could not read as they are — never fix or retire
one for that — and name them in "gaps".
Find, with the tools you have:
1. health signals: numbers that stay calm while all is well and move when users are hurt — periodic or synthetic tests, failed
   requests, error counts, firing alerts, failed builds, health endpoints. Per part of the environment that matters (a service,
   a stage, a region).
2. change signals: where deployments, releases, infrastructure and configuration changes show up as events with an id and a
   time — all the ways they happen here, not just one.
Try each MCP call yourself before you propose it: it must answer, and the measure must find its list or number. Few strong
signals beat many weak ones (at most 12). Say in "gaps" what you would need to watch but cannot reach with these tools.

Fix or retire what in today's plan does not fit (the brief included).
${toolsBlock(tools, feeds)}
The plan today:
${planLines(signals)}
${retiredLines()}${lastSurvey.length ? `\nWhat the last survey's plan changes came to:\n${lastSurvey.map((l) => `- ${l}`).join("\n")}\n` : ""}
${SPEC_FORMAT}

${JSON_TAIL(', "gaps": ["what cannot be watched with these tools"]')}
alert stays false in a survey unless you came across something that needs the owner now.`;
}

// What the owner answered with Ignore (alert.js): no round raises it again, for good or until its date — that finding on
// those resources, not its kind.
const ignoresBlock = (ignores) => (ignores.length
  ? `
The owner ignores these findings — never alert on them, even if they got worse; if one of them is all you find, alert false:
${ignores.map((i) => `- ${i.what}${i.reason ? ` (owner: ${i.reason})` : ""} — ${i.until ? `until ${i.until.slice(0, 10)}` : "for good"}`).join("\n")}
An ignore covers that finding on those resources only, not its kind: the same kind of problem on another resource, service or
stage is new, and it never justifies retiring or weakening a signal.
`
  : "");

// What an earlier round came to. Only an alert sent, or held to be sent, reached the owner: one kept back while they are
// away, or too unsure (alert.js, worthAlert), did not — read as told, it would stay quiet when it turns out real.
const outcomeOf = (r) => (r.state === "unreached" ? "could not reach its sources"
  : !r.verdict?.alert ? "nothing"
    : ["alerted", "held"].includes(r.state) ? `alerted "${r.verdict.title}"`
      : `found "${r.verdict.title}" (${r.verdict.confidence} confidence), the owner was NOT told`);

// A round: what the watcher saw, explained.
export function roundPrompt(trigger, { now = new Date(), earlier = [], signals = [], brief = "", ignores = [], unreached = [], offWork = false } = {}) {
  const lines = [];
  for (const o of trigger.outliers ?? []) lines.push(`- signal #${o.signal} ${o.name}${o.scope ? ` [${o.scope}]` : ""}: ${o.value}, usually ${o.usual} (threshold ${o.threshold})`);
  for (const e of trigger.events ?? []) lines.push(`- change (${e.signalName}): ${e.title ?? e.eventId} at ${e.at}`);
  if (trigger.morning) lines.push("- the morning round: anything from the last 24 hours that needs a human before the business day");
  return `You are the on-call engineer for ${assistantName()}'s owner. It is ${formatLocalStamp(now)} (${now.toISOString()}).
The watchdog started this round:
${lines.join("\n")}

Earlier rounds today: ${earlier.length ? earlier.map((r) => `${r.createdAt.slice(11, 16)}Z ${r.kind}: ${outcomeOf(r)}`).join("; ") : "none"}.
Do not raise again what the owner already has, unless it got worse or changed. A finding they were not told is still open: raise it once
the evidence supports it, with the confidence it has now.
${reachBlock({ unreached, offWork })}${ignoresBlock(ignores)}
${readOnly()}
${briefBlock(brief)}
Think like an experienced on-call human, not a checklist:
1. What changed: deployments, hotfixes, releases, infrastructure and configuration changes — anywhere in the environment.
2. What deviates from its own baseline, even below any alert: tests, error rates, exceptions, per part of the environment.
3. If something smells, explain it: hypotheses about the mechanism, tested against the evidence — the actual exception texts of the
   failing calls, where they are thrown, on which components. A change can hurt through side effects that do not depend on its code —
   the resources of the hosts it runs on, restarts, configuration, certificates, network — so "the same version runs fine elsewhere"
   does not clear it: look at what is different where it fails. Equally, blame no change without evidence tying it to the symptom.
4. Stop when the conclusion is well supported, or after about 60 tool calls. Noise that is normal for its part is no alert.
5. A source that does not answer you — a tool that is not connected, the network or a VPN down — is no finding about the
   environment: never alert on your own reach. Name it in "unreached" and judge only what you could read; with nothing left
   to judge, alert false — the watchdog repeats the round once the sources answer again.
A signal with a plugin source is read by ${assistantName()} only; its readings are the ones above.

The watch plan (fix a signal that misled or broke, retire one that only makes noise, add one when you saw a change or a symptom no
signal covers; a change signal that also fires for stages the brief does not care about calls rounds for nothing: fix its match):
${planLines(signals)}
${retiredLines()}
${SPEC_FORMAT}

${JSON_TAIL(', "unreached": ["the sources you needed and could not reach"]')}
alert true only when a human should act before it hurts users more — with its most likely cause, not just the symptom.
kind "notice" for an alert that is a fact to know, not a fault to judge: a change made by hand — a resource opened to the network, a
configuration store, a database or its migration, scaling or a firewall changed in a portal or by an ad-hoc job. The owner takes
note of it with an OK. kind "incident" for something broken or degrading: whether it was worth an alert is the owner's to say.`;
}

export function parseVerdict(text) {
  const blocks = [...String(text ?? "").matchAll(/```json\s*([\s\S]*?)```/g)];
  if (!blocks.length) return null;
  let v;
  try { v = JSON.parse(blocks.at(-1)[1]); } catch { return null; }
  if (typeof v?.alert !== "boolean" || !["low", "medium", "high"].includes(v.confidence)) return null;
  const list = (x) => (Array.isArray(x) ? x : []);
  // The alert's own text stays whole: it is the card the owner answers.
  return {
    alert: v.alert, kind: v.kind === "notice" ? "notice" : "incident", confidence: v.confidence, scope: v.scope ?? null, title: String(v.title ?? ""), message: String(v.message ?? ""),
    check: String(v.check ?? ""), evidence: list(v.evidence).slice(0, 8).map((e) => String(e).slice(0, 300)),
    plan: { add: list(v.plan?.add).slice(0, 12), fix: list(v.plan?.fix).slice(0, 12), retire: list(v.plan?.retire).slice(0, 12) },
    gaps: list(v.gaps).slice(0, 10).map((g) => String(g).slice(0, 300)),
    unreached: list(v.unreached).slice(0, 10).map((u) => String(u).slice(0, 300)),
  };
}

export const worthAlert = (v) => v?.alert === true && ["medium", "high"].includes(v.confidence);

// The plan changes a round proposed, each signal proven by one reading first. Returns what happened, for the round's record.
export async function applyPlan(plan, roundId, { session }) {
  const done = [];
  const proven = async (s) => {
    const problem = specProblem(s);
    if (problem) return problem;
    const spec = { source: s.source, measure: s.measure ?? {} };
    let r;
    try { r = await readSignal({ kind: s.kind, spec }, { session }); } catch (e) { return `its reading failed: ${String(e.message).slice(0, 160)}`; }
    return s.kind === "health" && saturated(spec, r.value) ? `its reading is at its limit of ${spec.source.args.limit}, so it could never rise` : null;
  };
  const specOf = (s) => JSON.stringify({ source: s.source, measure: s.measure ?? {} });
  for (const s of plan.add) {
    const problem = await proven(s);
    if (problem) { done.push(`not added "${s?.name}": ${problem}`); continue; }
    const same = readSignals().find((x) => x.specJson === specOf(s));
    if (same?.state === "retired") { done.push(`not added "${s.name}": #${same.id} was retired (${same.why ?? "no reason"}) — a fix by its id brings it back`); continue; }
    if (same) { done.push(`"${s.name}" is #${same.id} already`); continue; }
    const id = insertSignal({ name: s.name, kind: s.kind, scope: s.scope ?? null, spec: JSON.parse(specOf(s)), why: s.why ?? null, originRound: roundId });
    done.push(`added #${id} ${s.name}`);
  }
  for (const fix of plan.fix) {
    const cur = getSignal(fix?.id);
    if (!cur) { done.push(`no signal #${fix?.id} to fix`); continue; }
    // A fix names what it changes; the rest stays as it was.
    const s = { name: cur.name, kind: cur.kind, scope: cur.scope, why: cur.why, source: cur.spec.source, measure: cur.spec.measure, ...fix };
    const problem = await proven(s);
    if (problem) { done.push(`not fixed #${cur.id}: ${problem}`); continue; }
    // Another source or measure starts the history over: judged against the old readings (a wider window against a
    // narrower one's), the new one would be an outlier at once.
    if (specOf(s) !== cur.specJson) dropMeasurements(cur.id);
    updateSignal(cur.id, { name: s.name, kind: s.kind, scope: s.scope ?? null, specJson: specOf(s), why: s.why ?? null, state: "active", failures: 0, lastError: null });
    done.push(`fixed #${cur.id}`);
  }
  for (const s of plan.retire) {
    if (!getSignal(s?.id)) continue;
    updateSignal(s.id, { state: "retired", why: String(s.why ?? "retired by a round").slice(0, 300) });
    done.push(`retired #${s.id}`);
  }
  return done;
}

// A round as a fresh worker run at the workspace root, strictly read-only (the assistant/runs.js fence). Its model may be
// one of Copilot's ("copilot:<id>"): startRun runs it there and holds it on the day's Copilot requests.
export async function startRound(kind, trigger, { prompt, runBudgetUsd, model }) {
  const { startRun } = await import("../../../assistant/runs.js");
  // mine false: a round's claims are unjudged; what counts is kept as experience once the owner answered (alert.js).
  const { runId } = startRun({ title: `Watchdog ${kind}`, input: prompt, repoPath: REPO_ROOT, workspace: "none", readOnly: "strict", maxBudgetUsd: runBudgetUsd, model, mine: false });
  return insertRound({ kind, trigger, runId });
}

export const planForPrompt = () => readSignals().filter((s) => s.state !== "retired");
