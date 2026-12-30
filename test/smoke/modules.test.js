// Every server module loads: a missing export or a deleted file breaks the import graph only at
// runtime otherwise (the dynamic imports hide it from the tests of other modules). The entry
// points that start work when imported stay out. core/db.js is in memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DIRS = ["api", "assistant", "brain", "core", "integrations", "teams", "jira", "work", "git", "sessions", "mcp", "plugins"];
// Entry points that start work when imported, the Electron main of a plugin's window (needs Electron's runtime), and what
// the session browser puts into the pages it opens.
const STARTS_ON_IMPORT = new Set(["assistant/voiceCompanion.js", "mcp/knowledge-server.mjs", "mcp/hub/serve.mjs", "plugins/screensaver/window/main.js", "plugins/browser/serve.mjs", "plugins/browser/lib/page.js"]);

function modules(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    // A module's own tests and eval scripts are no server modules, nor a plugin's page scripts (ui/: they run in the orbit).
    if (e.isDirectory()) { if (!["node_modules", "test", "eval", "ui"].includes(e.name)) modules(p, out); continue; }
    const rel = path.relative(ROOT, p).replace(/\\/g, "/");
    // A worker thread's entry (…Worker.js) reads its workerData at load: it runs only as a worker.
    if (/\.m?js$/.test(e.name) && !/Worker\.m?js$/.test(e.name) && !STARTS_ON_IMPORT.has(rel)) out.push(p);
  }
  return out;
}

const serverModules = () => [...DIRS.flatMap((d) => modules(path.join(ROOT, d))), path.join(ROOT, "background.js")];

// A dynamic import runs only when its code does: a path that no longer resolves (the code moved a
// folder down) fails at the first call, not at load — every literal one must name a file.
test("every dynamic import names a file that exists", () => {
  const broken = [];
  for (const f of [...serverModules(), path.join(ROOT, "server.js")]) {
    const src = fs.readFileSync(f, "utf8");
    for (const m of src.matchAll(/import\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g)) {
      if (!fs.existsSync(path.resolve(path.dirname(f), m[1]))) broken.push(`${path.relative(ROOT, f)}: ${m[1]}`);
    }
  }
  assert.deepEqual(broken, []);
});

test("every server module loads", async () => {
  const files = serverModules();
  const failed = [];
  for (const f of files) {
    try { await import(pathToFileURL(f).href); } catch (e) { failed.push(`${path.relative(ROOT, f)}: ${e.message}`); }
  }
  assert.deepEqual(failed, []);
});
