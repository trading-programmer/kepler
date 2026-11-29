// What the session miner asks of a transcript (brain/modules/sessionMiner): at most five facts, the most durable first.
// Without a limit the model lists its facts in the session's order, and the cut to five would drop the conclusions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SYSTEM_INSTRUCTION, MAX_FACTS, extractText, validDaysOf } from "../../brain/modules/sessionMiner/index.js";

test("the miner asks for at most the facts it keeps, the most durable first", () => {
  assert.equal(MAX_FACTS, 5);
  assert.match(SYSTEM_INSTRUCTION, new RegExp(`at most ${MAX_FACTS} facts, the most durable first`));
});

// Kepler's notes on a hosted session's first task (assistant/sessionPrimer.js) stand in the owner's turn: read as the
// owner's, the net's own facts would be mined back into it.
test("Kepler's notes in a session's first turn are not read as the owner's words", () => {
  const turn = JSON.stringify({ type: "user", message: { role: "user", content: [
    { type: "text", text: "<kepler_notes>\nKepler's notes that may bear on this (as of 2026-11-17, verify before relying on them):\n- The billing gateway rejects refunds. (oncall, 2026-11-13)\n</kepler_notes>" },
    { type: "text", text: "Fix the refund failures in billing-service" },
  ] } });
  assert.equal(extractText(turn), "OWNER: Fix the refund failures in billing-service");
});

// "901/906 tests passing" or "SDK upgraded to 0.3.332" is no lasting knowledge. The model says how long a snapshot stays
// useful; addMemory sets it.
test("a snapshot fact carries the days it stays useful; durable knowledge and junk carry none", () => {
  assert.match(SYSTEM_INSTRUCTION, /"validDays"/);
  assert.match(SYSTEM_INSTRUCTION, /how many tests pass, which version something runs/);
  assert.equal(validDaysOf({ text: "901/906 tests pass", validDays: 7 }), 7);
  assert.equal(validDaysOf({ text: "x", validDays: 2.5 }), 3);
  assert.equal(validDaysOf({ text: "x", validDays: 9000 }), 365);
  for (const v of [null, undefined, 0, -3, "7", "soon"]) assert.equal(validDaysOf({ text: "x", validDays: v }), null, String(v));
});
