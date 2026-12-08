// The sessions' routes (api/sessions.js) on the host's own sessions: what a session it does not run answers.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import createSessionsRouter from "../../api/sessions.js";
import { getConfig } from "../../core/config.js";

const app = express();
app.use(express.json());
app.use("/api", createSessionsRouter());
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

test("the slash commands of a session Kepler does not run: 404 with its reason", async () => {
  const res = await fetch(`${base}/api/sessions/no-such-key/commands`);
  assert.equal(res.status, 404);
  assert.match((await res.json()).error, /no session no-such-key/);
});

test("with the owner's Claude Code config off (a demo, a shared screen), Open Session… and a new session's folders list none of their sessions", async (t) => {
  const key = process.env.ANTHROPIC_API_KEY, cfg = getConfig(), before = cfg.sessions;
  process.env.ANTHROPIC_API_KEY = "sk-test"; // Claude ready, so its sessions would be read
  t.after(() => { if (key === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = key; cfg.sessions = before; });
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR, "projects", "C--Work-billing");
  fs.mkdirSync(dir, { recursive: true });
  const id = "11111111-2222-3333-4444-555555555555";
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), `${JSON.stringify({ type: "user", sessionId: id, cwd: "C:\\Work\\billing", message: { role: "user", content: "fix the billing export" }, timestamp: new Date().toISOString(), uuid: "a1" })}\n`);
  const recent = async () => (await (await fetch(`${base}/api/sessions/recent?providers=claude`)).json()).sessions.map((s) => s.sessionId);
  cfg.sessions = { ...before, userConfig: true };
  assert.ok((await recent()).includes(id), "the owner's own: listed");
  cfg.sessions = { ...before, userConfig: false };
  assert.deepEqual(await recent(), []);
});
