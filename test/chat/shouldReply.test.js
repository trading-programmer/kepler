// Whether the assistant answers a chat message on its own (assistant/chatAgent.js shouldReply): a mention is an @-address only.
// The senders here have no profile, so without a mention nothing is answered; the config changes in memory only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import { shouldReply } from "../../assistant/chatAgent.js";

const msg = (content) => ({ from: { user: { id: "test-sender-without-profile" } }, body: { content } });

test("a sentence naming Kepler is no mention, even with the plain name in the mentions", () => {
  const cfg = getConfig();
  cfg.scanTeamsMessages = { ...cfg.scanTeamsMessages, replyOnMention: true, mentions: ["@kepler", "kepler"] };
  assert.equal(shouldReply(msg("<p>Your KEPLER would not do it any differently, would it?</p>")).reply, false);
  assert.equal(shouldReply(msg("<p>mail to kepler@example.com</p>")).reply, false);
  assert.equal(shouldReply(msg("<p>see @kepler-docs</p>")).reply, false);
});

test("an @-address is a mention, in any case and anywhere in the text", () => {
  const cfg = getConfig();
  cfg.scanTeamsMessages = { ...cfg.scanTeamsMessages, replyOnMention: true, mentions: ["@kepler"] };
  assert.deepEqual(shouldReply(msg("<p>@Kepler can you take a look?</p>")), { reply: true, mode: "auto", reason: "mention" });
  assert.equal(shouldReply(msg("<p>quick question for @kepler.</p>")).reply, true);
  cfg.scanTeamsMessages.replyOnMention = false;
  assert.equal(shouldReply(msg("<p>@kepler can you take a look?</p>")).reply, false);
});
