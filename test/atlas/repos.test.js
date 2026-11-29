// The atlas's repos under several roots (assistant/atlas/git.js repoDirs): ACME's lie under C:/Git/Work/ACME, Fleet's
// under C:/Git/Work/FLEET, and one atlas learns on both. The synthetic world (synthetic.mjs) split
// across two roots is the world of one. core/db.js is in memory under node --test.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getConfig } from "../../core/config.js";
import { readAtlasFiles, readAtlasNodes } from "../../core/db.js";
import { REPO_ROOT } from "../../core/workspace.js";
import { repoDirs, repoNames } from "../../assistant/atlas/git.js";
import { isAtlasNote, reposOfFact } from "../../assistant/atlas/links.js";
import { loadWorld } from "../../assistant/atlas/world.js";
import { createSyntheticWorld, REPOS } from "./synthetic.mjs";

// This PC's data/config.json atlas.repos, read when the atlas loads: before the profile's atlasRepos.
const atlasConfig = getConfig().atlas;
getConfig().atlas = { ...atlasConfig, dailyBudgetUsd: 0, repos: ["ai-service", { root: "D:/Work/FLEET", repos: ["fleet-api", "fleet-version"] }] };
const atlas = await import("../../assistant/atlas/index.js");

let base, one, two;
before(() => {
  base = mkdtempSync(join(tmpdir(), "atlas-roots-")).replaceAll("\\", "/");
  one = `${base}/one`; two = `${base}/two`;
});
after(() => {
  getConfig().atlas = atlasConfig;
  rmSync(base, { recursive: true, force: true });
});

test("an entry is a name under the root or a group under a root of its own; a name twice or a bad group throws", () => {
  assert.deepEqual([...repoDirs("C:/R", ["a", { root: "C:/C", repos: ["b", "c"] }])], [["a", "C:/R/a"], ["b", "C:/C/b"], ["c", "C:/C/c"]]);
  assert.deepEqual(repoNames(["a", { root: "C:/C", repos: ["b"] }]), ["a", "b"]);
  assert.throws(() => repoDirs("C:/R", ["a", { root: "C:/C", repos: ["a"] }]), /listed twice: C:\/R\/a, C:\/C\/a/);
  assert.throws(() => repoDirs("C:/R", [{ repos: ["a"] }]), /a name or \{ root, repos: \[names\] \}/);
});

test("the config's repos go before the profile's, a group's under its root", () => {
  assert.deepEqual(atlas.ATLAS_REPOS, ["ai-service", "fleet-api", "fleet-version"]);
  assert.equal(atlas.ATLAS_REPO_DIRS.get("ai-service"), `${REPO_ROOT}/ai-service`);
  assert.equal(atlas.ATLAS_REPO_DIRS.get("fleet-api"), "D:/Work/FLEET/fleet-api");
  assert.equal(atlas.atlasCheckouts(), `${REPO_ROOT} (ai-service) and D:/Work/FLEET (fleet-api, fleet-version)`);
});

test("a world split across two roots is the world of one", async () => {
  createSyntheticWorld(one);
  const whole = await loadWorld(one, REPOS);
  mkdirSync(two);
  renameSync(`${one}/web`, `${two}/web`);
  const split = await loadWorld(one, ["api", { root: two, repos: ["web"] }]);
  assert.deepEqual(Object.keys(split.repos), REPOS);
  assert.equal(split.repos.web.cwd, `${two}/web`);
  assert.deepEqual(split.commits.map((c) => c.sha), whole.commits.map((c) => c.sha));
  const files = (w) => Object.fromEntries(Object.entries(w.files).map(([r, s]) => [r, [...s].sort()]));
  assert.deepEqual(files(split), files(whole));
});

test("a run fetches, builds and writes repos from two roots", async () => {
  const r = await atlas.runAtlas({ root: one, repos: ["api", { root: two, repos: ["web"] }], fetch: true, backtest: false, shouldContinue: () => false });
  assert.ok(r.stats, "built");
  assert.deepEqual([...new Set(readAtlasNodes().map((n) => n.repo))].sort(), REPOS);
  assert.deepEqual([...new Set(readAtlasFiles().map((f) => f.repo))].sort(), REPOS);
});

test("a note of a repo under a root of its own is about the atlas, and a fact naming it is about that repo", () => {
  const entries = ["ai-service", { root: "C:/Git/Work/FLEET", repos: ["fleet-api"] }];
  assert.equal(isAtlasNote("project:c--git-work-fleet-fleet-api", entries, "C:/Git/Work/ACME"), true);
  assert.equal(isAtlasNote("project:c--git-work-acme-ai-service", entries, "C:/Git/Work/ACME"), true);
  assert.equal(isAtlasNote("project:c--git-work-acme-fleet-api", entries, "C:/Git/Work/ACME"), false);
  assert.deepEqual([...reposOfFact({ content: "fleet-api: the patch endpoint moved.", entities: [] }, entries)], ["fleet-api"]);
});
