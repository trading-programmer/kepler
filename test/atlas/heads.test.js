// The repos' heads a build is compared by (assistant/atlas/git.js headsOf): read a few repos at a time — one after
// another, 46 repos took 27–29 s —, the same heads in the same order as before. Made-up repos in a temp folder.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { headsOf, mainline, repoDirs, revParse } from "../../assistant/atlas/git.js";

const git = (cwd, args) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=Sam Rivera", "-c", "user.email=sam@example.com", ...args], { cwd, encoding: "utf8" });
let root, other;
// Local main or master, no remote; one a clone, whose mainline is origin/HEAD; a group under a root of its own.
const REPOS = ["api", "web", "billing", "infra", "docs", { root: "", repos: ["mobile", "ops"] }];
before(() => {
  root = mkdtempSync(join(tmpdir(), "atlas-heads-")).replace(/\\/g, "/");
  other = `${root}/elsewhere`;
  mkdirSync(other);
  REPOS[5].root = other;
  const make = (dir, branch, commits) => {
    mkdirSync(dir);
    git(dir, ["init", "-q"]);
    git(dir, ["symbolic-ref", "HEAD", `refs/heads/${branch}`]);
    for (let i = 0; i < commits; i++) git(dir, ["commit", "-q", "--allow-empty", "-m", `change ${i}`]);
  };
  make(`${root}/api`, "main", 2);
  make(`${root}/web`, "master", 1);
  make(`${root}/billing`, "main", 3);
  make(`${root}/infra`, "master", 2);
  git(root, ["clone", "-q", `${root}/api`, `${root}/docs`]);
  git(`${root}/docs`, ["commit", "-q", "--allow-empty", "-m", "local only"]); // ahead of origin: the head is origin's
  make(`${other}/mobile`, "main", 1);
  make(`${other}/ops`, "master", 4);
});
after(() => rmSync(root, { recursive: true, force: true }));

test("the heads read a few at a time are the heads read one after another, in the entries' order", async () => {
  const before = {};
  for (const [repo, dir] of repoDirs(root, REPOS)) before[repo] = await revParse(dir, await mainline(dir));
  const heads = await headsOf(root, REPOS, { limit: 3 });
  assert.equal(JSON.stringify(heads), JSON.stringify(before));
  assert.deepEqual(Object.keys(heads), ["api", "web", "billing", "infra", "docs", "mobile", "ops"]);
  assert.equal(heads.docs, heads.api, "a clone's mainline is origin's");
  assert.ok(Object.values(heads).every((h) => /^[0-9a-f]{40}$/.test(h)));
});

test("at most `limit` at once, the order kept however they finish; a repo that fails fails the read", async () => {
  let now = 0, most = 0;
  const head = async (dir) => {
    now++; most = Math.max(most, now);
    await new Promise((r) => setTimeout(r, dir.endsWith("/api") ? 30 : 5)); // the first finishes last
    now--;
    return `head of ${dir.slice(dir.lastIndexOf("/") + 1)}`;
  };
  const heads = await headsOf(root, REPOS, { limit: 3, head });
  assert.equal(most, 3);
  assert.deepEqual(Object.entries(heads), ["api", "web", "billing", "infra", "docs", "mobile", "ops"].map((r) => [r, `head of ${r}`]));
  await assert.rejects(headsOf(root, [...REPOS, "gone"]), /gone/);
});
