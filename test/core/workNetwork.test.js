// The work network check (background.js): a gated task asks for the network as it is now. A machine that slept on the
// work network and woke without it must not run its gated tasks on the answer from before the sleep while the check is
// still under way.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { checkWorkNetwork, workNetworkNow, isWorkNetworkUp } from "../../background.js";
import { getMeta } from "../../core/db.js";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "ignore" });

test("a task asking while a check is under way gets that check's answer", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "work-net-"));
  const origin = path.join(dir, "origin"), clone = path.join(dir, "clone");
  fs.mkdirSync(origin);
  git(origin, "init", "-q");
  git(origin, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "c");
  git(dir, "clone", "-q", origin, clone);
  try {
    assert.equal(await checkWorkNetwork({ kind: "git", url: origin }), true);
    assert.equal(isWorkNetworkUp(), true);

    fs.renameSync(origin, `${origin}-gone`); // the work network is gone
    const check = checkWorkNetwork({ kind: "git", url: origin });
    assert.equal(await workNetworkNow(), false);
    assert.equal(await check, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a check that fails is asked once more, longer, before the network counts as gone", async () => {
  // One slow ls-remote must not flip the network down and up again.
  const asked = [];
  const slowOnce = async (repo, timeout) => { asked.push(timeout); return asked.length > 1; };
  assert.equal(await checkWorkNetwork("C:/any", slowOnce), true);
  assert.deepEqual(asked, [5000, 15000]);
  const gone = async (repo, timeout) => { asked.push(timeout); return false; };
  assert.equal(await checkWorkNetwork("C:/any", gone), false);
  assert.equal(isWorkNetworkUp(), false);
});

// The watchdog rounds read it from kv_meta (they may not import background.js): off the work network a survey would call
// its services down. Written as it changes, not on every check.
test("the network's state is kept in kv_meta as it changes, for the watchdog rounds", async () => {
  const state = () => JSON.parse(getMeta("workNetwork") ?? "null");
  await checkWorkNetwork("C:/any", async () => true);
  assert.equal(state().up, true);
  const at = state().at;
  await new Promise((r) => setTimeout(r, 5));
  await checkWorkNetwork("C:/any", async () => true);
  assert.equal(state().at, at, "unchanged: not written again");
  await checkWorkNetwork("C:/any", async () => false);
  assert.equal(state().up, false);
});
