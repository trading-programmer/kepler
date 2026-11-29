// data/config.json is reloaded when its text changes, not on every event the file system sends (reads and attribute
// changes are reported too). A child process in a temp directory watches its own config — outside node --test's
// in-memory config, and the real one stays untouched.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "config-watch-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const childEnv = { ...process.env };
delete childEnv.NODE_TEST_CONTEXT;

test("a config file touched or written with the same text is not reloaded; a changed one is", () => {
  fs.mkdirSync(path.join(dir, "data"));
  const cfg = (level) => JSON.stringify({ mailCalendar: { provider: "off" }, level }, null, 2);
  fs.writeFileSync(path.join(dir, "data", "config.json"), cfg(1));
  const script = `
    import fs from "node:fs";
    const { getConfig } = await import(${JSON.stringify(new URL("../../core/config.js", import.meta.url).href)});
    const lines = [], print = console.log;
    console.log = (...a) => lines.push(a.join(" "));
    const settle = () => new Promise((r) => setTimeout(r, 500));
    getConfig();
    fs.writeFileSync("data/config.json", fs.readFileSync("data/config.json", "utf-8"));
    await settle();
    fs.utimesSync("data/config.json", new Date(), new Date());
    await settle();
    fs.writeFileSync("data/config.json", ${JSON.stringify(cfg(2))});
    await settle();
    print(JSON.stringify({ reloads: lines.filter((l) => l.includes("reloaded")).length, level: getConfig().level }));
  `;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: dir, encoding: "utf8", env: childEnv });
  assert.deepEqual(JSON.parse(out.trim().split("\n").pop()), { reloads: 1, level: 2 });
});
