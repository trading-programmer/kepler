// The web page (site/build.mjs) can be put together from this checkout: every plugin stands in the README's table, every
// placeholder is filled, and every file the page names is there.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build, pluginsOf } from "../../site/build.mjs";

test("the page is whole", () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-site-"));
  try {
    build(out);
    const html = fs.readFileSync(path.join(out, "index.html"), "utf8");
    assert.doesNotMatch(html, /\{\{/);
    const named = [...html.matchAll(/(?:src|href)="(?!https?:|#)([^"?]+)/g)].map((m) => m[1]);
    assert.ok(named.length > 30, `${named.length} files named`);
    assert.deepEqual([...named, "install.ps1", "install.sh", "robots.txt", "sitemap.xml"].filter((f) => !fs.existsSync(path.join(out, f))), []);
    for (const [, json] of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) JSON.parse(json);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test("a plugin that stands in only one place is said by name", () => {
  const readme = "\n## Built-in plugins\n\n| Plugin | What it does for you | Needs |\n|---|---|---|\n| **Home** | | |\n| Wire | shows [news](x) | — |\n\n## Next\n";
  assert.deepEqual(pluginsOf(readme, [{ id: "wire", name: "Wire" }]), [{ id: "wire", name: "Wire", what: "shows news", needs: "—" }]);
  assert.throws(() => pluginsOf(readme, [{ id: "wire", name: "Wire" }, { id: "rain", name: "Rain" }]), /"Rain" is not in the README/);
  assert.throws(() => pluginsOf(readme, []), /no plugin is called "Wire"/);
});

test("the installer for Windows is plain ASCII without a mark at its start: PowerShell's iex takes nothing else for granted", () => {
  assert.match(fs.readFileSync(new URL("../../site/install.ps1", import.meta.url), "utf8"), /^#[\x09\x0a\x0d\x20-\x7e]+$/);
});
