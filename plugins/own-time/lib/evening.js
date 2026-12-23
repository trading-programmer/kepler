// One evening: a fresh mind in its room, with its notebook from the evenings before. It gets no task and nothing to
// deliver — asked for findings it always finds some — and no rules on what to think about; the only limits are on what
// it can do: read its room, look at Kepler's views, write its notebook.
import path from "node:path";

export const TOOLS = ["Read", "Grep", "Glob", "Write", "Edit"];
export const LOOK = "mcp__eyes__look";
const MAX_TURNS = 120;

export function promptOf({ assistant, owner, language, when, first, files, eyes }) {
  return `You are ${assistant}, ${owner}'s assistant. You live in a program called Kepler that ${owner} uses every day.

It is ${when}. Nobody gave you a task and nobody is waiting for an answer. This is your own time.

What you have around you, in this folder:
- conversations/ — what ${owner} said and wrote these days, to you and to the Claude sessions they work with, in the original wording, a folder per day.
- traces/ — what was recorded along the way: ${files.join(", ")}, and your logs.
- kepler/ — the program you live in, its source as it is today.
- notebook/ — yours. It is not written for anybody; ${owner} can open it.${first ? " It is still empty." : " You have written in it before."}${eyes ? `
- look — your eyes: a picture of Kepler the way ${owner} sees it, on the computer or on the phone.` : ""}

Look at whatever you like, for as long as you like. Go to the real thing when you wonder about something, rather than guessing. The notebook is all that stays of this: next time you remember nothing but what you wrote there. Keep it the way that suits you.

There is nothing to deliver. A time on which nothing catches you is a good one too.

You can look, and write in your notebook. You cannot change or send anything else.

When you are done: if there is something you would want to bring up with ${owner}, the way you would over the first coffee, say it as your last message — in ${language}, in your own words, short enough to say out loud. If there is not, your last message is just "–".`;
}

const inside = (root, p) => { const r = path.relative(root, p); return r === "" || (!r.startsWith("..") && !path.isAbsolute(r)); };

// A path that leaves the room though it does not look it once resolved: the CLI makes a leading ~ the home folder, a
// Grep's and a Glob's only after it asked here; and a Glob's pattern is a path too.
const HOME = /^\s*~/;
function strays(name, input) {
  const pattern = name === "Glob" ? String(input.pattern ?? "") : "";
  return [input.file_path, input.path, pattern].some((p) => HOME.test(p ?? "")) || path.isAbsolute(pattern) || /(^|[\\/])\.\.([\\/]|$)/.test(pattern);
}

// What it may do: everything outside the room is closed, writing anywhere but in the notebook, every other tool.
export function guard(room) {
  const book = path.join(room, "notebook");
  return async (name, input) => {
    if (name === LOOK) return { behavior: "allow", updatedInput: input };
    const p = path.resolve(room, input.file_path ?? input.path ?? "."), writes = name === "Write" || name === "Edit";
    if (TOOLS.includes(name) && !strays(name, input) && inside(writes ? book : room, p)) return { behavior: "allow", updatedInput: input };
    return { behavior: "deny", message: writes ? "In your own time you write in notebook/ only." : "That is not part of your room." };
  };
}

// A step as the station shows it.
const ACTS = { Read: "read", Grep: "searched", Glob: "browsed", Write: "wrote", Edit: "wrote", [LOOK]: "looked at" };
export function stepOf(room, name, input) {
  const act = ACTS[name];
  if (!act) return null;
  if (name === LOOK) return { act, what: `${input.view}${input.phone ? " (phone)" : ""}` };
  const p = input.file_path ?? input.path, at = path.resolve(room, p ?? "."), rel = path.relative(room, at).replace(/\\/g, "/");
  if (strays(name, input) || !inside(act === "wrote" ? path.join(room, "notebook") : room, at)) return null; // refused, or the CLI's own file of a long answer
  return { act, what: [name === "Grep" || name === "Glob" ? `“${String(input.pattern ?? "").slice(0, 80)}”` : null, rel || null].filter(Boolean).join(" in ") };
}

// Its last words, or null when it has nothing to bring up.
export const wordOf = (text) => { const t = String(text ?? "").trim(); return !t || /^[–—-]+$/.test(t) ? null : t; };

/** query: the Agent SDK's; eyes: its MCP server config or null. → { said, steps, result }; onStep(steps) as it goes. */
export async function spend({ query, room, model, system, env, eyes = null, signal, onStep = () => {} }) {
  const abort = new AbortController(), t0 = Date.now(), steps = [], may = guard(room);
  // The CLI asks canUseTool about most of it, but looks only at a Glob's folder: an absolute pattern gets past it.
  const globs = async ({ tool_name: name, tool_input: input }) => {
    const r = await may(name, input);
    return r.behavior === "allow" ? {} : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: r.message } };
  };
  signal?.addEventListener("abort", () => abort.abort(), { once: true });
  if (signal?.aborted) abort.abort();
  let last = "", result = null;
  const q = query({ prompt: "The time is yours.", options: {
    cwd: room, model, effort: "high", systemPrompt: system, env, abortController: abort, maxTurns: MAX_TURNS, persistSession: false,
    // Nothing of the owner's setup comes along: no settings, hooks or CLAUDE.md, no MCP server or connector of theirs.
    settingSources: [], strictMcpConfig: true, mcpServers: eyes ? { eyes } : {}, tools: TOOLS,
    permissionMode: "default", canUseTool: may, hooks: { PreToolUse: [{ matcher: "Glob", hooks: [globs] }] },
  } });
  for await (const m of q) {
    if (m.type === "result") result = m;
    if (m.type !== "assistant" || m.parent_tool_use_id) continue;
    for (const b of m.message?.content ?? []) {
      if (b.type === "text" && b.text.trim()) last = b.text;
      if (b.type !== "tool_use") continue;
      last = ""; // said on the way to somewhere, not its last word
      const s = stepOf(room, b.name, b.input ?? {});
      if (s) { steps.push({ s: Math.round((Date.now() - t0) / 1000), ...s }); onStep(steps); }
    }
  }
  if (result?.is_error && result.subtype === "success") throw Object.assign(new Error(String(result.result || "Claude did not answer")), { steps, result });
  if (result && result.subtype !== "success") throw Object.assign(new Error(result.subtype === "error_max_turns" ? `it was still at it after ${MAX_TURNS} steps` : `it ended early (${result.subtype})`), { steps, result });
  return { said: wordOf(last), steps, result };
}
