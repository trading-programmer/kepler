// assistant/agents/fence.js — what an agent over ACP may do: every tool call it asks permission
// for is judged here, in Kepler. Shell commands go through the same guard as a Claude run's
// (scripts/delegate-guard.mjs); writes stay inside the run's folder.

import path from "node:path";
import { guard, writesThroughMcp, secretPathIn } from "../../scripts/delegate-guard.mjs";

const norm = (p) => path.resolve(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const inside = (p, dir) => { const f = norm(path.resolve(dir, p)), d = norm(dir); return f === d || f.startsWith(`${d}/`); };

// The agent's shell: PowerShell on Windows, bash elsewhere (core/acpLlm.js SHELL_TOOLS).
const SHELL = process.platform === "win32" ? "powershell" : "bash";

// null: allowed; else why not. A tool call as ACP sends it: { kind, title, rawInput, locations }.
export function judge(toolCall, { cwd, main = null, readOnly = false, shell = SHELL }) {
  const kind = toolCall?.kind ?? "other";
  const raw = toolCall?.rawInput ?? {};
  if (kind === "execute") {
    const cmd = raw.command ?? (Array.isArray(raw.commands) ? raw.commands.join("\n") : "");
    if (!String(cmd).trim()) return "a shell call without its command";
    return guard(cmd, main, { readOnly, shell, cwd });
  }
  if (kind === "edit" || kind === "delete" || kind === "move") {
    if (readOnly) return "this run only reads: no file changes";
    const paths = [raw.path, raw.file_path, raw.filePath, raw.destination, ...(toolCall.locations ?? []).map((l) => l.path)].filter(Boolean);
    if (!paths.length) return "a file change without its path";
    const outside = paths.find((p) => !inside(p, cwd));
    return outside ? `writes only inside the run's folder (${outside})` : null;
  }
  // A strictly reading run reads no file that holds secrets, with a read or a search (its shell: the guard above).
  if (readOnly === "strict" && (kind === "read" || kind === "search")) {
    const hit = secretPathIn([raw.path, raw.file_path, raw.filePath, raw.glob, ...(toolCall.locations ?? []).map((l) => l.path)], cwd);
    if (hit) return `this run never reads a secret: ${hit} holds one`;
  }
  // An MCP tool that writes (a Jenkins build, a Jira or Confluence change): never a run's.
  if (writesThroughMcp(toolCall?.title) || writesThroughMcp(raw.tool ?? raw.toolName)) return "no writes through MCP tools (Jenkins builds, Jira, Confluence)";
  // read, search, fetch, think, switch_mode, other (the other MCP tools only read).
  return null;
}
