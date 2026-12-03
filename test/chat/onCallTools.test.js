// The watchdog's findings from the chat (assistant/tools/oncall.js), the plugin that registers them, and the rule that a
// claimed action is a tool call's (assistant/chatAgent.js). core/db.js is in memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import { insertRound, updateRound, getRound, activeIgnores, raisedAlerts } from "../../brain/modules/onCall/store.js";
import { answerRound } from "../../brain/modules/onCall/alert.js";
import onCallTools from "../../assistant/tools/oncall.js";
import { coreTools } from "../../assistant/tools/index.js";
import { buildContext } from "../../assistant/chatAgent.js";
import activateWatchdog from "../../plugins/watchdog/server.js";

getConfig().identity = { ...(getConfig().identity ?? {}), ownerName: "Alex Morgan", language: "en" };

const tool = (name) => onCallTools.find((t) => t.name === name).handler;
const read = tool("readOnCallFindings");
const answer = tool("answerOnCallFinding");

const alerted = (title, kind = "incident") => {
  const id = insertRound({ kind: "outlier", trigger: { outliers: [] }, runId: null });
  updateRound(id, { state: "alerted", alertedAt: new Date().toISOString(), verdictJson: JSON.stringify({ alert: true, kind, confidence: "high", scope: "eu prod", title, message: `${title}, seen by the round` }) });
  return id;
};
const ignoreOf = (id) => activeIgnores().find((i) => i.roundId === id);

test("an alerted finding is listed as open until answered; a running round is no finding", async () => {
  const id = alerted("Stores opened to the network");
  const running = insertRound({ kind: "outlier", trigger: { outliers: [] }, runId: null });
  assert.match(await read({}), new RegExp(`Open \\(\\d+\\):[\\s\\S]*#${id} .*incident \\[eu prod\\]: Stores opened to the network[\\s\\S]*Answered`));
  assert.match(await answer({ round: running, answer: "ok" }), /No watchdog finding/);
  assert.equal(getRound(running).answer, null);
});

test("OK from the chat answers the finding as the card would", async () => {
  const id = alerted("Queue depth rising");
  assert.match(await answer({ round: id, answer: "ok" }), new RegExp(`#${id} answered: OK\\. Its card is gone`));
  const r = getRound(id);
  assert.equal(r.answer, "ok");
  assert.ok(r.answeredAt);
  assert.match(await read({}), new RegExp(`Answered[\\s\\S]*#${id} .*→ OK`));
  assert.equal(ignoreOf(id), undefined);
});

test("an ignore for some days ends then; one without days holds for good", async () => {
  const twoWeeks = alerted("Certificate expiring");
  assert.match(await answer({ round: twoWeeks, answer: "ignore", days: 14 }), /ignored until \d{4}-\d{2}-\d{2} — no round alerts on it again/);
  const until = Date.parse(ignoreOf(twoWeeks).until);
  assert.ok(Math.abs(until - (Date.now() + 14 * 86_400_000)) < 60_000);
  const forGood = alerted("Old function app");
  assert.match(await answer({ round: forGood, answer: "ignore" }), /ignored for good/);
  assert.equal(ignoreOf(forGood).until, null);
  assert.match(await read({}), /Active ignores[\s\S]*\[eu prod\] Certificate expiring — .* — until \d{4}-\d{2}-\d{2}/);
});

// OK on the card, then "I don't care about these" in the chat.
test("a finding already answered takes an ignore with its reason, and nothing else", async () => {
  const id = alerted("Stores public");
  await answer({ round: id, answer: "ok" });
  assert.match(await answer({ round: id, answer: "false-alarm" }), /already answered \(OK\); nothing changed/);
  assert.equal(getRound(id).answer, "ok");
  assert.match(await answer({ round: id, answer: "ignore", reason: "these stores do not matter" }), /was already answered \(OK\); now ignored for good/);
  assert.equal(ignoreOf(id).reason, "these stores do not matter");
});

// Read as words, "Ignore: 3 days of noise" would be an ignore for three days.
test("an answer from the chat is not read again: a reason that starts like a time stays a reason", async () => {
  const id = alerted("Login errors");
  const kept = [];
  await answerRound(id, { answer: "ignore", reason: "3 days of noise after the release" }, { remember: async (f) => kept.push(f) });
  assert.equal(ignoreOf(id).until, null);
  assert.equal(ignoreOf(id).reason, "3 days of noise after the release");
  assert.match(kept[0], /3 days of noise after the release/);
});

test("the findings are the owner's: a colleague's turn has neither tool; the plugin registers the answer as outward and runs the tick", async () => {
  for (const t of onCallTools) assert.equal(t.ownerOnly, true, t.name);
  for (const n of ["readOnCallFindings", "answerOnCallFinding"]) assert.ok(!coreTools().some((t) => t.name === n), n);
  const tools = [], tasks = [];
  const feeds = [];
  await activateWatchdog({ tool: (t) => tools.push(t), task: (t) => tasks.push(t), feed: (f) => feeds.push(f) });
  assert.deepEqual(tools.map((t) => [t.name, t.outward]), [["readOnCallFindings", false], ["answerOnCallFinding", true]]);
  assert.deepEqual(tasks.map((t) => [t.name, t.every]), [["tick", 60]]);
  assert.deepEqual(feeds.map((f) => f.key), ["watchdog"]); // its alerts and outliers in the live feed (the wire plugin)
});

test("the owner's channels are told a claimed action is a tool call's; a colleague's turn is not", async () => {
  const dash = await buildContext("Hi", { chatId: "dashboard:owner", senderName: "Alex Morgan", skipMemory: true });
  const voice = await buildContext("Hi", { chatId: "dashboard:owner", senderName: "Alex Morgan", voice: true, skipMemory: true });
  const teams = await buildContext("Hi", { chatId: "19:abc@unq.gbl.spaces", senderName: "Sam Rivera", skipMemory: true });
  for (const p of [dash.staticPrompt, dash.fullPrompt, voice.staticPrompt]) assert.match(p, /no tool call, no such claim/);
  assert.doesNotMatch(teams.fullPrompt, /no tool call, no such claim/);
});

test("the alerts the watchdog raised: sent or held to be sent, never a quiet round's verdict or one answered as a false alarm", () => {
  alerted("Billing API 5xx");
  const quiet = insertRound({ kind: "outlier", trigger: { outliers: [] }, runId: null });
  updateRound(quiet, { state: "quiet", verdictJson: JSON.stringify({ alert: true, confidence: "low", title: "Queue backlog" }) });
  const wrong = alerted("Login fails");
  updateRound(wrong, { answer: "wrong", answeredAt: new Date().toISOString() });
  const titles = raisedAlerts({ since: new Date(Date.now() - 60_000).toISOString() }).map((r) => r.verdict.title);
  assert.ok(titles.includes("Billing API 5xx"), titles.join(", "));
  assert.ok(!titles.includes("Queue backlog") && !titles.includes("Login fails"), titles.join(", "));
});
