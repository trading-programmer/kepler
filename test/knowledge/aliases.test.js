// Entity aliases (assistant/entityAliases.js, core/db/knowledge.js aliasEntity): two names of one thing found by their
// names, judged by the model (a fake here), made one — the facts retagged and the way back kept, a new fact's alias tag
// canonical, a search by the old name finding the entity; tags of the wrong kind the repo's. In-memory database.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import db, { insertMemory, touchEntities, readEntities, readEntityAliases, searchEntities, judgedEntityPairs, aliasEntity, recountEntityFacts } from "../../core/db.js";
import { canonicalTags, rightKind } from "../../assistant/memoryStore.js";
import { nameLikeness, instanceOf, aliasCandidates, aliasQuestion, judgeAliases, fixEntityKinds, system } from "../../assistant/entityAliases.js";
import { matchEntities, aliasOf } from "../../mcp/knowledgeTools.mjs";

const vec = new Array(512).fill(0.01);
const fact = (content, entities, archived = false) => {
  const id = Number(insertMemory({ content, embedding: vec, source: "session", entities }).lastInsertRowid);
  if (archived) db.prepare("UPDATE memories SET archived_at = ? WHERE id = ?").run(new Date().toISOString(), id);
  return id;
};
const tags = (id) => JSON.parse(db.prepare("SELECT entities FROM memories WHERE id = ?").get(id).entities);
const keys = () => readEntities({ limit: 1000 }).map((e) => e.key);

beforeEach(() => {
  db.exec("DELETE FROM memories; DELETE FROM entities; DELETE FROM entity_aliases; DELETE FROM entity_pairs_judged");
});

test("names alike: one inside the other, most words shared, a colleague's initial and surname; an instance is no other name", () => {
  assert.ok(nameLikeness("api-mgmt", "APIM") > 0.7);
  assert.ok(nameLikeness("orders-router", "orders-router-function") > 0.7);
  assert.ok(nameLikeness("Azure App Config", "Azure App Configuration") > nameLikeness("Azure", "Azure App Configuration"));
  assert.equal(nameLikeness("Key Vault", "Cosmos DB"), 0);
  assert.equal(nameLikeness("P Nair", "Priya Nair", { person: true }), 0.9);
  assert.equal(nameLikeness("Priya Nair", "Priya Shah", { person: true }), 0);
  assert.ok(instanceOf("china-apim", "APIM"));
  assert.ok(instanceOf("ops-function", "ops-function-eu"));
  assert.equal(instanceOf("azure-china-apim", "china-apim"), false);
});

test("the candidates: pairs of free names and of colleagues, never an instance, a ticket or a repo, nothing judged before", () => {
  const e = (key, factCount = 1) => ({ key, kind: key.slice(0, key.indexOf(":")), name: key.slice(key.indexOf(":") + 1), factCount });
  const entities = [e("service:APIM", 7), e("service:api-mgmt"), e("service:china-apim", 2), e("service:azure-china-apim"), e("person:P Nair", 5),
    e("person:Priya Nair", 8), e("repo:ai-service"), e("repo:ai-service-worker"), e("ticket:PROJ-1"), e("ticket:PROJ-12"), e("service:gone", 0), e("topic:gone-ish")];
  const pairs = aliasCandidates(entities, { limit: 50 }).map((p) => [p.a, p.b].sort().join(" ~ "));
  assert.deepEqual(pairs.sort(), [
    "person:P Nair ~ person:Priya Nair", "service:APIM ~ service:api-mgmt", "service:azure-china-apim ~ service:china-apim",
  ]);
  const judged = new Set(["service:APIM\u0000service:api-mgmt"]);
  assert.equal(aliasCandidates(entities, { judged, limit: 50 }).some((p) => p.a === "service:APIM" || p.b === "service:APIM"), false);
  // Names near in meaning (their vectors) are candidates too.
  const v = (i) => Array.from({ length: 8 }, (_, k) => (k === i ? 1 : 0.1));
  const near = aliasCandidates([e("service:App Configuration"), e("service:Azure App Config"), e("service:Key Vault")],
    { vectors: new Map([["service:App Configuration", v(0)], ["service:Azure App Config", v(0)], ["service:Key Vault", v(3)]]) });
  assert.deepEqual(near.map((p) => [p.a, p.b]), [["service:App Configuration", "service:Azure App Config"]]);
});

test("an alias: the facts carry the canonical key, archived ones too, the way back kept; a new fact's alias tag is canonical", () => {
  const a = fact("China API Mgmt caches certificates per node.", ["service:api-mgmt", "ticket:PROJ-72840"]);
  const b = fact("APIM throttles QA at the edge.", ["service:APIM"]);
  const old = fact("api-mgmt once served an expired cert.", ["service:api-mgmt", "service:APIM"], true);
  recountEntityFacts();
  assert.equal(aliasEntity("service:api-mgmt", "service:APIM", "an abbreviation"), 2);
  assert.deepEqual([tags(a), tags(b), tags(old)], [["service:APIM", "ticket:PROJ-72840"], ["service:APIM"], ["service:APIM"]]);
  assert.equal(keys().includes("service:api-mgmt"), false);
  assert.deepEqual(readEntityAliases().map((x) => [x.alias, x.canonical, x.facts.sort()]), [["service:api-mgmt", "service:APIM", [a, old].sort()]]);
  assert.equal(readEntities({ limit: 100 }).find((e) => e.key === "service:APIM").factCount, 2);
  // Written later, in any spelling: the canonical key.
  const c = fact("API-Mgmt has a developer tier on QA.", ["service:API-Mgmt"]);
  assert.deepEqual(tags(c), ["service:APIM"]);
  // Found by the old name: Kepler's lookup and the knowledge server's.
  assert.deepEqual(searchEntities("api-mgmt").map((e) => e.key), ["service:APIM"]);
  assert.equal(aliasOf(db, "service:api-mgmt"), "service:APIM");
  assert.deepEqual(matchEntities(db, "api-mgmt certificates").map((e) => e.key), ["service:APIM"]);
  // An alias of the alias's canonical name later: the first follows, one hop.
  aliasEntity("service:APIM", "service:API Management", "the full name");
  assert.deepEqual(readEntityAliases().map((x) => [x.alias, x.canonical]).sort(), [["service:APIM", "service:API Management"], ["service:api-mgmt", "service:API Management"]]);
  assert.throws(() => aliasEntity("service:x", "service:x"), /no alias of itself/);
});

test("the model judges a few pairs: one thing becomes one name, two things are remembered as two; each pair once", async () => {
  fact("api-mgmt caches certs.", ["service:api-mgmt"]);
  fact("APIM throttles QA.", ["service:APIM"]);
  fact("Periodic Config Update runs nightly.", ["pipeline:Periodic Config Update"]);
  fact("Config Update runs on demand.", ["pipeline:Config Update"]);
  fact("china-apim serves the China domain.", ["service:china-apim"]);
  recountEntityFacts();
  const pairs = [{ a: "service:APIM", b: "service:api-mgmt" }, { a: "pipeline:Periodic Config Update", b: "pipeline:Config Update" }, { a: "service:api-mgmt", b: "service:china-apim" }];
  const asked = [];
  const call = async (o) => { asked.push(o); return { json: { pairs: [{ n: 1, same: true, name: "a", why: "abbreviation" }, { n: 2, same: false, name: "a", why: "another trigger" }, { n: 3, same: true, name: "b", why: "x" }] } }; };
  const out = await judgeAliases(pairs, { call, counts: new Map([["service:APIM", 1]]) });
  assert.equal(asked[0].caller, "entity-aliases");
  assert.equal(asked[0].disableThinking, true);
  assert.match(asked[0].question, /^1\. a: service:APIM \(1 fact, e\.g\. "APIM throttles QA\."\)\n {3}b: service:api-mgmt/);
  // The third pair named api-mgmt, made an alias by the first: it stands for APIM.
  assert.deepEqual(out.aliased, [["service:api-mgmt", "service:APIM"], ["service:APIM", "service:china-apim"]]);
  assert.equal(out.judged, 3);
  assert.equal(judgedEntityPairs().size, 3);
  assert.ok(keys().includes("pipeline:Config Update") && keys().includes("pipeline:Periodic Config Update"));
  await assert.rejects(judgeAliases(pairs.slice(0, 1), { call: async () => ({ json: null, text: "hm" }) }), /no answer/);
  assert.match(system(), /China's APIM and APIM/);
  assert.match(aliasQuestion([{ a: "service:x", b: "service:y" }], () => ["one", "two"]), /e\.g\. "one"; "two"/);
});

test("a tag of the wrong kind is the repo's: at write time, and for the tags written before", () => {
  const repos = [{ name: "billing-service", path: "C:/Git/Work/ACME/billing-service" }, { name: "ai-service", path: "C:/Git/Work/ACME/ai-service" }];
  const byIdentity = new Map([["billingservice", "billing-service"], ["aiservice", "ai-service"]]);
  assert.equal(rightKind("service:billing-service", byIdentity), "repo:billing-service");
  assert.equal(rightKind("pipeline:billing-service/pull/520", byIdentity), "repo:billing-service");
  assert.equal(rightKind("service:router-function", byIdentity), "service:router-function");
  assert.equal(rightKind("ticket:PROJ-1", byIdentity), "ticket:PROJ-1");
  assert.deepEqual(canonicalTags(["service:ai-service", "pipeline:billing-service/pull/520", "service:APIM"], "ai-service and PR #520", { repos, aliases: {} }),
    ["repo:ai-service", "repo:billing-service", "service:APIM"]);
  const f = fact("PR #520 in billing-service.", ["pipeline:billing-service/pull/520"]);
  touchEntities(["pipeline:billing-service/pull/520"]);
  recountEntityFacts();
  assert.deepEqual(fixEntityKinds(readEntities({ limit: 100 }), byIdentity), [["pipeline:billing-service/pull/520", "repo:billing-service"]]);
  assert.deepEqual(tags(f), ["repo:billing-service"]);
  assert.deepEqual(fixEntityKinds(readEntities({ limit: 100 }), byIdentity), [], "once");
});
