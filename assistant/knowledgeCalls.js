// assistant/knowledgeCalls.js — what sessions ask the atlas and the knowledge net through the
// knowledge MCP server (mcp/knowledge-server.mjs reports each call to POST /api/knowledge/calls):
// the measure of whether the atlas is used at all. And which facts
// its knowledge_search returned (POST /api/knowledge/recalled): they count as recalled.

import path from "node:path";
import { createHash } from "node:crypto";
import { insertKnowledgeCall, readKnowledgeCallsSince, bumpMemoryRecalls, insertAtlasHint } from "../core/db.js";

export const KNOWLEDGE_TOOLS = ["knowledge_search", "knowledge_entity", "atlas_lookup", "atlas_changes_with"];

const fail = (message) => Object.assign(new Error(message), { status: 400 });

const unitKeys = (xs) => Array.isArray(xs) && xs.every((k) => typeof k === "string" && k.trim() !== "");

export function recordKnowledgeCall(b) {
  if (!KNOWLEDGE_TOOLS.includes(b?.tool)) throw fail(`tool: one of ${KNOWLEDGE_TOOLS.join(", ")}`);
  if (!Number.isInteger(b.chars) || b.chars < 0 || !Number.isInteger(b.ms) || b.ms < 0) throw fail("chars and ms: whole numbers");
  if (b.error != null && typeof b.error !== "string") throw fail("error: the failure's message");
  if (b.hint != null && (b.tool !== "atlas_changes_with" || !unitKeys(b.hint.query) || !b.hint.query.length || !unitKeys(b.hint.predicted))) {
    throw fail("hint: atlas_changes_with's { query, predicted }, lists of unit keys");
  }
  insertKnowledgeCall({ tool: b.tool, cwd: b.cwd ?? null, input: JSON.stringify(b.input ?? {}), chars: b.chars, empty: b.empty === true, ms: b.ms, error: b.error ?? null });
  if (b.hint) recordHint(b.cwd ?? "", b.hint);
}

// atlas_changes_with's answer is a hint as the chat's is (atlas_hints, context "mcp"): the atlas's run scores it against
// the commits that followed. The same folder asking for the same units again the same day got the same answer: one hint
// (its taskId names the day and a hash of folder and units).
function recordHint(cwd, { query, predicted }) {
  const id = createHash("sha1").update(`${cwd}\0${[...query].sort().join("\0")}`).digest("hex").slice(0, 16);
  insertAtlasHint({ context: "mcp", query, predicted, taskId: `mcp:${new Date().toISOString().slice(0, 10)}:${id}` });
}

// The facts a session's knowledge_search returned are recalled like chat's own search hits (searchMemories): the
// fact checks take the used facts by their recall count (the MCP server's searches never counted, so
// none a session read became a candidate). The MCP server's read-only database cannot write it itself.
export function recordRecalls(b) {
  const ids = b?.ids;
  if (!Array.isArray(ids) || !ids.length || !ids.every((id) => Number.isInteger(id) && id > 0)) throw fail("ids: a list of fact ids (whole numbers)");
  bumpMemoryRecalls([...new Set(ids)]);
}

// Who asked: the folder's name.
const askerOf = (cwd) => (cwd ? path.basename(cwd) : "unknown");

// The last `days` days: { days, calls, tools: { <tool>: { calls, empty, failed, avgChars } }, askers: { <who>: calls },
// recent: the last 20 — when, who, which tool, what it was asked, how much came back, why it failed }.
export function knowledgeCallSummary(days = 7) {
  const calls = readKnowledgeCallsSince(new Date(Date.now() - days * 86_400_000).toISOString());
  const tools = {}, askers = {};
  for (const c of calls) {
    const t = (tools[c.tool] ??= { calls: 0, empty: 0, failed: 0, chars: 0 });
    t.calls++; t.empty += c.empty ? 1 : 0; t.failed += c.error ? 1 : 0; t.chars += c.chars;
    const who = askerOf(c.cwd);
    askers[who] = (askers[who] ?? 0) + 1;
  }
  return {
    days, calls: calls.length,
    tools: Object.fromEntries(Object.entries(tools).map(([k, t]) => [k, { calls: t.calls, empty: t.empty, failed: t.failed, avgChars: Math.round(t.chars / t.calls) }])),
    askers,
    recent: calls.slice(0, 20).map((c) => ({ ts: c.ts, who: askerOf(c.cwd), tool: c.tool, input: JSON.parse(c.input), chars: c.chars, empty: c.empty, ...(c.error && { error: c.error }) })),
  };
}
