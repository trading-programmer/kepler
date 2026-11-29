// A lookup that names what the atlas does not cover says so (mcp/knowledgeTools.mjs notCovered) instead of answering
// with the nearest units of its repos. core/db.js is in memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import db from "../../core/db/connection.js";
import { replaceAtlasGraph } from "../../core/db.js";
import { atlasHasPath, invalidateAtlas } from "../../assistant/atlas/index.js";
import { atlasLookup, notCovered } from "../../mcp/knowledgeTools.mjs";

const repos = ["billing-service", "web-app", "fleet-api"];
const known = ["/billing-service/acme.billing/src/core/xrd/xrdclient.cs/", "/web-app/src/app/state.ts/"];
const hasPath = (p) => known.some((f) => f.includes(`/${p}/`));

test("paths to files no repo of the atlas has are not covered; a file it has, under any path to it, is", () => {
  assert.equal(notCovered("core/dbMaintenance.js incremental vacuum", { repos, hasPath }), "core/dbMaintenance.js: in no repo of the atlas");
  assert.equal(notCovered("Git station state (git/state.js, vscode-extension/media/git.js)", { repos, hasPath }),
    "git/state.js, vscode-extension/media/git.js: in no repo of the atlas");
  assert.equal(notCovered("C:/Git/Private/Kepler/core/db.js", { repos, hasPath }), "C:/Git/Private/Kepler/core/db.js: in no repo of the atlas");
  assert.equal(notCovered("XrdClient.cs retries", { repos, hasPath }), null);
  // A bare name is no path: RunTerraformingForStage, which the atlas knows, writes a stage-state.json no repo holds.
  assert.equal(notCovered("RunTerraformingForStage state check stage-state.json", { repos, hasPath }), null);
  assert.equal(notCovered("C:\\Git\\Work\\ACME\\billing-service\\Acme.Billing\\src\\Core\\XRD\\XrdClient.cs", { repos, hasPath }), null);
  assert.equal(notCovered("billing-service/Acme.Billing/src/Core/XRD", { repos, hasPath }), null, "a folder names no file");
  assert.equal(notCovered("XRD gate client", { repos, hasPath }), null);
  assert.equal(notCovered("see https://github.example.com/x/y.json", { repos, hasPath }), null);
});

test("a repo the atlas does not cover is not covered; a part or a worktree of one it has is", () => {
  assert.equal(notCovered("assistant/sessionHost.js", { repo: "Kepler", repos, hasPath }), "Kepler is not in the atlas");
  assert.equal(notCovered("upload page", { repo: "web", repos, hasPath }), null);
  assert.equal(notCovered("case service", { repo: "billing-service-worker", repos, hasPath }), null);
  assert.equal(notCovered("Harbor trips page", { repos, near: ["Harbor", "QUASAR", "Kepler"], hasPath }), "Harbor is not in the atlas");
  assert.equal(notCovered("trips page", { repos, near: ["Harbor"], hasPath }), null);
});

const node = (key, repo, path) => ({ key, repo, kind: "folder", path, name: path.split("/").pop(), commits: 10, lastChangedAt: "2026-11-20", activation: 5 });

test("atlas_lookup and the chat's atlas say what they do not cover; a session outside the atlas hears where its hits are from", async () => {
  const xrd = "code:billing-service/Acme.Billing/src/Core/XRD";
  await replaceAtlasGraph({ files: { "billing-service": [["Acme.Billing/src/Core/XRD/XrdClient.cs", xrd]] }, nodes: [node(xrd, "billing-service", "Acme.Billing/src/Core/XRD")],
    edges: [], changed: [], members: [], clusters: [], events: [], at: new Date().toISOString() });
  invalidateAtlas();
  const miss = atlasLookup(db, "core/dbMaintenance.js incremental vacuum");
  assert.equal(miss.empty, true);
  assert.equal(miss.text, "core/dbMaintenance.js: in no repo of the atlas. The atlas covers billing-service — look in the code itself.");
  const kepler = { top: "C:/Git/Private/Kepler", repo: "Kepler", near: ["harbor", "kepler"] };
  assert.match(atlasLookup(db, "XRD client", { caller: kepler }).text, /^Kepler is not in the atlas; these are from billing-service\.\n\n## XRD — billing-service\/Acme\.Billing\/src\/Core\/XRD\n/);
  const acme = { top: "C:/Git/Work/ACME/billing-service", repo: "billing-service", near: ["billing-service", "ai-service"] };
  assert.match(atlasLookup(db, "XRD client", { caller: acme }).text, /^## XRD/);
  assert.deepEqual([atlasHasPath("xrdclient.cs"), atlasHasPath("billing-service/acme.billing/src"), atlasHasPath("core/db.js")], [true, true, false]);
});
