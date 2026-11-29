// A config block with only `enabled` must not run an LLM module every 60 s tick.
import { test } from "node:test";
import assert from "node:assert/strict";

for (const name of ["reflection", "memorySync", "proactiveCheck"]) {
  test(`${name} has its own cadence of at least an hour`, async () => {
    const mod = await import(`../../brain/modules/${name}/index.js`);
    assert.ok(mod.intervalSeconds >= 3600, `${name}.intervalSeconds = ${mod.intervalSeconds}`);
  });
}
