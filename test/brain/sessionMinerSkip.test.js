// Which transcripts the session miner leaves alone (brain/modules/sessionMiner skipReason). Another SDK
// program's own runs (entrypoint sdk-py) would pass as real work by the 300 KB rule and yield junk facts. A session
// run of Kepler's is mined all the same. In-memory database.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import db, { markHostedSession, getMeta } from "../../core/db.js";
import { getConfig } from "../../core/config.js";
import { skipReason, findDueTranscripts } from "../../brain/modules/sessionMiner/index.js";

const chunk = (entrypoint, said = "Analyse the nightly report.") => [
  JSON.stringify({ type: "user", entrypoint, sessionId: "s", message: { role: "user", content: said } }),
  JSON.stringify({ type: "assistant", entrypoint, sessionId: "s", message: { content: [{ type: "text", text: "Done." }] } }),
].join("\n");
const run = (sessionId, mine) => db.prepare(`INSERT INTO session_runs (id, kind, input, sessionId, mine, createdAt, updatedAt)
  VALUES (?, 'new', 'x', ?, ?, '2026-10-15', '2026-10-15')`).run(`run-${sessionId}`, sessionId, mine);
const big = { prevSize: 0, size: 900_000, text: "OWNER: Analyse the nightly report." };

test("an SDK program's run is no work session, however large; Kepler's session runs are mined", () => {
  assert.equal(skipReason({ sessionId: "sdk", chunk: chunk("sdk-py"), ...big }), "sdk-run");
  assert.equal(skipReason({ sessionId: "sdk-later", chunk: chunk("sdk-ts"), ...big, prevSize: 400_000 }), "sdk-run");
  // The owner's own sessions keep the 300 KB rule, also when they talk about an SDK run.
  assert.equal(skipReason({ sessionId: "vs", chunk: chunk("claude-vscode", '"entrypoint":"sdk-py" marks it'), ...big }), null);
  assert.equal(skipReason({ sessionId: "vs-small", chunk: chunk("cli"), ...big, size: 20_000 }), "single-turn-internal");

  run("orchestrated", 1);
  assert.equal(skipReason({ sessionId: "orchestrated", chunk: chunk("sdk-ts"), ...big, size: 20_000 }), null);
});

test("a run that keeps its findings is left out before its transcript is read, and holds no slot while it does not grow", (t) => {
  // Fact checks and on-call rounds skipped only after reading up to 4 MB of growth would take every slot.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "miner-"));
  const ws = getConfig().workspace;
  getConfig().workspace = { ...ws, memoryScopes: ["project:*"] }; // every project folder in scope
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); getConfig().workspace = ws; });
  const slug = path.join(dir, "c--Git-Projects-web-app");
  fs.mkdirSync(slug);
  const idle = (Date.now() - 2 * 3_600_000) / 1000;
  const write = (sessionId) => {
    const file = path.join(slug, `${sessionId}.jsonl`);
    fs.writeFileSync(file, "x".repeat(5000));
    fs.utimesSync(file, idle, idle);
    return file;
  };
  run("round-keeps", 0);
  run("run-mined", 1);
  const keeps = write("round-keeps");
  write("run-mined");
  write("owners-own");
  const due = () => findDueTranscripts({}, dir).map((d) => path.basename(d.full, ".jsonl")).sort();
  assert.deepEqual(due(), ["owners-own", "run-mined"]);
  assert.equal(JSON.parse(getMeta(`sessionMiner:${keeps}`)).size, 5000); // its watermark moved on
  assert.deepEqual(due(), ["owners-own", "run-mined"]);
});

test("a session Kepler hosted for the owner is their work, though its transcript says sdk-ts", () => {
  assert.equal(skipReason({ sessionId: "tab", chunk: chunk("sdk-ts"), ...big, prevSize: 400_000 }), "sdk-run");
  markHostedSession("tab");
  assert.equal(skipReason({ sessionId: "tab", chunk: chunk("sdk-ts"), ...big, prevSize: 400_000 }), null);
  assert.equal(skipReason({ sessionId: "other-sdk", chunk: chunk("sdk-ts"), ...big, prevSize: 400_000 }), "sdk-run");
});
