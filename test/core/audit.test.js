// The audit log (core/db/audit.js): written in error paths — a background task's catch, the process's
// unhandledRejection and uncaughtException handlers —, so a database too busy for the row must never throw there
// ("database is locked" in the bg catch, again in the rejection handler, exit 1).
import { test } from "node:test";
import assert from "node:assert/strict";
import { insertAudit, readRecentAudit, writeUnlessBusy, readChatList, updateAuditPayloadByMessageId } from "../../core/db/audit.js";

const sqliteError = (code) => Object.assign(new Error(code === "SQLITE_BUSY" ? "database is locked" : "no such table: audit_log"), { code });

test("a write the database is busy or locked for is lost with a warning, not thrown; any other error still throws", () => {
  const said = [];
  for (const code of ["SQLITE_BUSY", "SQLITE_LOCKED"]) writeUnlessBusy(() => { throw sqliteError(code); }, "bg-error", (m) => said.push(m));
  assert.equal(said.length, 2);
  assert.match(said[0], /bg-error not written, the database was busy: database is locked/);
  assert.throws(() => writeUnlessBusy(() => { throw sqliteError("SQLITE_ERROR"); }, "bg-error", (m) => said.push(m)), /no such table/);
  assert.equal(said.length, 2);
});

test("an audit row is written as before", () => {
  insertAudit({ action: "audit-probe", sender: "test" });
  assert.ok(readRecentAudit(5).some((e) => e.action === "audit-probe" && e.sender === "test"));
});

test("the chat list is read again only when a chat's audit row is written or completed; its rows cannot be changed", () => {
  const since = new Date(Date.now() - 30 * 86400_000).toISOString();
  insertAudit({ action: "group-message", chatId: "chat-cache-1", sender: "Jane", messageId: "m-cache-1", message: "Hi" });
  const first = readChatList({ sinceIso: since });
  assert.equal(first.find((c) => c.chatId === "chat-cache-1").messageCount, 1);
  assert.equal(readChatList({ sinceIso: since }), first, "the same rows, not read again");
  assert.equal(readChatList({ sinceIso: new Date(Date.parse(since) + 60_000).toISOString() }), first, "a later minute of the same day: the same");
  insertAudit({ action: "bg-error", sender: "teams-poll" }); // no chat: the list stays
  assert.equal(readChatList({ sinceIso: since }), first);
  insertAudit({ action: "group-message", chatId: "chat-cache-1", sender: "Jane", message: "Again" });
  const second = readChatList({ sinceIso: since });
  assert.notEqual(second, first);
  assert.equal(second.find((c) => c.chatId === "chat-cache-1").messageCount, 2);
  updateAuditPayloadByMessageId("m-cache-1", { chatTopic: "Release" });
  const third = readChatList({ sinceIso: since });
  assert.equal(third.find((c) => c.chatId === "chat-cache-1").chatTopic, "Release");
  assert.throws(() => { third[0].lastMessage = "changed"; }, TypeError, "a cached row is frozen");
});
