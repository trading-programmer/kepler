// brain/modules/onCall/eval/run.mjs — replays the decision of past rounds under the rule variants and scores them against
// the owner's answers. Spends LLM budget: one call per case and variant.
//   node brain/modules/onCall/eval/run.mjs [--variants baseline,answers,release,window,all] [--set answered|quiet|all]
//                                          [--limit N] [--model <model>] [--parallel 3] [--draft]
// --model: default the configured chat model.
// --draft: the round's own alert goes along, the decision is a second opinion on it.
// Results: data/oncall-eval/<time>-<variant>[+draft].jsonl, a summary per variant on stdout.

import fs from "node:fs";
import path from "node:path";
import { callBrainLlm } from "../../../llm.js";
import { getConfig } from "../../../../core/config.js";
import { readCases } from "./cases.js";
import { decisionPrompt, readDecision, score, VARIANTS } from "./decide.js";

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const variants = arg("variants", "baseline,answers,release,window,all").split(",");
for (const v of variants) if (!VARIANTS[v]) throw new Error(`no variant ${v}: one of ${Object.keys(VARIANTS).join(", ")}`);
const set = arg("set", "answered");
const limit = Number(arg("limit", "0")) || Infinity;
const model = arg("model", getConfig().model);
if (!model) throw new Error("no model: pass --model or set the chat model in Settings");
const parallel = Number(arg("parallel", "3"));
const draft = process.argv.includes("--draft");
// The rounds read the owner's brief; today's, not that of the round's day (it is not kept per day).
const brief = String(getConfig().plugins?.watchdog?.brief ?? "").trim();

const all = readCases();
const history = all.filter((c) => c.answer);
const cases = all.filter((c) => (set === "answered" ? c.answer && c.answer !== "other" : set === "quiet" ? !c.answer : true)).slice(0, limit);
const outDir = path.resolve("data", "watchdog-eval");
fs.mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
console.log(`${cases.length} cases (${set}), variants ${variants.join(", ")}${draft ? " with the round's draft" : ""}, model ${model}`);

async function decide(c, variant) {
  const { system, question } = decisionPrompt(c, variant, { history, draft, brief });
  try {
    const r = await callBrainLlm({ caller: "watchdog-eval", model, systemInstruction: system, question, maxTurns: 1 });
    return { decision: readDecision(r.text), costUsd: r.costUsd ?? 0 };
  } catch (e) {
    return { decision: null, error: e.message, costUsd: 0 };
  }
}

for (const variant of variants) {
  const file = path.join(outDir, `${stamp}-${variant}${draft ? "+draft" : ""}.jsonl`);
  const results = [];
  let next = 0, cost = 0;
  const worker = async () => {
    while (next < cases.length) {
      const c = cases[next++];
      const { decision, error, costUsd } = await decide(c, variant);
      cost += costUsd;
      const row = { id: c.id, at: c.at, answer: c.answer, reason: c.reason, wasAlert: !!c.verdict?.alert, decision, error, costUsd };
      results.push(row);
      fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, cases.length) }, worker));
  const s = score(results);
  const pct = (x) => (x == null ? "-" : `${Math.round(x * 100)}%`);
  console.log(`${`${variant}${draft ? "+draft" : ""}`.padEnd(15)} precision ${pct(s.precision)} recall ${pct(s.recall)} (tp ${s.tp} fp ${s.fp} fn ${s.fn} tn ${s.tn})`
    + `${s.quiet ? ` quiet ${s.quietAlerts}/${s.quiet} alerted` : ""}${s.undecided ? ` undecided ${s.undecided}` : ""} $${cost.toFixed(2)} → ${path.basename(file)}`);
}
process.exit(0);
