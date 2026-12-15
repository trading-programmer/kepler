// A sketch in the real browser (assistant/sketch.js captureInChromium), where Edge or Chrome is installed: a page that
// reaches out reaches nothing — the SVG's check is a list, the browser's blocked network the guarantee. Not on CI: its
// runners' browsers and sandboxes differ.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { captureInChromium, findChromium, sketchPage } from "../../assistant/sketch.js";

let exe = null;
try { exe = findChromium(); } catch { /* none on this computer */ }
const skip = process.env.CI ? "not on CI" : !exe && "no Edge or Chrome on this computer";

test("a page that reaches out reaches nothing: an <img> lifted out of the SVG, a CSS-escaped url()", { skip, timeout: 60_000 }, async (t) => {
  const asked = [];
  const server = http.createServer((req, res) => { asked.push(req.url); res.end(); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const at = `http://127.0.0.1:${server.address().port}`;
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "kepler-sketch-net-"));
  try {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><img src="${at}/img"><style>rect{fill:\\75rl(${at}/css)}</style><rect width="10" height="10"/></svg>`;
    // Under the whole suite's load the browser may miss the render's deadline: what it reached is judged all the same.
    const png = await captureInChromium({ exe, html: sketchPage(svg), width: 200, height: 200, profile: path.join(dir, "profile") })
      .catch((e) => { if (!/no picture after/.test(e.message)) throw e; t.diagnostic(`no picture: ${e.message}`); return null; });
    if (png) assert.equal(png.subarray(1, 4).toString(), "PNG");
    await new Promise((r) => setTimeout(r, 300)); // a request sent before the browser was killed has arrived by now
    assert.deepEqual(asked, []);
  } finally {
    server.close();
    // A browser just killed may still hold its profile on Windows: a temp folder left behind fails nothing.
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left */ }
  }
});
