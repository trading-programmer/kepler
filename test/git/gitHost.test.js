// A git host that does not answer (assistant/gitHost.js; GHE down on 2026-09-30): the probe says so once and pumps
// that ask at once share it. The "host" is a local port nothing listens on, so no network is needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { hostOf, gitHostUp } from "../../assistant/gitHost.js";
import { fetchReason, fetchFailureLines } from "../../git/gitActivity.js";

const repo = (origin) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-host-"));
  execFileSync("git", ["init", "-q", dir]);
  if (origin) execFileSync("git", ["-C", dir, "remote", "add", "origin", origin]);
  return dir;
};

test("the host of a remote: scp-like, ssh and https; a Windows path is none", () => {
  assert.equal(hostOf("git@ghe.example.com:acme/web-app.git"), "ghe.example.com");
  assert.equal(hostOf("ssh://git@github.com:22/o/r.git"), "github.com");
  assert.equal(hostOf("https://ghe.example.com/o/r/pull/338"), "ghe.example.com");
  assert.equal(hostOf("C:/Git/local/repo"), null);
});

test("a host that does not answer is down; a repo without a remote has no host to wait for", async () => {
  const local = repo(null);
  assert.deepEqual([(await gitHostUp(local)).up, (await gitHostUp(local)).host], [true, null]);
  const probe = await gitHostUp(repo("https://127.0.0.1:9/nobody.git"));
  assert.deepEqual([probe.up, probe.host], [false, "127.0.0.1"]);
});

test("pumps that ask about a host at once share one probe", async () => {
  const slow = repo("https://127.0.0.2:9/nobody.git");
  const [a, b] = await Promise.all([gitHostUp(slow), gitHostUp(slow)]);
  assert.equal(a, b);          // one ls-remote, one answer
  assert.equal(a.up, false);
});

test("git activity: a failed fetch says its cause once for all repos it hit", () => {
  const e = { message: "Command failed: git -C C:\\x fetch --all --quiet\ngit@ghe.example.com: Permission denied (publickey).\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.",
    stderr: "git@ghe.example.com: Permission denied (publickey).\r\nfatal: Could not read from remote repository.\r\n\r\nPlease make sure you have the correct access rights\r\nand the repository exists.\r\n" };
  assert.equal(fetchReason(e), "git@ghe.example.com: Permission denied (publickey).");
  const names = ["wt-a", "wt-b", "wt-c", "wt-d", "wt-e", "wt-f", "wt-g"];
  assert.deepEqual(fetchFailureLines(new Map([[fetchReason(e), names], ["timed out", ["slow"]]])), [
    "[gitActivity] fetch failed in 7 repos (wt-a, wt-b, wt-c, wt-d, wt-e, wt-f, …): git@ghe.example.com: Permission denied (publickey).",
    "[gitActivity] fetch failed in 1 repo (slow): timed out",
  ]);
});
