// The Teams feed (core/db/audit.js readTeamsFeed) the embeddings sync reads every minute: json_extract over every audit
// row, filtered by time in JS, would hold the event loop for seconds on a big log. In-memory database.
import { test } from "node:test";
import assert from "node:assert/strict";
import db, { insertAudit, readTeamsFeed } from "../../core/db.js";

const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

test("the feed is read by the action column, from the watermark on, newest first", () => {
  db.prepare(`DELETE FROM audit_log`).run();
  insertAudit({ ts: at(90), action: "sent", chatId: "c1", message: "old" });
  insertAudit({ ts: at(5), action: "skipped-manual", chatId: "c1", message: "new" });
  insertAudit({ ts: at(4), action: "httpSlow", message: "no Teams message" });
  insertAudit({ ts: at(3), action: "group-mention", chatId: "c2", message: "newer" });

  assert.deepEqual(readTeamsFeed(500, at(10)).map((r) => r.message), ["newer", "new"]);
  assert.deepEqual(readTeamsFeed(500).map((r) => r.message), ["newer", "new", "old"], "no watermark: the newest, at any age");
  assert.deepEqual(readTeamsFeed(1).map((r) => r.message), ["newer"]);

  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT payload FROM audit_log WHERE action IN ('sent', 'empty') AND ts >= ? ORDER BY id DESC LIMIT 5`)
    .all(at(10)).map((r) => r.detail).join(" | ");
  assert.match(plan, /idx_audit_action_ts \(action=\? AND ts>\?\)/, plan);
});
