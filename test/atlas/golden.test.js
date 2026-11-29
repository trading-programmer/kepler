// The atlas computes what its reference implementation computes. The synthetic world (synthetic.mjs) is written to a
// temp folder; synthetic.expected.json is the reference's output for it (as of 2026-05-01, seed 0, on a world of these
// two repos), kept as a fixed file.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { anatomyEdges, readAnatomy } from "../../assistant/atlas/anatomy.js";
import { edges, learn, sittings, ticketProjects, unitsOfWork } from "../../assistant/atlas/learn.js";
import { leiden, nmi } from "../../assistant/atlas/leiden.js";
import { loadWorld } from "../../assistant/atlas/world.js";
import { createSyntheticWorld, REPOS, UNTIL } from "./synthetic.mjs";

const expected = JSON.parse(readFileSync(new URL("./synthetic.expected.json", import.meta.url), "utf8"));
const key = (k) => k.replace(/^unit:/, "code:");
const pair = (p) => p.split("|").map(key).sort().join("|");
const asMap = (o) => new Map(Object.entries(o).map(([k, v]) => [k.includes("|") ? pair(k) : key(k), v]));

function sameMap(actual, wanted, tol = 1e-12) {
  assert.deepEqual([...actual.keys()].sort(), [...wanted.keys()].sort());
  for (const [k, v] of wanted) assert.ok(Math.abs(actual.get(k) - v) <= tol * Math.max(1, Math.abs(v)), `${k}: ${actual.get(k)} vs ${v}`);
}

let root, world, projects, units, sits;
before(async () => {
  root = mkdtempSync(join(tmpdir(), "atlas-synthetic-"));
  createSyntheticWorld(root);
  world = await loadWorld(root, REPOS);
  projects = ticketProjects(world.commits);
  units = unitsOfWork(world, expected.since, expected.until, projects);
  sits = sittings(world, expected.since, expected.until, projects);
});
after(() => rmSync(root, { recursive: true, force: true }));

test("every path lands on the reference's unit, under its name", () => {
  for (const [repo, files] of Object.entries(expected.files)) {
    for (const [p, k] of Object.entries(files)) assert.equal(world.unitOf(repo, p).key, key(k), `${repo}/${p}`);
  }
  for (const [k, name] of Object.entries(expected.names)) if (world.units.has(key(k))) assert.equal(world.name(key(k)), name, key(k));
});

test("commits, units of work and sittings are the reference's", () => {
  const bySha = new Map(world.commits.map((c) => [c.sha, c]));
  for (const [sha, nodes] of Object.entries(expected.hits)) {
    const h = world.hits(bySha.get(sha));
    assert.deepEqual(h ? [...h].sort() : null, nodes ? nodes.map(key).sort() : null, sha);
  }
  const sig = (u) => `${u.date} ${[...u.nodes].sort().join(",")} ${[...u.tickets ?? []].join(",")} ${[...u.repos].sort().join(",")}`;
  assert.deepEqual(units.map(sig).sort(), expected.units.map((u) => sig({ ...u, nodes: u.nodes.map(key) })).sort());
  const sitSig = (s) => `${s.date} ${[...s.nodes].sort().join(",")} ${[...s.repos].sort().join(",")}`;
  assert.deepEqual(sits.map(sitSig).sort(), expected.sittings.map((s) => sitSig({ ...s, nodes: s.nodes.map(key) })).sort());
  assert.ok(!projects.has("UTF"), "UTF-8 is no ticket project");
});

test("what the history teaches is the reference's", () => {
  const L = learn(world, expected.since, expected.until, { halfLife: expected.half_life, sessionWeight: expected.session_weight, units, sits });
  sameMap(L.act, asMap(expected.activation));
  sameMap(L.coact, asMap(expected.coactivation));
  sameMap(L.together, asMap(expected.together));
  sameMap(L.support, asMap(expected.support), 0);
  sameMap(L.learned, asMap(expected.learned));
});

test("the anatomy and the edge weights are the reference's", async () => {
  const anatomy = anatomyEdges(world, await readAnatomy(world.repos, UNTIL));
  sameMap(anatomy, asMap(expected.anatomy));
  const L = learn(world, expected.since, expected.until, { units, sits });
  const E = edges(L.learned, anatomy);
  sameMap(E, asMap(expected.edges));
  const nodes = [...new Set([...E.keys()].flatMap((p) => p.split("|")))].sort();
  assert.ok(nmi(leiden(nodes, E), expected.clusters.map((g) => g.map(key))) >= 0.9);
});
