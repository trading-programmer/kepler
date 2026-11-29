// Which repo a fact names (assistant/memoryStore.js deriveEntities, canonicalTags). Prose spells a compound name with a
// space ("Signal Desk", "Kepler Mobile"), and an all-lowercase registered name (zephyr) counts only as code unless the
// workspace names it as one of the repo's other spellings (repoAliases). In-memory database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveEntities, canonicalTags } from "../../assistant/memoryStore.js";

const repos = ["signal-desk", "Kepler-Mobile", "home-banking", "acme-ops-infra", "zephyr", "bridge", "Harbor"]
  .map((name) => ({ name, path: `C:/Git/X/${name}` }));
const aliases = { zephyr: ["Zephyr"] };
const tags = (text, opts = { repos, aliases }) => deriveEntities(text, opts).filter((k) => k.startsWith("repo:")).sort();

test("a compound name in any spelling of its separator", () => {
  assert.deepEqual(tags("The Signal Desk dashboard shows the GEX levels."), ["repo:signal-desk"]);
  assert.deepEqual(tags("Kepler Mobile shows a worker's run; KeplerMobile builds with Gradle."), ["repo:Kepler-Mobile"]);
  assert.deepEqual(tags("home banking imports the statements; home_banking/import.js"), ["repo:home-banking"]);
  assert.deepEqual(tags("acme ops infra holds the Terraform, acme-ops-infra its pipelines."), ["repo:acme-ops-infra"]);
  // The parts alone are no mention, nor are the words apart.
  assert.deepEqual(tags("The signal at the desk; the banking app at home."), []);
});

test("a profile's alias counts in prose; a lowercase name without one only as code", () => {
  assert.deepEqual(tags("Zephyr paper-trades NQ on the tablet."), ["repo:zephyr"]);
  assert.deepEqual(tags("Zephyr paper-trades NQ on the tablet.", { repos, aliases: {} }), []);
  assert.deepEqual(tags("zephyr as a word stays prose; `zephyr` is code."), ["repo:zephyr"]);
  assert.deepEqual(tags("the zephyr of a trade"), []);
  assert.deepEqual(tags("The network bridge relays it."), []);
  assert.deepEqual(tags("Harbor ships the cockpit."), ["repo:Harbor"]);
});

test("a distiller's repo tag in any spelling is the registered repo, an alias too", () => {
  const out = canonicalTags(["repo:Signal Desk", "repo:kepler mobile", "repo:Zephyr", "repo:morgan", "service:APIM"], "", { repos, aliases });
  assert.deepEqual(out, ["repo:signal-desk", "repo:Kepler-Mobile", "repo:zephyr", "service:APIM"]);
});
