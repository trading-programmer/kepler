// The repo list (git/repoRegistry.js): walked at once on the first ask, then kept; past its time an ask gets the list
// kept and starts an asynchronous walk whose list the next ask gets — the loop never waits on a walk again.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRepoList } from "../../git/repoRegistry.js";

test("first ask walks at once; past its time the kept list answers and a walk behind it brings the new one", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "repolist-"));
  const repo = (p) => fs.mkdirSync(path.join(root, p, ".git"), { recursive: true });
  repo("a"); repo("group/b"); fs.mkdirSync(path.join(root, "node_modules/x/.git"), { recursive: true });
  fs.mkdirSync(path.join(root, "wt")); fs.writeFileSync(path.join(root, "wt", ".git"), "gitdir: C:/x/main/.git/worktrees/wt\n");
  let t = 0;
  const list = createRepoList({ roots: [root], ttlMs: 1000, now: () => t });
  assert.deepEqual(list.list().map((r) => [r.name, r.worktreeOf ?? null]), [["a", null], ["b", null], ["wt", "main"]]);
  repo("c");
  t = 500;
  assert.equal(list.list().length, 3, "within its time: the list kept");
  t = 1500;
  const old = list.list();
  assert.equal(old.length, 3, "past its time: still the list kept, at once");
  await list.refresh(); // the walk the ask started
  assert.deepEqual(list.list().map((r) => r.name), ["a", "b", "c", "wt"]);
});

import { sharedReads } from "../../git/state.js";

test("one read for every ask at once, kept a moment; forgotten, the next ask reads again; a failed one is not kept", async () => {
  let t = 0, runs = 0, release;
  const reads = sharedReads({ keepMs: 5000, now: () => t });
  const slow = () => { runs++; return new Promise((r) => { release = () => r(runs); }); };
  const tick = () => new Promise((r) => setImmediate(r)); // the read starts on the next turn
  const a = reads.read("billing-service", slow), b = reads.read("billing-service", slow);
  await tick(); release();
  assert.deepEqual([await a, await b, runs], [1, 1, 1], "two asks at once: one read");
  t = 3000;
  assert.equal(await reads.read("billing-service", slow), 1, "within keepMs: the same answer");
  reads.forget("billing-service");
  const c = reads.read("billing-service", slow); await tick(); release();
  assert.equal(await c, 2, "forgotten (a write): read again");
  t = 9000;
  const d = reads.read("billing-service", slow); await tick(); release();
  assert.equal(await d, 3, "past keepMs: read again");
  await assert.rejects(reads.read("x", () => Promise.reject(new Error("boom"))), /boom/);
  assert.equal(await reads.read("x", async () => "fine"), "fine", "a failed read is not kept");
});
