// Which code a fact is linked to (assistant/atlas/links.js), on an atlas given in the test: the names a unit goes by, the
// repos a fact is about.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ATLAS_NOTE_SCOPES, buildMatcher, buildPathIndex, isAtlasNote, linksOf, namesOf } from "../../assistant/atlas/links.js";
import { getConfig } from "../../core/config.js";
import { SETTINGS } from "../../core/settingsSchema.js";

const node = (key, name, kind = "unit", activation = 10) => {
  const [repo, ...path] = key.slice("code:".length).split("/");
  return { key, repo, kind, path: path.join("/"), name, activation };
};
const described = (key, name, { source = "describer", names = [] } = {}) => ({ key, name, kind: null, source, names });

function atlas({ nodes = [], descriptions = [], edits = [], files = [], repos = ["Harbor", "QUASAR"] }) {
  return {
    matcher: buildMatcher(namesOf({ nodes, descriptions, edits })), paths: buildPathIndex(files), nodes: new Map(nodes.map((n) => [n.key, n])),
    repos, root: "C:/Git/Private",
  };
}
const linked = (ctx, fact) => linksOf({ id: 1, source: "session", entities: [], ...fact }, ctx).map((l) => l.node).sort();

const IT = "code:QUASAR/Quasar.Core.Tests/Integration";

test("a fact that names its repos links names only to their units, unless the text writes the code's own name", () => {
  const ctx = atlas({
    nodes: [node(IT, "Quasar.Core.Tests / Integration")],
    descriptions: [described(IT, "Integration Tests"), described("service:Stripe", "Stripe", { source: "analyst" })],
    edits: [{ key: "service:Stripe", field: "aliases", value: ["Stripe"] }],
  });
  // "Storage integration tests" in nine Harbor facts linked QUASAR's integration tests.
  assert.deepEqual(linked(ctx, { content: "Harbor: Storage integration tests cover duplicating a boat.", entities: ["repo:Harbor"] }), []);
  assert.deepEqual(linked(ctx, { content: "Harbor: Storage integration tests cover duplicating a boat." }), []);
  // An outside system belongs to no repo.
  assert.deepEqual(linked(ctx, { content: "The Stripe webhook retries the integration tests.", entities: ["repo:Harbor"] }), ["service:Stripe"]);
  // A fact about no repo, or about QUASAR, keeps the name.
  assert.deepEqual(linked(ctx, { content: "The integration tests run nightly." }), [IT]);
  assert.deepEqual(linked(ctx, { content: "QUASAR: the integration tests run nightly." }), [IT]);
  // The code's own name is no prose: it links across repos.
  assert.deepEqual(linked(ctx, { content: "Harbor copied Quasar.Core.Tests for its integration tests.", entities: ["repo:Harbor"] }), [IT]);
});

test("a fact's code: tags link their units; a unit the atlas no longer has, the code it was cut into", () => {
  const api = (file, activation) => node(`code:Harbor/api/Functions/${file}`, file, "file", activation);
  const ctx = atlas({
    nodes: [node("code:Harbor/web/src/pages/app/trips", "trips", "folder"), api("TripsApi.cs", 30), api("BoatsApi.cs", 20), api("WeatherApi.cs", 10), api("ChatApi.cs", 5),
      node("code:Harbor/web/src/lib", "lib", "folder"), node("code:Harbor/web/e2e/journeys", "journeys", "folder"), node("code:Harbor/web/e2e/fixtures.ts", "fixtures.ts", "file")],
    files: [{ repo: "Harbor", path: "web/src/lib/api.ts", node: "code:Harbor/web/src/lib" }],
  });
  const fact = { id: 7, source: "delegation", content: "Harbor: \"Trips\" is in the product since 2026-10-14.", entities: ["repo:Harbor", "code:Harbor/web/src/pages/app/trips"] };
  assert.deepEqual(linksOf(fact, ctx), [{ fact: 7, node: "code:Harbor/web/src/pages/app/trips", how: "tag" }]);
  // web/e2e was split in two: both; api.ts went into the folder's unit.
  assert.deepEqual(linked(ctx, { entities: ["code:Harbor/web/e2e", "code:Harbor/web/src/lib/api.ts"], content: "" }),
    ["code:Harbor/web/e2e/fixtures.ts", "code:Harbor/web/e2e/journeys", "code:Harbor/web/src/lib"]);
  // api/Functions into four files: which of them the merge changed is a guess.
  assert.deepEqual(linked(ctx, { entities: ["code:Harbor/api/Functions"], content: "" }), []);
});

test("a description of a unit the atlas no longer has names nothing", () => {
  // seven such units (api/Functions, split into its files, and others) took 48 links into nothing.
  const ctx = atlas({
    nodes: [node("code:Harbor/api/Functions/TripsApi.cs", "TripsApi.cs", "file")],
    descriptions: [described("code:Harbor/api/Functions", "Harbor API Functions"), described("service:Relay", "Event Channels", { source: "analyst" })],
  });
  assert.deepEqual(linked(ctx, { content: "The Harbor API Functions push over Event Channels." }), ["service:Relay"]);
});

test("a plain single word and a router's route labels are no names; Alex's aliases are", () => {
  const APP = "code:Harbor/web/src/App.tsx", DETAIL = "code:Harbor/web/src/pages/app/BoatDetail.tsx", COCKPIT = "code:Harbor/web/src/pages/app/CockpitPage.tsx";
  const FEATURES = "code:Harbor/api/Infrastructure/Features.cs";
  const ctx = atlas({
    nodes: [node(APP, "App.tsx", "file"), node(DETAIL, "BoatDetail.tsx", "file"), node(COCKPIT, "CockpitPage.tsx", "file"), node(FEATURES, "Features.cs", "file")],
    descriptions: [
      described(APP, "Landing (/)", { source: "analyst", names: ["BoatDetail (/app/boat/:boatId)", "CockpitPage (/app/cockpit)", "MyBoats (/app index)"] }),
      described(DETAIL, "BoatDetail", { source: "analyst" }), described(FEATURES, "Features (console switches)", { source: "analyst" }),
    ],
    edits: [{ key: COCKPIT, field: "aliases", value: ["Cockpit"] }],
  });
  // "features" linked 13 facts, "collector" 31; every fact naming BoatDetail also linked App.tsx.
  assert.deepEqual(linked(ctx, { content: "Harbor: the features list grew; the landing page loads faster.", entities: ["repo:Harbor"] }), []);
  assert.deepEqual(linked(ctx, { content: "Harbor: BoatDetail shows the twin.", entities: ["repo:Harbor"] }), [DETAIL]);
  assert.deepEqual(linked(ctx, { content: "Harbor: the cockpit shows the helm strip.", entities: ["repo:Harbor"] }), [COCKPIT]);
});

// A PLATFORM story's fact (assistant/jiraKnowledge.js) carries its ticket: it lands on the units its commits changed most — up
// to three, gone units left out (Alex, Jira's knowledge into the atlas).
test("a fact's ticket: tag links the units the ticket's commits changed most", async () => {
  const { ticketUnitsOf } = await import("../../assistant/atlas/links.js");
  const ctx = { ...atlas({ nodes: ["a", "b", "c", "d"].map((x) => node(`code:Harbor/api/${x}`, x)) }),
    ticketUnits: ticketUnitsOf([
      { entity: "ticket:PROJ-1", node: "code:Harbor/api/a", weight: 1 }, { entity: "ticket:PROJ-1", node: "code:Harbor/api/b", weight: 5 },
      { entity: "ticket:PROJ-1", node: "code:Harbor/api/c", weight: 3 }, { entity: "ticket:PROJ-1", node: "code:Harbor/api/d", weight: 0.5 },
      { entity: "ticket:PROJ-2", node: "code:Harbor/api/gone", weight: 9 }, { entity: "author:x@y", node: "code:Harbor/api/d", weight: 9 },
    ]) };
  const fact = { id: 3, source: "jira", content: "PROJ-1 (Watson): retries the readout.", entities: ["ticket:PROJ-1"] };
  assert.deepEqual(linksOf(fact, ctx), ["b", "c", "a"].map((x) => ({ fact: 3, node: `code:Harbor/api/${x}`, how: "ticket" })));
  assert.deepEqual(linked(ctx, { entities: ["ticket:PROJ-2"], content: "PROJ-2" }), []);
  assert.deepEqual(linked(atlas({ nodes: [node("code:Harbor/api/a", "a")] }), { entities: ["ticket:PROJ-1"], content: "PROJ-1" }), []); // no changes given
});

// Harbor and its fork Skiff share their paths and file names. A fact about one is about its code: a path both have, or
// one written without its leading folders, lands in the fact's own repo, and so does a name both repos' units go by
// (2026-12-01: a repo and its fork shared 348 paths, so a fact's core/db.js linked nothing, and 20 facts about the one
// linked the other's twins by name).
function twins() {
  const nodes = [], files = [];
  for (const repo of ["Harbor", "Skiff"]) {
    files.push({ repo, path: "core/db.js", node: `code:${repo}/core` }, { repo, path: "core/llm.js", node: `code:${repo}/core` },
      { repo, path: "assistant/atlas/links.js", node: `code:${repo}/assistant/atlas` },
      { repo, path: "assistant/SessionHost.js", node: `code:${repo}/assistant/SessionHost.js` });
    nodes.push(node(`code:${repo}/core`, "core", "folder"), node(`code:${repo}/assistant/atlas`, "atlas", "folder"),
      node(`code:${repo}/assistant/SessionHost.js`, "SessionHost", "file"));
  }
  files.push({ repo: "Skiff", path: "web/app.ts", node: "code:Skiff/web" }, { repo: "Skiff", path: "pipelines/SkiffSyncPipeline.groovy", node: "code:Skiff/pipelines/SkiffSyncPipeline.groovy" },
    { repo: "Harbor", path: "docs/index.md", node: "code:Harbor/docs" });
  nodes.push(node("code:Skiff/web", "web", "folder"), node("code:Skiff/pipelines/SkiffSyncPipeline.groovy", "SkiffSyncPipeline", "file"), node("code:Harbor/docs", "docs", "docs"));
  return atlas({ nodes, files, repos: ["Harbor", "Skiff"], descriptions: [described("code:Harbor/docs", "Harbor documentation", { names: ["SkiffSyncPipeline"] })] });
}

test("a path two repos have lands in the fact's own repo; one written shorter, in its own repo by the path's end", () => {
  const ctx = twins();
  const harbor = (content, entities = ["repo:Harbor"]) => linked(ctx, { content, entities });
  assert.deepEqual(harbor("core/db.js opens the store."), ["code:Harbor/core"]);
  assert.deepEqual(harbor("core/db.js opens the store.", ["repo:Skiff"]), ["code:Skiff/core"]);
  assert.deepEqual(linked(ctx, { content: "Skiff: core/db.js opens the store." }), ["code:Skiff/core"]);  // its lead
  assert.deepEqual(harbor("core/db.js opens the store.", []), []);                                         // no repo: no guess
  assert.deepEqual(harbor("core/db.js opens the store.", ["repo:Harbor", "repo:Skiff"]), []);
  // A path whose folder names its repo is that repo's; one only the other repo has stays the other's.
  assert.deepEqual(harbor("C:/Git/Private/Skiff/core/db.js and web/app.ts"), ["code:Skiff/core", "code:Skiff/web"]);
  assert.deepEqual(harbor("atlas/links.js links the facts."), ["code:Harbor/assistant/atlas"]);
  // A file not there yet under a folder of the root lands on the unit above it; prose and routes are no files.
  assert.deepEqual(harbor("core/cache.js is new."), ["code:Harbor/core"]);
  assert.deepEqual(harbor("core/Teams/Jenkins all moved; GET /core/health answers."), []);
});

test("a name both repos' units go by is the fact's own repo's; another repo's code it writes still counts", () => {
  const ctx = twins();
  assert.deepEqual(linked(ctx, { content: "SessionHost restarts the turn.", entities: ["repo:Harbor"] }), ["code:Harbor/assistant/SessionHost.js"]);
  assert.deepEqual(linked(ctx, { content: "Skiff: SessionHost restarts the turn." }), ["code:Skiff/assistant/SessionHost.js"]);
  assert.deepEqual(linked(ctx, { content: "SessionHost restarts the turn." }), ["code:Harbor/assistant/SessionHost.js", "code:Skiff/assistant/SessionHost.js"]);
  // Harbor's docs only name the pipeline: the pipeline's own code stays linked too.
  assert.deepEqual(linked(ctx, { content: "SkiffSyncPipeline copies the docs.", entities: ["repo:Harbor"] }), ["code:Harbor/docs", "code:Skiff/pipelines/SkiffSyncPipeline.groovy"]);
});

// The scopes of the notes kept across repos are their owner's names (~/.claude/memory/<name>/): by default every one
// links (2026-12-01: 101 notes in one install's "work" scope linked nothing, the setting unset).
test("notes kept across repos link by default, whatever their scope is called; a group's root is about its repos", () => {
  const ws = getConfig().workspace;
  const entries = ["web-app", { root: "C:/Code/FLEET", repos: ["fleet-api"] }];
  const about = (scope) => isAtlasNote(scope, entries, "C:/Code");
  try {
    assert.deepEqual(["global", "work", "notes"].map(about), [true, true, true]);
    assert.deepEqual(["project:c--Code-web-app", "project:c--Code-FLEET", "project:c--Code-FLEET-fleet-api-ui"].map(about), [true, true, true]);
    assert.deepEqual(["project:c--Code-FLEET-scratch", "project:c--Code-other"].map(about), [false, false]);
    getConfig().workspace = { ...ws, atlasNoteScopes: ["Work"] };
    assert.deepEqual(["work", "global", "private", "project:c--Code-web-app"].map(about), [true, false, false, true]);
    getConfig().workspace = { ...ws, atlasNoteScopes: [] };
    assert.deepEqual(["work", "project:c--Code-web-app"].map(about), [false, true]);
  } finally {
    getConfig().workspace = ws;
  }
  assert.deepEqual(SETTINGS.find((e) => e.path === "workspace.atlasNoteScopes").default, ATLAS_NOTE_SCOPES);
});
