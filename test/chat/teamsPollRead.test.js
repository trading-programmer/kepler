// The Teams poll's reads (teams/teams.js readEach): the chats' messages read a few at a time, each answer in its chat's
// place, one chat's failure its own — the chats are then handled in their order as before.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readEach } from "../../teams/teams.js";

test("a few at a time, in order, a failure kept with its chat", async () => {
  let open = 0, most = 0;
  const read = async (n) => {
    open++; most = Math.max(most, open);
    await new Promise((r) => setTimeout(r, 20 + (n % 3) * 10));
    open--;
    if (n === 5) throw new Error("403 Forbidden");
    return n * 10;
  };
  const items = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  const t0 = Date.now();
  const out = await readEach(items, read, 4);
  assert.deepEqual(out.map((o) => o.value ?? o.error.message), [10, 20, 30, 40, "403 Forbidden", 60, 70, 80, 90]);
  assert.equal(most, 4, "never more than four at once");
  assert.ok(Date.now() - t0 < 9 * 30, "side by side, not one after another");
  assert.deepEqual(await readEach([], read), []);
});
