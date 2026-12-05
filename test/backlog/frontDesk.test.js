// The front desk answers backlog moves itself (assistant/chatAgent.js frontDeskAddendum): it needs every backlog tool,
// or it tells the owner one is missing (live 2026-12-05: it could add and read a story but not tick one off).
import { test } from "node:test";
import assert from "node:assert/strict";
import backlogTools from "../../assistant/tools/backlog.js";

test("every backlog tool is in the front desk's fast lane", () => {
  assert.deepEqual(backlogTools.filter((t) => !t.fastLane).map((t) => t.name), []);
});
