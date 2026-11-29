// Async Stop hook (with asyncRewake) for the Session Deck's handoff cards: when the turn that just ended created a
// card (handoff_card MCP tool), bind it to this session and wait for the owner's answer in the deck. The answer ends
// in stderr + exit code 2, which wakes the session with the text. Nothing to do or Kepler down: exit 0.
//
// ~/.claude/settings.json → hooks.Stop:
//   { "type": "command", "command": "node <kepler>/scripts/deck-handoff-hook.mjs",
//     "async": true, "asyncRewake": true, "timeout": 86400 }
// The Kepler server it talks to: KEPLER_DECK_API (a whole API base, a test's own Kepler), else 127.0.0.1 on
// KEPLER_PORT, else on 8081.

import fs from "node:fs";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const API = process.env.KEPLER_DECK_API ?? `http://127.0.0.1:${process.env.KEPLER_PORT || 8081}/api`;
// As long as the deck takes an answer (assistant/deck.js DROP_AFTER_MS).
const CARD_WAIT_MS = 12 * 3600_000;
const TAIL_BYTES = 1024 * 1024;
const CARD_RE = /Session Deck card ([a-z0-9]+) shown to /;
// watchClaude's state, declared before the top-level awaits below: declared after them, it was not yet
// initialised when the first wait answered, and the ReferenceError ended every hook there.
const CLAUDE_RE = /(^|[\\/])claude(\.exe)?$/i;
let watching = false;

// Why each hook ended, one line in data/deck-hook.log (a hook that is gone says nothing otherwise, neither why nor
// when). No line for a hook at all: it was killed from outside. A test's own Kepler: no log.
const LOG = process.env.KEPLER_DECK_API ? null : fileURLToPath(new URL("../data/deck-hook.log", import.meta.url));
const STARTED_AT = new Date().toISOString();
let hook = {};
let why = "nothing to wait for";
process.on("exit", (code) => {
  if (!LOG) return;
  try {
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > 1024 * 1024) fs.renameSync(LOG, `${LOG}.1`);
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${hook.hook_event_name ?? "?"} ${hook.session_id ?? "?"} pid ${process.pid} since ${STARTED_AT}: exit ${code}, ${why}\n`);
  } catch { /* the log only explains; it never ends a hook */ }
});

let input = "";
for await (const chunk of process.stdin) input += chunk;
hook = JSON.parse(input || "{}");

const cardId = toolResultsOfTurn(hook.transcript_path).map((t) => CARD_RE.exec(t)?.[1]).find(Boolean);

try {
  if (cardId) await waitForAnswer(cardId);
} catch (e) {
  // Kepler not running: nothing to wait for.
  why = `Kepler not reachable: ${e.message}`;
}
process.exit(0);

async function post(path, body) {
  return fetch(`${API}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

async function waitForAnswer(id) {
  const bound = await post(`/deck/cards/${id}/bind`, { session: hook.session_id });
  if (!bound.ok) { why = `card ${id} not bound (${bound.status})`; return; } // already bound: a later stop of the same turn, or unknown card
  watchClaude();
  const until = Date.now() + CARD_WAIT_MS;
  while (Date.now() < until) {
    let res;
    try {
      res = await fetch(`${API}/deck/cards/${id}/wait?ms=50000`);
    } catch {
      // Kepler restarting: its cards live in memory, so wait for it to be back and learn the card is gone.
      await new Promise((r) => setTimeout(r, 10_000));
      continue;
    }
    if (res.status === 404) {
      // Bound before, unknown now: Kepler restarted and the card went with it. Ending here silently
      // left the question unasked.
      why = `card ${id} gone with a restart of Kepler: the session asks again`;
      process.stderr.write(`Kepler restarted and your Session Deck card is gone, unanswered. Ask the owner again: call handoff_card with the same question, then end your turn.`);
      process.exit(2);
    }
    if (!res.ok) { why = `card ${id} wait answered ${res.status}`; return; }
    const card = await res.json();
    if (card.status === "dropped") { why = `card ${id} dropped`; process.exit(0); }
    if (card.status === "answered") {
      why = `card ${id} answered`;
      process.stderr.write(`The owner answered your Session Deck card.\nQuestion: ${card.question}\nAnswer: ${card.answer}`);
      process.exit(2);
    }
  }
}

// A hook outlives its session: closing a VS Code window ends Claude Code, not the hooks it started. A hook that waits
// watches the claude process above it and ends with it.
// Its ancestor gone already: it ends now. No claude above it (not found): it waits as before.
// Not under a test's own Kepler (KEPLER_DECK_API): under npm the process chain above the hook is longer, an exited
// shell in it read as a closed window, and the hook ended mid-test.
function watchClaude() {
  if (watching || process.env.KEPLER_DECK_API) return;
  watching = true;
  const [cmd, args] = process.platform === "win32"
    ? ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $_.Name }"]]
    : ["ps", ["-A", "-o", "pid=,ppid=,comm="]];
  execFile(cmd, args, { windowsHide: true, timeout: 30_000 }, (err, out) => {
    if (err) return;
    const parent = new Map(), name = new Map();
    for (const line of out.split("\n")) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
      if (m) { parent.set(Number(m[1]), Number(m[2])); name.set(Number(m[1]), m[3]); }
    }
    let pid = process.ppid;
    for (let i = 0; i < 6 && !CLAUDE_RE.test(name.get(pid) ?? ""); i++) {
      if (!parent.has(pid)) { why = `an ancestor (pid ${pid}) is gone`; process.exit(0); }
      pid = parent.get(pid);
    }
    if (!parent.has(pid)) { why = `an ancestor (pid ${pid}) is gone`; process.exit(0); }
    if (!CLAUDE_RE.test(name.get(pid) ?? "")) return;
    setInterval(() => {
      try { process.kill(pid, 0); } catch (e) { if (e.code === "ESRCH") { why = `its claude (pid ${pid}) ended`; process.exit(0); } }
    }, 5000).unref();
  });
}

// The tool results of the turn that just ended: the transcript tail read
// backwards until the prompt that started the turn.
function toolResultsOfTurn(transcriptPath) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return [];
  const size = fs.statSync(transcriptPath).size;
  const fd = fs.openSync(transcriptPath, "r");
  const start = Math.max(0, size - TAIL_BYTES);
  const buf = Buffer.alloc(size - start);
  fs.readSync(fd, buf, 0, buf.length, start);
  fs.closeSync(fd);
  const out = [];
  for (const line of buf.toString("utf8").split("\n").reverse()) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry.type !== "user") continue;
    const content = entry.message?.content;
    const blocks = Array.isArray(content) ? content : [{ type: "text", text: String(content ?? "") }];
    const toolResults = blocks.filter((b) => b.type === "tool_result");
    if (!toolResults.length) break; // reached the prompt that started this turn
    for (const r of toolResults) out.push(Array.isArray(r.content) ? r.content.map((x) => x.text ?? "").join(" ") : String(r.content ?? ""));
  }
  return out;
}
