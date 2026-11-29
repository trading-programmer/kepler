// The atlas's read model (assistant/atlas/index.js current()): the names the chat prompt's digest needs come without the
// edges, the files and the facts' links — the chat prewarm at a start built all of it and held the loop 11 s
// — and what needs those reads them the first time it is asked. core/db.js is in memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import db from "../../core/db/connection.js";
import { replaceAtlasGraph } from "../../core/db.js";
import { atlasDigest, atlasSignals, changesWithKeys, displayOf, factHasCode, invalidateAtlas, linkFact, unitOf } from "../../assistant/atlas/index.js";

const A = "code:Harbor/api/Functions/TripsApi.cs", B = "code:Harbor/web/src/trips.ts";
const node = (key, path, activation) => ({ key, repo: "Harbor", kind: "file", path, name: path.split("/").pop(), commits: 10, lastChangedAt: "2026-11-10", activation, cluster: 1 });

test("the digest and the names read no edge, file or link; what changes along and a path's unit read them when asked", async () => {
  await replaceAtlasGraph({
    files: { Harbor: [["api/Functions/TripsApi.cs", A], ["web/src/trips.ts", B]] },
    nodes: [node(A, "api/Functions/TripsApi.cs", 20), node(B, "web/src/trips.ts", 10)],
    edges: [{ a: A, b: B, together: 4, coact: 0, support: 4, anatomy: 0, weight: 1 }],
    changed: [], members: [], events: [], at: new Date().toISOString(),
    clusters: [{ id: 1, size: 2, activation: 30, repos: { Harbor: 2 }, topics: ["trips"], facts: 0 }],
  });
  invalidateAtlas();
  const away = ["atlas_edges", "atlas_files", "atlas_links"];
  for (const t of away) db.exec(`ALTER TABLE ${t} RENAME TO ${t}_away`);
  try {
    assert.match(atlasDigest(), /trips \(Harbor\): TripsApi\.cs \[Harbor\/api\/Functions\/TripsApi\.cs\]; trips\.ts/);
    assert.equal(displayOf(B).name, "trips.ts");
  } finally {
    for (const t of away) db.exec(`ALTER TABLE ${t}_away RENAME TO ${t}`);
  }
  assert.deepEqual(changesWithKeys([A]).map((x) => x.key), [B]);
  assert.equal(unitOf("web/src/trips.ts", "Harbor"), B);
});

// A fact is linked as it is stored (memory → linkFact): by its paths and names, never by the edges. Read with them,
// a fact 3 min after a start held the loop 29.3 s.
test("linking a new fact reads no edge; what changes along reads them when asked", async () => {
  await replaceAtlasGraph({
    files: { Harbor: [["api/Functions/TripsApi.cs", A], ["web/src/trips.ts", B]] },
    nodes: [node(A, "api/Functions/TripsApi.cs", 20), node(B, "web/src/trips.ts", 10)],
    edges: [{ a: A, b: B, together: 4, coact: 0, support: 4, anatomy: 0, weight: 1 }],
    changed: [], members: [], events: [], at: new Date().toISOString(),
    clusters: [{ id: 1, size: 2, activation: 30, repos: { Harbor: 2 }, topics: ["trips"], facts: 0 }],
  });
  invalidateAtlas();
  db.exec("ALTER TABLE atlas_edges RENAME TO atlas_edges_away");
  try {
    assert.deepEqual(linkFact({ id: 4242, content: "The trips API lives in api/Functions/TripsApi.cs.", entities: [], source: "session" }), [A]);
    assert.equal(factHasCode(4242), true);
  } finally {
    db.exec("ALTER TABLE atlas_edges_away RENAME TO atlas_edges");
  }
  assert.deepEqual(changesWithKeys([A]).map((x) => x.key), [B]);
});

// The Knowledge station asks every 60 s, the proactive check and the briefing too: each would read all changes again.
test("the signals read the build's changes once; the week's regroupings go by the clock", async (t) => {
  await replaceAtlasGraph({
    nodes: [{ ...node(A, "api/Functions/TripsApi.cs", 20), week: 4, prior: 8 }, { ...node(B, "web/src/trips.ts", 10), week: 3 }],
    edges: [], members: [],
    changed: [{ entity: "person:Ada Lovelace", node: A, weight: 9, commits: 9, lastAt: "2026-11-10" }, { entity: "person:Ada Lovelace", node: B, weight: 3, commits: 3, lastAt: "2026-11-09" }],
    clusters: [{ id: 1, size: 2, activation: 30, repos: { Harbor: 2 }, topics: ["trips"], facts: 0 }],
    events: [{ kind: "formed", from: [], to: [1] }], at: new Date(Date.now() - 6 * 86_400_000).toISOString(),
  });
  invalidateAtlas();
  const signals = atlasSignals();
  assert.deepEqual(signals, {
    bursts: [{ id: 1, name: "trips", week: 7, baselinePerWeek: 2 }], gaps: [],
    oneHead: [{ id: 1, name: "trips", person: "Ada Lovelace", share: 1 }], events: [{ kind: "formed", from: [], to: ["trips"] }],
  });
  db.prepare(`INSERT INTO atlas_changed (entity, node, weight, commits, lastAt) VALUES ('person:Grace Hopper', ?, 12, 12, '2026-11-11')`).run(A);
  assert.deepEqual(atlasSignals(), signals);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 2 * 86_400_000 });
  assert.deepEqual(atlasSignals(), { ...signals, events: [] });
  invalidateAtlas();
  assert.deepEqual(atlasSignals().oneHead, []);
});
