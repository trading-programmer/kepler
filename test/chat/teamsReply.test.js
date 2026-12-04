// How an auto-reply goes out (teams/teams.js): signed with the assistant's name, never mistaken for the owner's when it
// comes back, and only while auto-replies are on, when a mention in the batch asks for it, the batch is fresh and the
// chat is not in its cooldown.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import { assistantSignature, signedByAssistant, isAssistantMessage, replyDecision, withThread } from "../../teams/teams.js";

getConfig().identity = { ...getConfig().identity, ownerName: "Alex Morgan", assistantName: "Kepler", language: "en" };

const now = Date.parse("2026-10-25T12:00:00Z");
const msg = (id, content, minutesAgo, from = "colleague-without-profile", name = "Sam Rivera") =>
  ({ id, body: { content }, createdDateTime: new Date(now - minutesAgo * 60_000).toISOString(), from: { user: { id: from, displayName: name } } });

test("the assistant's message is its own by its signature, in any language; a quote of it in the owner's reply is not", () => {
  assert.equal(assistantSignature(), "[Kepler, assistant to Alex Morgan]");
  assert.equal(signedByAssistant("Hi"), "[Kepler, assistant to Alex Morgan]\nHi");
  assert.equal(isAssistantMessage({ body: { content: `<p>${assistantSignature()}<br>Hi</p>` } }), true);
  assert.equal(isAssistantMessage({ body: { content: "<p>[Kepler, Assistent von Alex Morgan]<br>Hallo</p>" } }), true);
  assert.equal(isAssistantMessage({ body: { content: "<p>Hi, I'll look into it</p>" } }), false);
  assert.equal(isAssistantMessage({ body: { content: `<blockquote itemtype="http://schema.skype.com/Reply"><p>${assistantSignature()}<br>Hi</p></blockquote><p>Fine by me</p>` } }), false);
});

test("auto-replies off: nothing is answered; on: a mention anywhere in the batch counts, a stale batch or a chat in its cooldown gets no reply", () => {
  const cfg = getConfig();
  cfg.scanTeamsMessages = { ...cfg.scanTeamsMessages, replyOnMention: true, mentions: ["@kepler"], maxReplyAgeMinutes: 10, cooldownMinutes: 30 };
  const never = () => null;
  const batch = [msg("1", "<p>Quick question</p>", 3), msg("2", "<p>@kepler do you know?</p>", 2)];
  assert.deepEqual(replyDecision(batch, "chat-1", cfg, { now, lastSentAt: never, autoReply: false }), { reply: false, reason: "auto-reply off" });
  const on = { now, lastSentAt: never, autoReply: true };
  assert.deepEqual(replyDecision(batch, "chat-1", cfg, on), { reply: true, mode: "auto", reason: "mention" });
  assert.equal(replyDecision([msg("3", "<p>Quick question</p>", 2)], "chat-1", cfg, on).reply, false);
  // After a downtime: Friday's mention is not answered on Monday.
  assert.deepEqual(replyDecision([msg("4", "<p>@kepler?</p>", 60 * 24 * 3)], "chat-1", cfg, on), { reply: false, mode: "auto", reason: "too old" });
  // The assistant answered there 5 minutes ago.
  const sentFiveMinutesAgo = () => new Date(now - 5 * 60_000).toISOString();
  assert.deepEqual(replyDecision(batch, "chat-1", cfg, { ...on, lastSentAt: sentFiveMinutesAgo }), { reply: false, mode: "auto", reason: "cooldown" });
  assert.equal(replyDecision(batch, "chat-1", cfg, { ...on, lastSentAt: () => new Date(now - 45 * 60_000).toISOString() }).reply, true);
});

test("an auto-reply's turn reads the chat's last messages before the batch, oldest first", () => {
  const earlier = [msg("a", "<p>How is the release going?</p>", 30), msg("b", `<p>${assistantSignature()}<br>On track.</p>`, 29, "owner-id", "Alex Morgan"), msg("c", "<p>@kepler and the billing service?</p>", 1)];
  const batch = [{ msg: earlier[2] }];
  const q = withThread([...earlier].reverse(), batch, "@kepler and the billing service?");
  assert.match(q, /=== EARLIER IN THIS CHAT \(oldest first\) ===\n\[[^\]]+\] Sam Rivera: How is the release going\?\n\[[^\]]+\] Kepler: .*On track\.\n=== END ===\n\n@kepler and the billing service\?$/s);
  assert.equal(withThread([earlier[2]], batch, "@kepler and the billing service?"), "@kepler and the billing service?");
});

test("one declined rerun holds back that run's offer, not every rerun", async () => {
  const { offerKey } = await import("../../assistant/colleague.js");
  const offer = (repo, runId) => ({ action: "rerun_failed_jobs", args: { repo, runId, workflowName: "CI" } });
  // A key of the action alone ("rerun_failed_jobs:") would hold back every re-run.
  assert.equal(offerKey(offer("infra", 123)), "rerun_failed_jobs:infra#123");
  assert.notEqual(offerKey(offer("infra", 123)), offerKey(offer("billing-service", 456)));
});

test("a spoken question ending in its mark still meets its fast path", async () => {
  const { matchIntent } = await import("../../assistant/intentMatcher.js");
  const asked = await matchIntent("Wie spät ist es?");
  assert.equal(asked.matched, true);
});

test("the owner's mentions in a Graph message: the texts naming the owner's id, none for another's or without a known owner", async () => {
  const { ownerMentions } = await import("../../teams/teams.js");
  const msg = { mentions: [{ mentionText: "Alex", mentioned: { user: { id: "me-1" } } }, { mentionText: "Dana", mentioned: { user: { id: "dana-2" } } }] };
  assert.deepEqual(ownerMentions(msg, "me-1"), ["Alex"]);
  assert.equal(ownerMentions(msg, "someone-else"), undefined);
  assert.equal(ownerMentions(msg, null), undefined);
  assert.equal(ownerMentions({}, "me-1"), undefined);
});
