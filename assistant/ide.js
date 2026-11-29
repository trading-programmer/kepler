// assistant/ide.js — the VS Code windows Kepler's sessions reach (catching up with the official Claude
// Code extension — the edit Claude asks for opens in VS Code's diff editor, and Claude reads VS Code's Problems).
// Every window's extension (vscode-extension/extension.js ideChannel) holds a channel of its own, no webview behind it:
// the page "ide" of the orbit's channels (api/orbit.js, assistant/orbitChannel.js; assistant/orbitHost.js hands it here).
// Through it Kepler shows a diff in the window the owner was in last (host:diff, host:diffClose — assistant/editDiff.js makes
// them) and asks every window for its diagnostics (host:diagnostics, a host:reply within 5 s). None connected — Kepler
// in a browser or on the phone alone —: no diff opens, the chat's own stays, and the tool says there is no VS Code.

import path from "node:path";
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

export const DIAGNOSTICS_TIMEOUT_MS = 5000;

export function createIde({ timeoutMs = DIAGNOSTICS_TIMEOUT_MS } = {}) {
  const windows = new Set(); // { ui, connected, focusedAt }
  // A window counts while its stream is there (host:visible true; a dropped stream says false until it is back).
  const live = () => [...windows].filter((w) => w.connected);

  // A window's channel (orbitHost createHost, page "ide"): ide:focus says when it got the focus.
  function connect({ ui }) {
    const w = { ui, connected: false, focusedAt: 0 };
    windows.add(w);
    return {
      handle(msg) {
        if (msg.type !== "ide:focus") throw new Error(`the ide page takes no ${msg.type}`);
        if (msg.focused) w.focusedAt = Date.now();
      },
      visible(on) { w.connected = on; },
      dispose() { windows.delete(w); },
    };
  }

  // A diff in the window the owner was in last; false: no window is there.
  function showDiff(diff) {
    const w = live().sort((a, b) => b.focusedAt - a.focusedAt)[0];
    if (!w) return false;
    w.ui.tell("diff", diff);
    return true;
  }
  // A question answered: its diff closes wherever it shows (a window away for a moment hears it on its return).
  function closeDiff(id) { for (const w of windows) w.ui.tell("diffClose", { id }); }

  // VS Code's Problems, of every window (each knows its own workspace's): { windows, answered, problems, timeoutMs } —
  // problems as the extension reads them, without the doubles two windows on one folder report. null: no window.
  async function diagnostics(target) {
    const ws = live();
    if (!ws.length) return null;
    const answers = await Promise.allSettled(ws.map((w) => w.ui.ask("diagnostics", target, { timeoutMs })));
    const got = answers.filter((a) => a.status === "fulfilled" && Array.isArray(a.value)).map((a) => a.value);
    const seen = new Set(), problems = [];
    for (const p of got.flat()) {
      const k = JSON.stringify(p);
      if (!seen.has(k)) { seen.add(k); problems.push(p); }
    }
    return { windows: ws.length, answered: got.length, problems, timeoutMs };
  }

  return { connect, showDiff, closeDiff, diagnostics, connected: () => live().length };
}

export const ide = createIde();

// What getDiagnostics' uri names: nothing (every file), a URI as VS Code writes it (file:///c%3A/…), or a path — a
// relative one in the session's folder. A drive letter is no scheme.
export function targetOf(uri, cwd) {
  if (!uri) return {};
  if (/^[a-z][a-z0-9+.-]+:/i.test(uri)) return { uri };
  return { path: path.resolve(cwd, uri) };
}

// vscode.DiagnosticSeverity by number.
const SEVERITY = ["Error", "Warning", "Information", "Hint"];
// The most Claude gets at once: errors first, then by file and line.
export const MAX_PROBLEMS = 200;

// The tool's answer: the problems as JSON lines, or in words why there are none.
export async function diagnosticsAnswer(hub, uri, cwd) {
  const target = targetOf(uri, cwd), what = target.path ?? target.uri ?? null;
  const r = await hub.diagnostics(target);
  if (!r) return "No VS Code window is connected to Kepler, so there are no diagnostics to read.";
  if (!r.answered) return `VS Code did not answer within ${r.timeoutMs / 1000} s (${r.windows} window${r.windows === 1 ? "" : "s"} asked).`;
  if (!r.problems.length) return what ? `VS Code reports no problems in ${what}.` : "VS Code reports no problems.";
  const rows = r.problems
    .sort((a, b) => a.severity - b.severity || a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column)
    .map((p) => ({ ...p, severity: SEVERITY[p.severity] }));
  const shown = rows.slice(0, MAX_PROBLEMS).map((p) => JSON.stringify(p)).join("\n");
  return rows.length > MAX_PROBLEMS ? `${shown}\n… ${rows.length - MAX_PROBLEMS} more (the first ${MAX_PROBLEMS}, errors first; name a file for its own)` : shown;
}

export const IDE_SERVER = "kepler-ide";
// Read only: allowed without a question (sessionHost's allowedTools — the owner's question would be for nothing).
export const IDE_TOOLS = [`mcp__${IDE_SERVER}__getDiagnostics`];

// The in-process MCP server of a Claude session (one per query: an SDK server takes one transport). cwd: the session's
// folder, for a relative path.
export function ideMcpServer(hub, cwd) {
  return createSdkMcpServer({
    name: IDE_SERVER, version: "1.0.0",
    tools: [tool(
      "getDiagnostics",
      "VS Code's Problems — what its language servers and linters report (errors, warnings, hints) — for one file, or for every file VS Code knows of when uri is left out. One JSON line per problem: file, line, column (1-based), severity, message, source, code. Check a file after editing it.",
      { uri: z.string().optional().describe("A file: an absolute path, one relative to the session's folder, or a file:// URI. Left out: every file.") },
      async ({ uri }) => ({ content: [{ type: "text", text: await diagnosticsAnswer(hub, uri, cwd) }] }),
      { annotations: { readOnlyHint: true }, alwaysLoad: true },
    )],
  });
}
