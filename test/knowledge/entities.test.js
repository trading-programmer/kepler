// One entity per thing, however a distiller spells it (core/db/knowledge.js entityIdentity): a new
// spelling lands on the entity the registry already has, and the hygiene merges the spellings that
// split before (service:APIM 10 facts, service:apim 2; Cosmos DB and CosmosDB two
// nodes). core/db.js is in memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import db, { touchEntities, insertMemory, readEntities, readMemory, setMemoryEntities, archiveMemoriesBulk, mergeEntitySpellings, knowledgeNetVersion, recountEntityFacts } from "../../core/db.js";
import { runKnowledgeHygiene } from "../../assistant/knowledgeHygiene.js";

// One-hot vectors: no two facts are near duplicates, and the hygiene's near-duplicate pass skips them.
let n = 0;
const vec = () => Array.from({ length: 512 }, (_, i) => (i === n % 512 ? 1 : 0));
const insert = (entities = null) => Number(insertMemory({ content: `fact ${++n}`, embedding: vec(), source: "session", entities }).lastInsertRowid);
const keys = () => readEntities({ limit: 2000 }).map((e) => e.key);
const count = (key) => readEntities({ limit: 2000 }).find((e) => e.key === key)?.factCount;

test("a new spelling of a known entity is that entity: case, spaces, hyphens, underscores and dots aside", () => {
  touchEntities(["service:Cosmos DB"]);
  touchEntities(["service:CosmosDB", "service:cosmos-db"]);
  assert.equal(count("service:Cosmos DB"), 2);
  assert.ok(!keys().includes("service:CosmosDB") && !keys().includes("service:cosmos-db"));

  // A fact carries the registry's spelling, and two spellings of one entity in its tags are one tag.
  const id = insert(["service:COSMOS_DB", "topic:Azure China", "topic:azure-china", "topic:Case.PublicService"]);
  assert.deepEqual(readMemory(id).entities, ["service:Cosmos DB", "topic:Azure China", "topic:Case.PublicService"]);
  assert.equal(count("topic:Azure China"), 1);
  assert.ok(!keys().includes("topic:azure-china"));

  // The kind is part of the identity: the service ai-service is not the repo.
  touchEntities(["service:ai-service", "repo:ai-service"]);
  assert.ok(keys().includes("service:ai-service") && keys().includes("repo:ai-service"));
  // Persons are spelled by the roster (assistant/people.js), repos by the registry (canonicalTags).
  touchEntities(["person:abdul rahman", "person:Sam Rivera", "repo:Bridge", "repo:bridge"]);
  for (const k of ["person:abdul rahman", "person:Sam Rivera", "repo:Bridge", "repo:bridge"]) assert.ok(keys().includes(k), k);
});

test("the hygiene merges split spellings onto the one with most facts and moves every fact's tag", async () => {
  const legacy = db.prepare("INSERT INTO entities (key, kind, name, factCount, lastSeenAt) VALUES (?, ?, ?, 0, '2026-10-01')");
  // Written before the fix: rows and tags in whatever spelling the distiller chose.
  const split = (...ks) => { for (const k of ks) legacy.run(k, k.split(":")[0], k.slice(k.indexOf(":") + 1)); };
  const fact = (entities, { archived = false } = {}) => {
    const id = insert();
    setMemoryEntities(id, entities);
    if (archived) archiveMemoriesBulk([id], "test");
    return id;
  };
  split("service:APIM", "service:apim", "service:KeyVault", "service:Key Vault", "service:Monitoring-FA", "service:monitoring-fa",
    "service:App Config", "service:App Configuration", "service:EMEA", "pipeline:EMEA", "ticket:PROJ-1", "topic:alerts");

  const a1 = fact(["service:APIM", "ticket:PROJ-1"]);
  fact(["service:APIM"]);
  const lower = fact(["service:apim"]);
  const both = fact(["service:apim", "service:APIM"]);
  const archived = fact(["service:apim"], { archived: true });
  const kv1 = fact(["service:KeyVault"]);
  const kv2 = fact(["service:Key Vault"]);
  const mf1 = fact(["service:Monitoring-FA"]);
  fact(["service:monitoring-fa"]);
  const mf3 = fact(["service:monitoring-fa", "topic:alerts"]);
  fact(["service:App Config"]);
  fact(["service:App Configuration"]);
  fact(["service:EMEA"]);
  fact(["pipeline:EMEA"]);

  const report = await runKnowledgeHygiene();
  assert.equal(report.spellingMerges, 3);
  // APIM has 3 active facts against apim's 2; Key Vault and KeyVault tie and the spaced, capitalised
  // spelling stays; monitoring-fa has 2 against 1.
  for (const gone of ["service:apim", "service:KeyVault", "service:Monitoring-FA"]) assert.ok(!keys().includes(gone), gone);
  for (const stays of ["service:APIM", "service:Key Vault", "service:monitoring-fa", "service:App Config", "service:App Configuration", "service:EMEA", "pipeline:EMEA"]) {
    assert.ok(keys().includes(stays), stays);
  }
  assert.deepEqual(readMemory(a1).entities, ["service:APIM", "ticket:PROJ-1"]);
  assert.deepEqual(readMemory(lower).entities, ["service:APIM"]);
  assert.deepEqual(readMemory(both).entities, ["service:APIM"]);
  assert.deepEqual(readMemory(archived).entities, ["service:APIM"]); // a fact check may bring it back
  assert.deepEqual([readMemory(kv1).entities, readMemory(kv2).entities], [["service:Key Vault"], ["service:Key Vault"]]);
  assert.deepEqual([readMemory(mf1).entities, readMemory(mf3).entities], [["service:monitoring-fa"], ["service:monitoring-fa", "topic:alerts"]]);
  assert.equal(count("service:APIM"), 4);
  assert.equal(count("service:monitoring-fa"), 3);

  // Idempotent: the next pass finds one spelling per entity and nothing to move.
  const again = await runKnowledgeHygiene();
  assert.deepEqual([again.spellingMerges, again.spellingRetags], [0, 0]);
});

test("a merge of spellings has the cached knowledge graph built anew; nothing to merge, nothing to rebuild", () => {
  // A split only the database still holds (new writes already take the registry's spelling).
  db.prepare("INSERT INTO entities (key, kind, name, factCount, lastSeenAt) VALUES ('service:Zeta Gate', 'service', 'Zeta Gate', 1, '2026-10-14'), ('service:zeta-gate', 'service', 'zeta-gate', 1, '2026-10-14')").run();
  const before = knowledgeNetVersion();
  assert.equal(mergeEntitySpellings().groups.length, 1);
  assert.ok(knowledgeNetVersion() > before);
  const after = knowledgeNetVersion();
  mergeEntitySpellings();
  assert.equal(knowledgeNetVersion(), after);
});

test("a recount that changes no count leaves the knowledge graph as it is", () => {
  recountEntityFacts();
  const before = knowledgeNetVersion();
  assert.equal(recountEntityFacts(), 0);
  assert.equal(knowledgeNetVersion(), before);
  db.prepare("UPDATE entities SET factCount = factCount + 5 WHERE key = 'service:APIM'").run();
  assert.equal(recountEntityFacts(), 1);
  assert.ok(knowledgeNetVersion() > before);
});

test("the hygiene keeps the confirmed one of two duplicates and drops entities no fact names any more", async (t) => {
  t.mock.method(console, "log", () => {});
  // a confirmed fact was archived for its unconfirmed duplicate, which became a fact check's candidate again.
  const confirmed = Number(insertMemory({ content: "The gearbox service is retired.", embedding: vec(), source: "session" }).lastInsertRowid);
  db.prepare("UPDATE memories SET confirmed_at = '2026-10-20T10:00:00Z', created_at = '2026-10-01T10:00:00Z' WHERE id = ?").run(confirmed);
  const copy = Number(insertMemory({ content: "The gearbox service is retired.", embedding: vec(), source: "session" }).lastInsertRowid);
  db.prepare("UPDATE memories SET recall_count = 4 WHERE id = ?").run(copy);
  // An entity whose last fact went: 21 such rows stood in the registry since August.
  const gone = insert(["topic:sprint-133-planning"]);
  archiveMemoriesBulk([gone], "test");
  await runKnowledgeHygiene();
  assert.equal(readMemory(confirmed).archivedAt, null);
  assert.ok(readMemory(copy).archivedAt);
  assert.ok(!keys().includes("topic:sprint-133-planning"));
});

test("a recount counts every entity in one pass", () => {
  // two counts per entity held the event loop 3-6 s with 2,500 entities.
  const many = Array.from({ length: 300 }, (_, i) => `topic:recount-${i}`);
  insert(many);
  recountEntityFacts();
  db.prepare("UPDATE entities SET factCount = 0 WHERE key LIKE 'topic:recount-%'").run();
  assert.equal(recountEntityFacts(), 300);
  assert.equal(count("topic:recount-7"), 1);
});
