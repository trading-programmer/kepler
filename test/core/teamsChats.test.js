// Which Teams chat is a group (core/db/audit.js isGroupChat): a topic, or a thread — but a 1:1 with someone outside
// the tenant is a thread too (19:uni01_…@thread.v2), and it is still a 1:1. core/db.js is in memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isGroupChat } from "../../core/db.js";

test("a group chat has a topic or is a thread; a federated 1:1 (uni01) is no group", () => {
  assert.equal(isGroupChat("19:a82fe9b5-4c4c_fdc79c75@unq.gbl.spaces", null), false);   // a 1:1 in the tenant
  assert.equal(isGroupChat("19:9c1b2d3e4f@thread.v2", null), true);                       // an unnamed group
  assert.equal(isGroupChat("19:9c1b2d3e4f@thread.v2", "ACME DevOps"), true);
  assert.equal(isGroupChat("19:uni01_53cfb536mpycgmvhzdubloapt6l@thread.v2", null), false); // a federated 1:1
  assert.equal(isGroupChat("19:uni01_53cfb536@thread.v2", "Topic"), true);                 // a topic is a group's
});
