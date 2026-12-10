// The ✦ Draft button's route (api/teamsTab.js POST /teams/draft) end to end: the chat's last incoming message, the reply
// material, the model (a Copilot stand-in), and the answer the button reads — 2026-12-02..10 every draft was made and paid
// for, then the answer threw on names the reply material no longer had, and the button waited out its timeout.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import createTeamsTabRouter from "../../api/teamsTab.js";
import { insertAudit } from "../../core/db.js";
import { getConfig } from "../../core/config.js";
import { createCopilotLlm, useCopilotLlmForTests, useCopilotLoginForTests } from "../../core/acpLlm.js";

const HERE = path.dirname(fileURLToPath(import.meta.url)).replace(/\\/g, "/");
const cfg = getConfig();
const saved = { agents: cfg.agents, llm: cfg.llm, embeddings: cfg.embeddings };
cfg.agents = { copilot: { command: "node", args: [`${HERE}/../agents/fake-copilot-llm.mjs`] } };
cfg.llm = { chatProvider: "copilot", backgroundProvider: "copilot" };
cfg.embeddings = { provider: "local" }; // the coaching's lookup embeds the message: no network here
const login = () => ({ host: "https://github.com", login: "alex" });
useCopilotLoginForTests(login);
const home = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-draft-copilot-"));
const llm = createCopilotLlm({ home, login });
useCopilotLlmForTests(llm);

const app = express();
app.use(express.json());
app.use("/api", createTeamsTabRouter({ auditLog: insertAudit, sendTeamsMessage: async () => { throw new Error("no send in this test"); } }));
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
after(async () => {
  server.close();
  llm.close();
  useCopilotLlmForTests(null);
  useCopilotLoginForTests(null);
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete cfg[k]; else cfg[k] = v; }
  await new Promise((r) => setTimeout(r, 1000)); // the stand-in is killed asynchronously
  try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 }); } catch { /* a scanner may hold it */ }
});

test("a draft for a chat's last message comes back with what it was written from", async () => {
  insertAudit({ action: "skipped-manual", chatId: "19:draft-1", sender: "Dana Weber", senderId: "u-dana", messageId: "m1", message: "Can you look at the login timeout?" });
  const res = await fetch(`${base}/api/teams/draft`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: "19:draft-1" }), signal: AbortSignal.timeout(60_000) });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.ok(body.draft, "a draft");
  assert.equal(body.sources.threadCount, 1);
  assert.deepEqual([body.incoming.sender, body.incoming.message], ["Dana Weber", "Can you look at the login timeout?"]);
});
