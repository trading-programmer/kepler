// assistant/sessionWords.js — what a session does or wants, as a sentence for the orbit: "Runs the checkout tests",
// "It wants to add the attempts column." Made of the tool's own input — what it says it does (description), else its
// file, address or pattern — by rule, no model. The command itself always stands beside it (sessionHost.js digest).
import path from "node:path";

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
const isOrder = (t) => /^\p{Lu}\p{Ll}+(?:\s|$)/u.test(t) && !/^\p{Lu}\p{Ll}*(?:ing|ed|ion)\b/u.test(t) && !/^(?:The|This|These|A|An|All|Its?|My|No|Now|First|Then)\b/.test(t);

// What it does now: "Runs the checkout tests", "Reads retry.ts"; null where its input says nothing.
export function doing(tool, input = {}) {
  const i = input ?? {}, said = tidy(i.description);
  if (said) {
    if (!isOrder(said)) return cut(said);
    const [verb, ...rest] = said.split(" ");
    return cut([third(verb), ...rest].join(" "));
  }
  const file = i.file_path ?? i.notebook_path ?? i.path;
  if (/^(?:Read|view)$/i.test(tool) && file) return `Reads ${base(file)}`;
  if (/^(?:Edit|MultiEdit|NotebookEdit|str_replace|apply_patch)$/i.test(tool) && file) return `Changes ${base(file)}`;
  if (/^(?:Write|create)$/i.test(tool) && file) return `Writes ${base(file)}`;
  if (i.pattern) return cut(`Searches for ${tidy(i.pattern)}`);
  if (i.query) return cut(`Searches for ${tidy(i.query)}`);
  if (i.url) return `Reads ${host(i.url) ?? cut(tidy(i.url), 60)}`;
  if (i.command) return cut(`Runs ${tidy(i.command)}`);
  if (/^TodoWrite$/i.test(tool)) return "Plans its steps";
  return null;
}

// What it asks to be allowed: "It wants to add the attempts column." title: what the client calls the call, else null.
export function wants(tool, input = {}, title = null) {
  const i = input ?? {}, said = tidy(i.description);
  if (tool === "ExitPlanMode") return "Its plan is ready. May it begin?";
  const file = i.file_path ?? i.notebook_path ?? i.path;
  if (/^(?:Edit|MultiEdit|NotebookEdit)$/.test(tool) && file) return `It wants to change ${base(file)}.`;
  if (tool === "Write" && file) return `It wants to write ${base(file)}.`;
  if (tool === "Read" && file) return `It wants to read ${base(file)}.`;
  if (said) return isOrder(said) ? cut(`It wants to ${lower(said)}`, 200) + "." : `${cut(said, 200)}.`;
  if (i.url) return `It wants to read ${host(i.url) ?? cut(tidy(i.url), 60)}.`;
  if (i.query) return `It wants to search the web for “${cut(tidy(i.query))}”.`;
  if (i.command) return "It wants to run a command.";
  return tidy(title) ? `${tidy(title)}.` : `It wants to use ${tool}.`;
}
