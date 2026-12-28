// assistant/sessionWords.js — what a session does or wants, as a sentence for the orbit: "Runs the checkout tests",
// "It wants to add the attempts column." Made of the tool's own input — what it says it does (description), else its
// file, address or pattern — by rule, no model, and only for the tools whose input is known to mean that: another
// tool's "query" may be a DROP TABLE. What it would run stands beside it in full (exactly).
import path from "node:path";
import { inSight, wants as whole } from "./sessionList.js";

const base = (f) => path.basename(String(f).replace(/\\/g, "/"));
const lower = (t) => (/^\p{Lu}\p{Ll}/u.test(t) || /^A\s/.test(t) ? t[0].toLowerCase() + t.slice(1) : t); // "Run the tests", not "SQL dump" nor "README"
const tidy = (t) => String(t ?? "").replace(/\s+/g, " ").trim().replace(/[.…]+$/, "");
const cut = (t, n = 90) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);
const host = (url) => { try { return new URL(url).host.replace(/^www\./, ""); } catch { return null; } };
// A tool's description begins with what it does, as an order ("Run the tests"): the same told of it.
function third(verb) {
  if (/(?:s|x|z|ch|sh)$/i.test(verb)) return `${verb}es`;
  if (/[^aeiou]y$/i.test(verb)) return `${verb.slice(0, -1)}ies`;
  if (/^(?:do|go)$/i.test(verb)) return `${verb}es`;
  return `${verb}s`;
}
// Whose description says what the call does; elsewhere it may be a ticket's text.
const TELLS = /^(?:Bash|PowerShell|Task|Agent|Monitor)$/;
// "mcp__jira__create" → { server: "jira", name: "create" }
const mcp = (tool) => { const m = /^mcp__(.+?)__(.+)$/.exec(tool); return m && { server: m[1], name: m[2] }; };
const isOrder = (t) => /^\p{Lu}\p{Ll}+(?:\s|$)/u.test(t) && !/^\p{Lu}\p{Ll}*(?:ing|ed|ion)\b/u.test(t) && !/^(?:The|This|These|A|An|All|Its?|My|No|Now|First|Then)\b/.test(t);

// What it does now: "Runs the checkout tests", "Reads retry.ts"; null where its input says nothing.
export function doing(tool, input = {}) {
  const i = input ?? {}, said = TELLS.test(tool) ? tidy(i.description) : "";
  if (said) {
    if (!isOrder(said)) return cut(said);
    const [verb, ...rest] = said.split(" ");
    return cut([third(verb), ...rest].join(" "));
  }
  const file = i.file_path ?? i.notebook_path ?? i.path;
  if (/^(?:Read|view)$/i.test(tool) && file) return `Reads ${base(file)}`;
  if (/^(?:Edit|MultiEdit|NotebookEdit|str_replace|apply_patch)$/i.test(tool) && file) return `Changes ${base(file)}`;
  if (/^(?:Write|create)$/i.test(tool) && file) return `Writes ${base(file)}`;
  if (/^(?:Grep|Glob|search)$/i.test(tool) && i.pattern) return cut(`Searches for ${tidy(i.pattern)}`);
  if (/^(?:WebSearch|ToolSearch)$/.test(tool) && i.query) return cut(`Searches for ${tidy(i.query)}`);
  if (tool === "WebFetch" && i.url) return `Reads ${host(i.url) ?? cut(tidy(i.url), 60)}`;
  if (TELLS.test(tool) && i.command) return cut(`Runs ${tidy(i.command)}`);
  if (mcp(tool)) return `Uses ${mcp(tool).server}`;
  if (/^TodoWrite$/i.test(tool)) return "Plans its steps";
  return null;
}

// What it asks to be allowed: "It wants to add the attempts column." title: what the client calls the call, else null.
export function wants(tool, input = {}, title = null) {
  const i = input ?? {}, said = TELLS.test(tool) ? tidy(i.description) : "";
  if (tool === "ExitPlanMode") return "Its plan is ready. May it begin?";
  const file = i.file_path ?? i.notebook_path ?? i.path;
  if (/^(?:Edit|MultiEdit|NotebookEdit)$/.test(tool) && file) return `It wants to change ${base(file)}.`;
  if (tool === "Write" && file) return `It wants to write ${base(file)}.`;
  if (tool === "Read" && file) return `It wants to read ${base(file)}.`;
  if (said) return isOrder(said) ? cut(`It wants to ${lower(said)}`, 200) + "." : `${cut(said, 200)}.`;
  if (tool === "WebFetch" && i.url) return `It wants to read ${host(i.url) ?? cut(tidy(i.url), 60)}.`;
  if (tool === "WebSearch" && i.query) return `It wants to search the web for “${cut(tidy(i.query))}”.`;
  if (TELLS.test(tool) && i.command) return "It wants to run a command.";
  if (mcp(tool)) return `It wants to use “${mcp(tool).name}” of ${mcp(tool).server}.`;
  return tidy(title) ? `${tidy(title)}.` : `It wants to use ${tool}.`;
}

// What it would run, as it is: the command, a file with what changes in it, the address, the plan; another tool's whole
// input, a line for each part. Signs nobody sees are named (sessionList.js inSight). Longer than fits a card it says how
// much is missing; null: the sentence has it all.
const MOST = 8000;
export function exactly(tool, input = {}) {
  const i = input ?? {};
  if (tool === "WebSearch") return null;
  const w = whole({ tool, input: i, description: i.description });
  const all = (w.kind === "tool" ? inSight(Object.entries(i).map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join("\n")) : [w.text, w.change, w.more].filter(Boolean).join("\n")).trim();
  if (!all) return null;
  return w.cut || all.length > MOST ? `${all.slice(0, MOST)}\n… and more than shows here: read it in its chat first` : all;
}
