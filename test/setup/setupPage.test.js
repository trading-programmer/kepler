// The wizard page's pure parts: the markdown plugins describe their setup with (escaped, safe links only) and the
// en/de word tables (every key the page uses exists in English, German has the same keys).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { markdown, inline } from "../../setup/markdown.js";
import { STRINGS, CATEGORY_ORDER } from "../../setup/i18n.js";

test("markdown: paragraphs, lists, code, bold and links", () => {
  assert.equal(markdown("Create a **token** in `Settings`.\n\n- one\n- two\n\n1. first\n2. second"),
    "<p>Create a <strong>token</strong> in <code>Settings</code>.</p>\n<ul><li>one</li><li>two</li></ul>\n<ol><li>first</li><li>second</li></ol>");
  assert.equal(inline("under *API Token*, 2 * 3 * 4, **bold *and* more**, snake*case*here"), "under <em>API Token</em>, 2 * 3 * 4, <strong>bold <em>and</em> more</strong>, snake*case*here");
  assert.equal(markdown("```\na < b\n```"), "<pre><code>a &lt; b</code></pre>");
  assert.equal(inline("[docs](https://example.com/a?b=1&c=2)"), '<a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">docs</a>');
  // A README's headings sit under the page's own: # and ## as h3, deeper as h4.
  assert.equal(markdown("# Title\nText\n## What it does\n### In detail <b>"), "<h3>Title</h3>\n<p>Text</p>\n<h3>What it does</h3>\n<h4>In detail &lt;b&gt;</h4>");
});

test("markdown: everything else is escaped, unsafe links stay text", () => {
  const out = markdown('<img src=x onerror=alert(1)> [x](javascript:alert(1)) [y](//evil.example.com) "quoted"');
  assert.ok(!out.includes("<img"));
  assert.ok(!out.includes("<a "));
  assert.match(out, /&lt;img/);
  assert.match(out, /&quot;quoted&quot;/);
  assert.equal(inline('[a"b](https://example.com/"onmouseover=x)'), "[a&quot;b](https://example.com/&quot;onmouseover=x)");
});

test("the word tables: every key the page uses, German complete", () => {
  const src = fs.readFileSync(new URL("../../setup/app.js", import.meta.url), "utf-8");
  const used = new Set([...src.matchAll(/\bt\("([\w.]+)"/g)].map((m) => m[1]));
  for (const step of ["identity", "models", "memory", "voice", "listening", "one", "code", "plugins", "phone", "vscode", "done"]) used.add(`step.${step}`).add(`title.${step}`);
  for (const c of CATEGORY_ORDER) used.add(`cat.${c}`);
  for (const p of ["voyage", "openai", "ollama", "local"]) used.add(`provider.${p}`);
  for (const k of ["claudeCli", "git", "sox", "ffmpeg"]) used.add(`tool.${k}`);
  assert.deepEqual([...used].filter((k) => !(k in STRINGS.en)), []);
  assert.deepEqual(Object.keys(STRINGS.de).sort(), Object.keys(STRINGS.en).sort());
  for (const [k, v] of Object.entries(STRINGS.en)) {
    const vars = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
    assert.equal(vars(STRINGS.de[k]), vars(v), `placeholders of ${k}`);
  }
});
