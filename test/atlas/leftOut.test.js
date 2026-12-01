// Commits that teach the atlas nothing stay out of what it learns and of its activity (assistant/atlas/world.js
// leftOut): a bot's, and a release's bookkeeping alone. On 2026-12-01 a monitoring repo's version bumps by a CI bot made
// its root the atlas's busiest unit. A world of one repo in a temp folder; the authors are made up.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "../../assistant/atlas/build.js";
import { leftOut, loadWorld } from "../../assistant/atlas/world.js";

const ALICE = ["Alice Example", "alice@example.com"];
const CI_BOT = ["ci-builder[bot]", "12345+ci-builder[bot]@users.noreply.example.com"];
const DEPS_BOT = ["Deps Updater", "deps-updater[bot]@example.com"];
const RELEASER = ["Release Service", "svc-release@example.com"];

let root;
before(() => {
  root = mkdtempSync(join(tmpdir(), "atlas-leftout-"));
  const cwd = join(root, "app");
  mkdirSync(cwd);
  const git = (args, date, [name, mail] = ALICE) => execFileSync("git", ["-C", cwd, ...args], { env: { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: mail,
    GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: mail, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  git(["init", "-q"], "2026-11-01T10:00:00Z");
  git(["symbolic-ref", "HEAD", "refs/heads/main"], "2026-11-01T10:00:00Z");
  const commit = (date, subject, files, who = ALICE) => {
    for (const [p, content] of Object.entries(files)) { mkdirSync(dirname(join(cwd, p)), { recursive: true }); writeFileSync(join(cwd, p), content); }
    git(["add", "-A"], date, who);
    git(["commit", "-q", "-m", subject], date, who);
  };
  commit("2026-11-02T10:00:00Z", "Start", { "a/x.js": "1", "b/y.js": "1", "c/z.js": "1", "CHANGELOG.md": "# 0.1.0\n", ".cz.yaml": "version: 0.1.0\n" });
  commit("2026-11-03T10:00:00Z", "a with b", { "a/x.js": "2", "b/y.js": "2" });
  commit("2026-11-04T10:00:00Z", "a with b again", { "a/x.js": "3", "b/y.js": "3" });
  // What the bots did: a with c, three times — never learned.
  commit("2026-11-20T10:00:00Z", "chore: format", { "a/x.js": "4", "c/z.js": "2" }, CI_BOT);
  commit("2026-11-21T10:00:00Z", "chore(deps): bump", { "a/x.js": "5", "c/z.js": "3" }, DEPS_BOT);
  commit("2026-11-22T10:00:00Z", "chore: sync", { "a/x.js": "6", "c/z.js": "4" }, RELEASER);
  // Version bumps: the changelog and the version file alone, twice.
  commit("2026-11-23T10:00:00Z", "bump: version 0.1.0 → 0.1.1", { "CHANGELOG.md": "# 0.1.1\n", ".cz.yaml": "version: 0.1.1\n" });
  commit("2026-11-24T10:00:00Z", "bump: version 0.1.1 → 0.1.2", { "CHANGELOG.md": "# 0.1.2\n", ".cz.yaml": "version: 0.1.2\n" });
  // A change with its changelog line is a change.
  commit("2026-11-25T10:00:00Z", "b with its changelog", { "b/y.js": "4", "CHANGELOG.md": "# 0.1.2\n- b\n" });
  git(["update-ref", "refs/remotes/origin/main", "main"], "2026-11-25T10:00:00Z");
});
after(() => rmSync(root, { recursive: true, force: true }));

test("a bot's commit and release bookkeeping alone are left out; a change with its changelog line is not", () => {
  const c = (author, authorName, files) => ({ author, authorName, files });
  assert.equal(leftOut(c("41898282+github-actions[bot]@users.noreply.github.com", "github-actions[bot]", ["src/a.js"])), "bot");
  assert.equal(leftOut(c("bot@example.com", "dependabot[bot]", ["package.json"])), "bot");
  assert.equal(leftOut(c("svc-release@example.com", "Release Service", ["src/a.js"]), new Set(["svc-release@example.com"])), "bot");
  assert.equal(leftOut(c("ci@example.com", "Build Agent", ["src/a.js"]), new Set(["build agent"])), "bot");
  assert.equal(leftOut(c("alice@example.com", "Alice Example", [".cz.yaml", "CHANGELOG.md"])), "bookkeeping");
  assert.equal(leftOut(c("alice@example.com", "Alice Example", ["packages/core/CHANGELOG.md", "packages/core/package-lock.json"])), "bookkeeping");
  assert.equal(leftOut(c("alice@example.com", "Alice Example", ["VERSION"])), "bookkeeping");
  assert.equal(leftOut(c("alice@example.com", "Alice Example", ["CHANGELOG.md", "src/a.js"])), null);
  assert.equal(leftOut(c("alice@example.com", "Alice Example", ["package.json", "CHANGELOG.md"])), null); // a manifest is code
  assert.equal(leftOut(c("alice@example.com", "Alice Example", ["docs/changelog-format.md"])), null);
});

test("a build learns nothing from them and counts no activity for them; the world without a filter has them all", async () => {
  const r = await build({ root, repos: ["app"], botAuthors: [" SVC-Release@example.com "], today: "2026-11-25" });
  assert.deepEqual(r.stats.leftOut, { bot: 3, bookkeeping: 2 });
  assert.equal(r.stats.commits, 4);
  const pair = (a, b) => r.edges.find((e) => [e.a, e.b].sort().join("|") === [a, b].sort().join("|"));
  assert.ok(pair("code:app/a", "code:app/b")?.together > 0, "a and b changed together");
  assert.equal(pair("code:app/a", "code:app/c").support, 1, "a with c: the start's, none of the bots' three");
  const node = Object.fromEntries(r.nodes.map((n) => [n.key, n]));
  assert.deepEqual([node["code:app/a"].commits, node["code:app/a"].week, node["code:app/c"].commits], [3, 0, 1]);
  // The root's files: the version file the start's only, the changelog the start's and the change's, none of the bumps.
  assert.deepEqual([node["code:app/(root) (own files)"].commits, node["code:app/(root) (own files)"].lastChangedAt], [1, "2026-11-02"]);
  assert.deepEqual([node["code:app/(root) (docs)"].commits, node["code:app/(root) (docs)"].week], [2, 1]);
  assert.equal(r.recent.length, 4, "the hints are scored on the people's commits only");

  // The reference's world (test/atlas/golden.test.js) is unfiltered.
  const whole = await loadWorld(root, ["app"]);
  assert.deepEqual([whole.commits.length, whole.leftOut], [9, {}]);
});
