// The atlas' pure parts: Leiden, cluster identity over runs, the linker's rules.

import assert from "node:assert/strict";
import { test } from "node:test";
import { follow } from "../../assistant/atlas/clusters.js";
import { leiden, modularity, nmi } from "../../assistant/atlas/leiden.js";
import { buildPathIndex, derivedAliases, identifierAliases, pathsIn, unitOfPath } from "../../assistant/atlas/links.js";
import { World } from "../../assistant/atlas/world.js";

// Two cliques of five, one edge between them.
function twoCliques() {
  const edges = new Map();
  const clique = (xs) => { for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) edges.set(`${xs[i]}|${xs[j]}`, 1); };
  clique(["a", "b", "c", "d", "e"]);
  clique(["f", "g", "h", "i", "j"]);
  edges.set("e|f", 1);
  return edges;
}
const nodesOf = (edges) => [...new Set([...edges.keys()].flatMap((p) => p.split("|")))].sort();
const sets = (groups) => groups.map((g) => [...g].sort().join("")).sort();

test("Leiden finds the two cliques, and a warm start keeps a good partition", () => {
  const edges = twoCliques();
  const groups = leiden(nodesOf(edges), edges);
  assert.deepEqual(sets(groups), ["abcde", "fghij"]);
  assert.ok(modularity(edges, groups) > 0.4);
  const warm = leiden(nodesOf(edges), edges, { initial: new Map([..."abcde"].map((k) => [k, 7]).concat([..."fghij"].map((k) => [k, 9]))) });
  assert.deepEqual(sets(warm), ["abcde", "fghij"]);
  assert.equal(nmi(groups, warm), 1);
  assert.ok(nmi(groups, [["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"]]) < 0.01);
});

test("clusters keep their id across runs, and splits, merges and births are events", () => {
  let next = 10;
  const fresh = () => next++;
  const mass = () => 1;
  const prev = [[0, new Set([..."abcdefghijkl"])], [1, new Set([..."mnopq"])]];
  // Same partition: same ids, no events.
  const same = follow(prev, [[..."abcdefghijkl"], [..."mnopq"]], mass, fresh);
  assert.deepEqual(same.ids, [0, 1]);
  assert.deepEqual(same.events, []);
  // 0 splits in two (parts of five or more make events); one part keeps the id.
  const split = follow(prev, [[..."abcdefg"], [..."hijkl"], [..."mnopq"]], mass, fresh);
  assert.equal(split.ids[0], 0);
  assert.equal(split.ids[2], 1);
  assert.ok(split.events.some((e) => e.kind === "split" && e.from[0] === 0 && e.to.length === 2));
  // Two of a size merge; a new cluster is born. (A small cluster swallowed
  // by a big one overlaps it too little to count: it died.)
  const merged = follow([[0, new Set([..."abcdefgh"])], [1, new Set([..."ijklmno"])]], [[..."abcdefghijklmno"], [..."rstuv"]], mass, fresh);
  assert.ok(merged.events.some((e) => e.kind === "merged" && e.from.length === 2));
  assert.ok(merged.events.some((e) => e.kind === "born"));
});

test("names link only when they are specific", () => {
  const norms = (name) => derivedAliases(name).map((a) => a.norm);
  assert.deepEqual(norms("Status"), []);                          // prose
  assert.deepEqual(norms("Service Fabric"), []);                  // a product
  assert.deepEqual(norms("Log Analytics (global)"), []);
  assert.deepEqual(norms("CaseController"), ["casecontroller"]);  // a code identifier
  assert.deepEqual(norms("JobService"), ["jobservice"]);          // all generic, but one token
  assert.deepEqual(norms("Checkout"), []);                        // a single plain word
  assert.deepEqual(norms("Features (console switches)"), []);
  assert.deepEqual(derivedAliases("Document", { plainWords: false }), []);  // an LLM's plain word
  // A unit's own name matches only as the code writes it.
  const ids = (name) => identifierAliases(name).map((a) => a.norm);
  assert.deepEqual(ids("Acme.Orders.Services.Case / Controllers"), ["acmeordersservicescase"]);
  assert.deepEqual(ids("Acme.Orders.Models / Document"), ["acmeordersmodels"]);
  assert.deepEqual(ids("FaultReset"), ["faultreset"]);
  assert.deepEqual(ids("MetaData"), []);                          // too short a token
  assert.deepEqual(ids("Acme.Tests.Core / _messages"), ["acmetestscore"]); // "_messages" is the plain word "messages"
  const opsq = new RegExp(identifierAliases("OPSQ/Validator")[0].pattern);
  assert.ok(opsq.test("opsq/validator") && !opsq.test("opsq validator"));
});

test("paths land on their unit, new files on the unit above", () => {
  const index = buildPathIndex([
    { repo: "api", path: "src/Api/Services/CaseService.cs", node: "code:api/src/Api/Services" },
    { repo: "api", path: "src/Api/Services/Other.cs", node: "code:api/src/Api/Services" },
    { repo: "api", path: "src/Api/Program.cs", node: "code:api/src/Api" },
    { repo: "web", path: "src/app/cases/list.ts", node: "code:web/src/app/cases" },
  ]);
  assert.equal(unitOfPath(index, "src/Api/Services/CaseService.cs", "api"), "code:api/src/Api/Services");
  assert.equal(unitOfPath(index, "C:\\Git\\Work\\api\\src\\Api\\Services"), "code:api/src/Api/Services");
  assert.equal(unitOfPath(index, "api/src/Api/New/Thing.cs"), "code:api/src/Api");
  assert.equal(unitOfPath(index, "src/Api/New/Thing.cs"), null);              // no repo: no guess
  assert.deepEqual(pathsIn(index, "fixed in api/src/Api/Program.cs and web/src/app/cases/list.ts"), ["code:api/src/Api", "code:web/src/app/cases"]);
});

test("a sweep teaches nothing about what belongs together, but it changed its units", () => {
  const structure = { unitOf: (repo, p) => ({ key: `code:${repo}/${p.split("/")[0]}`, repo, path: p.split("/")[0] }), name: () => "" };
  const world = new World({}, {}, [], structure);
  // PROJ-71304, the gearbox removal (347 files), changed no unit at all.
  const sweep = { repo: "billing-service", files: Array.from({ length: 120 }, (_, i) => `Unit${i % 3}/File${i}.cs`) };
  assert.equal(world.hits(sweep), null);
  assert.deepEqual([...world.touched(sweep)].sort(), ["code:billing-service/Unit0", "code:billing-service/Unit1", "code:billing-service/Unit2"]);
  assert.equal(world.touched({ repo: "billing-service", files: [] }), null);
});

test("vendored third-party code is no unit of the codebase", async () => {
  const { NOISE } = await import("../../assistant/atlas/anatomy.js");
  // two commits that vendored Ansible collections into APM_Grafana_Cloud made 2,952 units, 39% of the atlas,
  // and 17 of its 107 clusters, each named by the model.
  for (const p of ["ansible/collections/ansible_collections/hpe/oneview/plugins/x.py", "vendor/github.com/x/y.go", "lib/third_party/z.js"]) assert.ok(NOISE.test(p), p);
  for (const p of ["ansible/roles/grafana/tasks/main.yml", "src/Vendors/VendorService.cs"]) assert.ok(!NOISE.test(p), p);
});
