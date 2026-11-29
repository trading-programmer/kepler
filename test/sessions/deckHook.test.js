// The deck hook (scripts/deck-handoff-hook.mjs) against a stand-in Kepler: a card it waits on survives a restart of
// Kepler only as a wake that has the session ask again.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HOOK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "deck-handoff-hook.mjs");

test("a card's wait cut by a restart of Kepler: the hook waits for Kepler, finds the card gone and wakes the session to ask again", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deck-hook-"));
  const transcript = path.join(dir, "t.jsonl");
  fs.writeFileSync(transcript, [
    { type: "user", message: { content: "Fix the bug." } },
    { type: "user", message: { content: [{ type: "tool_result", content: "Session Deck card c0ffee shown to the owner." }] } },
  ].map((e) => JSON.stringify(e)).join("\n") + "\n");
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url.split("?")[0]}`);
    if (req.url === "/api/deck/cards/c0ffee/bind") return res.end(JSON.stringify({ ok: true }));
    if (req.url.startsWith("/api/deck/cards/c0ffee/wait")) {
      // The first wait: Kepler goes down under it. After that: Kepler is back, without the card.
      if (seen.filter((s) => s.endsWith("/wait")).length === 1) return req.socket.destroy();
      res.statusCode = 404;
      return res.end(JSON.stringify({ error: "unknown card" }));
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const child = spawn(process.execPath, [HOOK], { env: { ...process.env, KEPLER_DECK_API: `http://127.0.0.1:${server.address().port}/api` } });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d));
    child.stdin.end(JSON.stringify({ hook_event_name: "Stop", session_id: "s-1", transcript_path: transcript }));
    const code = await new Promise((r) => child.on("exit", r));
    assert.equal(code, 2);
    assert.match(stderr, /card is gone, unanswered\. Ask the owner again: call handoff_card/);
    assert.deepEqual(seen, ["POST /api/deck/cards/c0ffee/bind", "GET /api/deck/cards/c0ffee/wait", "GET /api/deck/cards/c0ffee/wait"]);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
