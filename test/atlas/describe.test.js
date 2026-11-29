// The describer (assistant/atlas/describe.js): which of the model's answers land on which unit, and which units it stops
// sending. core/db.js is in memory under node --test; the model is a stub. 24 units like
// "code:billing-service/(root) (own files)" went out in every idle window and none was ever saved: the model answered
// with "code:billing-service", merged two units into one entry, and an answer only counted on its unit's exact key
//.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getAtlasDescription, replaceAtlasGraph } from "../../core/db.js";
import { describeUnits } from "../../assistant/atlas/describe.js";

const node = (key, activation, commits = 10) => {
  const [repo, ...path] = key.slice("code:".length).split("/");
  return { key, repo, kind: "shell", path: path.join("/"), name: path.join("/"), commits, activation, lastChangedAt: "2026-10-08" };
};
// Each unit with a file at the mainline, unless `gone` names it.
const graph = (nodes, gone = []) => {
  const files = {};
  for (const n of nodes.filter((x) => !gone.includes(x.key))) (files[n.repo] ??= []).push([`${n.path}/file.cs`, n.key]);
  return replaceAtlasGraph({ files, nodes, edges: [], changed: [], members: [], clusters: [], events: [], at: new Date().toISOString() });
};
// The units a prompt shows, each with the id the model is to answer with.
const unitsIn = (question) => [...question.matchAll(/^### (u\d+): (.+)$/gm)].map((m) => ({ id: m[1], key: m[2] }));
// The model as it answered on in a json fence, the key cut down to the repo.
const fenced = (answers) => ({ text: "```json\n" + JSON.stringify(answers, null, 2) + "\n```" });
const about = (key) => `What ${key} holds.`;

test("units with parentheses and spaces in their keys get their descriptions", async () => {
  const keys = ["code:billing-service/(root) (own files)", "code:billing-service/Acme.Billing/src (own files)", "code:infra/(root) (docs)"];
  await graph(keys.map((k, i) => node(k, 10 - i)));
  const prompts = [];
  const done = await describeUnits({
    chat: async ({ question }) => {
      prompts.push(question);
      return fenced(unitsIn(question).map(({ id, key }) => ({ id, key: key.replace(/\/.*/, ""), name: "ACME Backend", summary: about(key) })));
    },
  });
  assert.deepEqual(unitsIn(prompts[0]).map((u) => u.key), keys);
  assert.equal(done, 3);
  for (const k of keys) assert.equal(getAtlasDescription(k).summary, about(k));
});

test("answers in another order, under other keys, land on the unit their id names", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const keys = ["code:ai-service/(root) (own files)", "code:ai-service/docs (docs)", "code:router-function/(root) (own files)"];
  await graph(keys.map((k, i) => node(k, 10 - i)));
  const done = await describeUnits({
    chat: async ({ question }) => {
      const [first, , third] = unitsIn(question);
      // The second unit merged into the first, the order reversed, the keys made up.
      return fenced([third, first].map(({ id, key }) => ({ id, key: "code:ai-service", summary: about(key) })));
    },
  });
  assert.equal(done, 2);
  assert.equal(getAtlasDescription(keys[0]).summary, about(keys[0]));
  assert.equal(getAtlasDescription(keys[2]).summary, about(keys[2]));
  assert.equal(getAtlasDescription(keys[1]), undefined);
  assert.equal(warn.mock.calls.length, 0);
});

test("a unit left undescribed three times is not sent again until new commits change it", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const key = "code:APM_Grafana_Cloud/acmeemeaint/CLUSTER-SETUP.md";
  await graph([node(key, 1)]);
  let calls = 0;
  const chat = async ({ question }) => { calls++; assert.match(question, /### u1: code:APM_Grafana_Cloud\/acmeemeaint\/CLUSTER-SETUP\.md\n/); return fenced([]); };
  for (let i = 0; i < 4; i++) assert.equal(await describeUnits({ chat }), 0);
  assert.equal(calls, 3);
  // Each answer that saved nothing says so, once, with the units it was about.
  assert.equal(warn.mock.calls.length, 3);
  assert.match(warn.mock.calls[0].arguments[0], /^\[atlas\] .*saved nothing.*code:APM_Grafana_Cloud\/acmeemeaint\/CLUSTER-SETUP\.md/);

  await graph([node(key, 1, 11)]);
  await describeUnits({ chat });
  assert.equal(calls, 4);
});

test("an answer it cannot read counts as a miss for every unit it was about; a call that failed does not", async (t) => {
  t.mock.method(console, "warn", () => {});
  const key = "code:ai-service/src/Unreadable";
  await graph([node(key, 1)]);
  // the same batch went out every 20 minutes, its answer broken JSON each time.
  let calls = 0;
  const broken = async () => { calls++; return { text: "[{\"id\": \"u1\", \"summary\": \"cut off" }; };
  for (let i = 0; i < 4; i++) await describeUnits({ chat: broken });
  assert.equal(calls, 3);

  const other = "code:ai-service/src/Offline";
  await graph([node(other, 1)]);
  let tries = 0;
  const offline = async () => { tries++; throw new Error("getaddrinfo ENOTFOUND api.anthropic.com"); };
  for (let i = 0; i < 4; i++) await describeUnits({ chat: offline });
  assert.equal(tries, 4);
});

test("a call that failed ends the run: the next batches would fail the same way", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  await graph(Array.from({ length: 40 }, (_, i) => node(`code:ai-service/src/Unit${i}`, i)));
  // the login had expired; all ~110 batches went out, 480 calls failing in a second and a half each.
  let tries = 0;
  assert.equal(await describeUnits({ chat: async () => { tries++; throw new Error("OAuth token has expired"); } }), 0);
  assert.equal(tries, 1);
  assert.equal(warn.mock.callCount(), 1);
  const said = String(warn.mock.calls[0].arguments[0]);
  assert.match(said, /describing \d+ units from code:ai-service\/src\/Unit\d+ failed/); // the batch by its size and first unit,
  assert.equal(said.match(/code:/g).length, 1); // not all its keys
});

test("code the mainline no longer has is not described", async () => {
  await graph([node("code:billing-service/Live", 10), node("code:billing-service/Deleted", 20)], ["code:billing-service/Deleted"]);
  const sent = [];
  await describeUnits({ chat: async ({ question }) => { sent.push(...unitsIn(question).map((u) => u.key)); return fenced(unitsIn(question).map(({ id, key }) => ({ id, name: "Unit", summary: about(key) }))); } });
  // 307 descriptions were of deleted units.
  assert.deepEqual(sent, ["code:billing-service/Live"]);
});
