// What usually changes with a round's files (assistant/atlas/index.js partnersOfFiles; the diff viewer's Map view): the
// partner rule over the atlas's units — in the repo at least 30 % of a unit's changes and 12 times, elsewhere 20 % and 3
// times —, never a unit of the files themselves, none for files the atlas has no unit of. core/db.js is in memory under
// node --test; the graph is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { replaceAtlasGraph } from "../../core/db.js";
import { invalidateAtlas, partnersOfFiles } from "../../assistant/atlas/index.js";

const TOTAL = "code:Shop/src/cart/total.js", PRICE = "code:Shop/src/cart/price.js", RARE = "code:Shop/src/cart/rare.js";
const BILLING = "code:Shop/src/billing", MAIL = "code:Notify/src/mail.js";
const node = (key, repo, kind, path, activation) => ({ key, repo, kind, path, name: path.split("/").pop(), commits: activation, lastChangedAt: "2026-11-10", activation, cluster: 1 });
const edge = (a, b, together, support) => ({ a, b, together, coact: 0, support, anatomy: 0, weight: 1 });

test("what usually changes with the files: the strong partners in their repo and elsewhere, a folder's unit as a folder", async () => {
  await replaceAtlasGraph({
    files: {
      Shop: [["src/cart/total.js", TOTAL], ["src/cart/price.js", PRICE], ["src/cart/rare.js", RARE], ["src/billing/invoice.js", BILLING], ["src/billing/tax.js", BILLING]],
      Notify: [["src/mail.js", MAIL]],
    },
    nodes: [node(TOTAL, "Shop", "file", "src/cart/total.js", 20), node(PRICE, "Shop", "file", "src/cart/price.js", 18), node(RARE, "Shop", "file", "src/cart/rare.js", 3),
      node(BILLING, "Shop", "unit", "src/billing", 30), node(MAIL, "Notify", "file", "src/mail.js", 6)],
    edges: [
      edge(TOTAL, PRICE, 14, 14), // 70 % of total.js's changes, 14 times: a partner here
      edge(TOTAL, BILLING, 8, 13), // 40 %, 13 times
      edge(TOTAL, RARE, 3, 3), // 15 %: too rare here
      edge(TOTAL, MAIL, 5, 5), // 25 %, 5 times: a partner elsewhere
    ],
    changed: [], members: [], events: [], at: new Date().toISOString(),
    clusters: [{ id: 1, size: 5, activation: 77, repos: { Shop: 4, Notify: 1 }, topics: ["cart"], facts: 0 }],
  });
  invalidateAtlas();
  const files = [{ repo: "Shop", path: "src/cart/total.js", file: "/w/Shop/src/cart/total.js" }];
  const got = partnersOfFiles(files);
  assert.deepEqual(got.map((h) => [h.key, h.repo, h.path, h.kind, Math.round(h.share * 100), h.support, h.of]), [
    [PRICE, "Shop", "src/cart/price.js", "file", 70, 14, files[0]],
    [BILLING, "Shop", "src/billing", "dir", 40, 13, files[0]],
    [MAIL, "Notify", "src/mail.js", "file", 25, 5, files[0]],
  ]);
  // A file among them is no hint of itself; files of a repo the atlas has no unit of give none.
  assert.deepEqual(partnersOfFiles([...files, { repo: "Shop", path: "src/cart/price.js" }]).map((h) => h.key), [BILLING, MAIL]);
  assert.deepEqual(partnersOfFiles([{ repo: "Elsewhere", path: "src/x.js" }]), []);
});
