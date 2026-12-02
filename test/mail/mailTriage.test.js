// What a triaged mail leaves in the knowledge net (assistant/mailTriage.js mailFacts). GitHub's notification mail
// (a PR's states between open and merge) leaves none. In-memory database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mailFacts, triageMail } from "../../assistant/mailTriage.js";
import { upsertMail, readMailSince } from "../../core/db.js";

const triage = (...facts) => ({ relevance: "info", facts });

test("GitHub's notifications leave no fact; other mail keeps its facts, three at most", () => {
  const pr = triage({ text: "PR #41 in billing-service awaits a second review.", entities: ["repo:billing-service"] });
  assert.deepEqual(mailFacts({ fromAddr: "jweber-dev <notifications@github.com>" }, pr), []);
  assert.deepEqual(mailFacts({ fromAddr: "notifications@GitHub.com" }, pr), []);

  const strato = { fromAddr: "STRATO <service@strato.de>" };
  const facts = mailFacts(strato, triage(
    { text: "The domain acme.example renews on 2026-11-01.", entities: ["repo:billing-service"] },
    { text: "" },
    { text: "b" }, { text: "c" }, { text: "d" },
  ));
  assert.deepEqual(facts.map((f) => f.text), ["The domain acme.example renews on 2026-11-01.", "b", "c"]);
  assert.deepEqual(facts[0].entities, ["repo:billing-service"]);
  assert.deepEqual(mailFacts(strato, { relevance: "noise" }), []);
});

test("a person only by full name, never a first name or a handle; no topic slugs", () => {
  // One person as a first name, a handle and a full name; topic slugs.
  const [f] = mailFacts({ fromAddr: "Jonas Weber <j.weber@example.com>" }, triage({
    text: "Jonas Weber delivers the web-app icons by 2026-10-20.",
    entities: ["person:Jonas", "person:jweber-dev", "person:Jonas Weber", "topic:icons", "repo:billing-service", "ticket:BILL-01"],
  }));
  assert.deepEqual(f.entities, ["person:Jonas Weber", "repo:billing-service", "ticket:BILL-01"]);
});

test("a mail whose facts cannot be stored waits for a later batch; the mails around it go on, and their notify goes out", async () => {
  // 2026-10-25: Voyage down for one fact, and the throw stopped every mail behind it and the notify of those before.
  const base = Date.now() - 3600_000;
  const mail = (id, subject, i) => upsertMail({ id, account: "a@x", fromAddr: "Boss <boss@x>", toAddrs: "owner@x", conversationId: null, preview: "p", subject, receivedAt: new Date(base + i * 1000).toISOString(), importance: "high", hasAttachments: false, bodyText: "b" });
  mail("mt-early", "plain", 0); mail("mt-block", "facty", 1); mail("mt-late", "plain", 2);
  const llm = async ({ question }) => ({ text: JSON.stringify({ mails: [...question.matchAll(/<mail id="(m\d+)">[\s\S]*?Subject: (\S+)/g)]
    .map(([, id, subject]) => ({ id, relevance: "needs_you", summary: "s", action: "a", due: null, notify: true, facts: subject === "facty" ? [{ text: "A fact", entities: [] }] : [] })) }) });
  const checks = [];
  const triaged = await triageMail({ llm, remember: async () => { throw new Error("Voyage embedding unavailable"); }, check: async (o) => checks.push(o) });
  const get = (id) => readMailSince(new Date(0).toISOString(), 50).find((m) => m.id === id);
  assert.equal(triaged, 2);
  assert.deepEqual([!!get("mt-early").triagedAt, !!get("mt-late").triagedAt, get("mt-block").triagedAt, get("mt-block").triageAttempts], [true, true, null, 0]);
  assert.deepEqual(checks, [{ source: "mail" }]);
});

test("the triage waits on its own model's hold: Claude's budget spent holds a Claude model, not one of Copilot's", async () => {
  const { getConfig } = await import("../../core/config.js");
  const cfg = getConfig(), saved = { mail: cfg.mail, budget: cfg.budget, llm: cfg.llm };
  cfg.llm = { backgroundProvider: "claude" };
  cfg.budget = { ...cfg.budget, dailyUsd: 0 }; // Claude's day spent
  upsertMail({ id: "mt-held", account: "a@x", fromAddr: "Boss <boss@x>", toAddrs: "owner@x", conversationId: null, preview: "p", subject: "held", receivedAt: new Date().toISOString(), importance: "normal", hasAttachments: false, bodyText: "b" });
  const models = [];
  const llm = async ({ model, question }) => { models.push(model); return { text: JSON.stringify({ mails: [...question.matchAll(/<mail id="(m\d+)">/g)].map(([, id]) => ({ id, relevance: "info", summary: "s", facts: [] })) }) }; };
  try {
    cfg.mail = { ...cfg.mail, triageModel: "claude-haiku-5-5" };
    assert.equal(await triageMail({ llm, remember: async () => {}, check: async () => {} }), 0);
    cfg.mail = { ...cfg.mail, triageModel: "copilot:cheap" };
    assert.ok((await triageMail({ llm, remember: async () => {}, check: async () => {} })) >= 1);
    assert.deepEqual(models, ["copilot:cheap"]);
  } finally { Object.assign(cfg, saved); }
});
