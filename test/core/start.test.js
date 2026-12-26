// scripts/start.mjs, what npm start runs: a Kepler that asks to be started again (exit code 42) is, any other end is the end.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { keepRunning } from "../../scripts/start.mjs";
import { installDeps, installsSettled } from "../../core/pluginDeps.js";

test("42 starts it again and it knows it will be; another code ends it with that code", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-start-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "kepler.mjs"), `import fs from "node:fs";
    fs.appendFileSync("starts.txt", process.env.KEPLER_SUPERVISED + "\\n");
    process.exit(fs.readFileSync("starts.txt", "utf8").trim().split("\\n").length < 3 ? 42 : 7);`);
  const said = [];
  assert.equal(await keepRunning({ script: "kepler.mjs", cwd: dir, stdio: "ignore", say: (m) => said.push(m) }), 7);
  assert.equal(fs.readFileSync(path.join(dir, "starts.txt"), "utf8"), "1\n1\n1\n");
  assert.equal(said.length, 2);
});

test("Ctrl+C between the wish to start again and the exit is the end", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-start-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "kepler.mjs"), 'import fs from "node:fs"; fs.appendFileSync("starts.txt", "1\\n"); setTimeout(() => process.exit(42), 700);');
  const over = keepRunning({ script: "kepler.mjs", cwd: dir, stdio: "ignore", say() {} });
  await new Promise((r) => setTimeout(r, 100));
  process.emit("SIGINT");
  assert.equal(await over, 0);
  assert.equal(fs.readFileSync(path.join(dir, "starts.txt"), "utf8"), "1\n");
});

test("a restart waits for a plugin that installs its packages, and not for ever", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-deps-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "x", version: "1.0.0" }));
  await installsSettled();
  let done = false;
  installDeps({ manifest: { id: "waits" }, dir, builtin: false }).then(() => { done = true; });
  await installsSettled(1);
  assert.equal(done, false, "its time is up first");
  await installsSettled(60_000);
  assert.equal(done, true);
});
