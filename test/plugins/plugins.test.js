import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getConfig } from "../../core/config.js";
import {
  validateManifest, discoverPlugins, activatePlugins, contributions, isPluginActive, getPlugin, pluginSummaries, pluginChoices, _resetPluginsForTests,
} from "../../core/plugins.js";
import { satisfies } from "../../core/version.js";
import { depsState } from "../../core/pluginDeps.js";

const manifest = (over = {}) => ({ id: "demo", name: "Demo", version: "0.1.0", description: "A demo plugin.", ...over });

function folder(root, m, files = {}) {
  const dir = path.join(root, m.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify(m));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}

let builtinDir, installedDir;
beforeEach(() => {
  _resetPluginsForTests();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-plugins-"));
  builtinDir = path.join(root, "builtin");
  installedDir = path.join(root, "installed");
  fs.mkdirSync(builtinDir);
  fs.mkdirSync(installedDir);
  getConfig().plugins = {};
});

test("a complete manifest passes", () => {
  const m = manifest({ settings: [{ key: "url", type: "text", label: "URL" }], secrets: [{ env: "DEMO_TOKEN", label: "Token" }] });
  assert.equal(validateManifest(m, "/x").id, "demo");
});

test("a manifest is refused for what it lacks or where it points", () => {
  assert.throws(() => validateManifest(manifest({ id: "Demo!" }), "/x"), /"id" must match/);
  assert.throws(() => validateManifest(manifest({ description: "" }), "/x"), /"description" is required/);
  assert.throws(() => validateManifest(manifest({ server: "../evil.js" }), "/x"), /outside the plugin folder/);
  assert.throws(() => validateManifest(manifest({ ui: { scripts: ["../../x.js"] } }), "/x"), /outside the plugin folder/);
  assert.throws(() => validateManifest(manifest({ platforms: ["amiga"] }), "/x"), /"platforms"/);
  assert.throws(() => validateManifest(manifest({ settings: [{ key: "a", type: "color", label: "A" }] }), "/x"), /"type" must be one of/);
  assert.throws(() => validateManifest(manifest({ secrets: [{ env: "lower", label: "x" }] }), "/x"), /"env"/);
});

test("discovery: enabled by config or by the manifest's default, refused by platform and version", () => {
  folder(builtinDir, manifest({ id: "on-by-default", defaultEnabled: true }));
  folder(builtinDir, manifest({ id: "off-by-default" }));
  folder(builtinDir, manifest({ id: "other-os", defaultEnabled: true, platforms: [process.platform === "win32" ? "linux" : "win32"] }));
  folder(builtinDir, manifest({ id: "too-new", defaultEnabled: true, kepler: ">=99.0.0" }));
  folder(installedDir, manifest({ id: "installed-one" }));
  getConfig().plugins = { "installed-one": { enabled: true } };
  const state = Object.fromEntries(discoverPlugins({ builtinDir, installedDir }).map((p) => [p.manifest.id, p.state]));
  assert.deepEqual(state, {
    "on-by-default": "pending", "off-by-default": "disabled", "other-os": "unsupported", "too-new": "unsupported", "installed-one": "pending",
  });
});

test("discovery: a folder named unlike its id, or a broken manifest, is an error and nothing else", () => {
  const dir = path.join(builtinDir, "wrong-name");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify(manifest({ id: "right-name" })));
  fs.mkdirSync(path.join(builtinDir, "broken"));
  fs.writeFileSync(path.join(builtinDir, "broken", "plugin.json"), "{ not json");
  const found = discoverPlugins({ builtinDir, installedDir });
  assert.deepEqual(found.map((p) => p.state).sort(), ["error", "error"]);
});

test("discovery: an installed plugin cannot take a built-in plugin's id", () => {
  folder(builtinDir, manifest({ id: "twin", defaultEnabled: true }));
  folder(installedDir, manifest({ id: "twin", description: "impostor" }));
  discoverPlugins({ builtinDir, installedDir });
  assert.equal(getPlugin("twin").builtin, true);
});

test("discovery: the owner's own folders (pluginDirs) hold local plugins; a folder that is not there is said, the rest go on", (t) => {
  const localDir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-local-plugins-"));
  folder(localDir, manifest({ id: "own-one", defaultEnabled: true }));
  folder(localDir, manifest({ id: "twin2", description: "a local twin" }));
  folder(builtinDir, manifest({ id: "twin2" }));
  const warns = [];
  t.mock.method(console, "warn", (m) => warns.push(m));
  const missing = path.join(localDir, "nope");
  discoverPlugins({ builtinDir, installedDir, pluginDirs: [localDir, missing] });
  assert.equal(getPlugin("own-one").local, true);
  assert.equal(getPlugin("own-one").state, "pending");
  assert.equal(getPlugin("twin2").builtin, true, "a built-in plugin keeps its id");
  assert.equal(pluginSummaries().find((p) => p.id === "own-one").local, true);
  assert.ok(warns.some((w) => w.includes(missing) && /does not exist/.test(w)));
});

test("a local plugin reaches Kepler's modules through ctx.import (nothing outside Kepler) and may mount routes at /api", async () => {
  const localDir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-local-plugins-"));
  folder(localDir, manifest({ id: "own-api", defaultEnabled: true, server: "server.js" }), {
    "server.js": [
      "export default async function activate(ctx) {",
      "  const { KEPLER_VERSION } = await ctx.import('core/version.js');",
      "  globalThis.__ownVersion = KEPLER_VERSION;",
      "  try { ctx.import('../outside.js'); } catch (e) { globalThis.__ownRefused = e.message; }",
      "  ctx.apiRouter((r) => r.get('/own', (req, res) => res.json({})));",
      "}",
    ].join("\n"),
  });
  discoverPlugins({ builtinDir, installedDir, pluginDirs: [localDir] });
  await activatePlugins();
  assert.equal(isPluginActive("own-api"), true, getPlugin("own-api").reason ?? "");
  assert.match(globalThis.__ownVersion, /^\d+\.\d+\.\d+/);
  assert.match(globalThis.__ownRefused, /not one of Kepler's modules/);
  assert.equal(contributions("apiRoutes").length, 1);
});

test("activation collects what a plugin declares; one that throws is marked and the others go on", async () => {
  folder(builtinDir, manifest({ id: "good", defaultEnabled: true, server: "server.js" }), {
    "server.js": [
      "export default function activate(ctx) {",
      "  ctx.task({ name: 'tick', every: 60, run: async () => {} });",
      "  ctx.tool({ name: 'goodTool', description: 'd', schema: {}, handler: async () => 'ok' });",
      "  ctx.apiRouter((r) => r.get('/good', (req, res) => res.json({})));",
      "  ctx.orbit.on('ping', (d) => ({ pong: d }));",
      "}",
    ].join("\n"),
  });
  folder(builtinDir, manifest({ id: "bad", defaultEnabled: true, server: "server.js" }), {
    "server.js": "export default function activate() { throw new Error('boom'); }",
  });
  discoverPlugins({ builtinDir, installedDir });
  await activatePlugins();
  assert.equal(isPluginActive("good"), true);
  assert.equal(getPlugin("bad").state, "error");
  assert.match(getPlugin("bad").reason, /boom/);
  assert.deepEqual(contributions("tasks").map((t) => [t.plugin, t.name]), [["good", "good:tick"]]);
  assert.deepEqual(contributions("tools").map((t) => t.name), ["goodTool"]);
  assert.equal(contributions("apiRoutes").length, 1);
  assert.equal(getPlugin("good").contributions.orbit.get("ping")("x").pong, "x");
});

test("a plugin's account (ctx.account) reaches its summary as it reads now; a foreign connect URL is dropped", async () => {
  let signedIn = false;
  folder(builtinDir, manifest({ id: "acct", defaultEnabled: true, server: "server.js" }), {
    "server.js": "export default function activate(ctx) { ctx.account(() => globalThis.__acct()); }",
  });
  folder(builtinDir, manifest({ id: "none", defaultEnabled: true }));
  globalThis.__acct = () => (signedIn ? { connected: true } : { connected: false, detail: "not signed in", connectUrl: "/api/acct/connect" });
  discoverPlugins({ builtinDir, installedDir });
  await activatePlugins();
  const of = (id) => pluginSummaries().find((p) => p.id === id).account;
  assert.deepEqual(of("acct"), { connected: false, detail: "not signed in", connectUrl: "/api/acct/connect" });
  signedIn = true;
  assert.deepEqual(of("acct"), { connected: true, detail: null, connectUrl: null }, "read each time, not once");
  globalThis.__acct = () => ({ connected: false, connectUrl: "//evil.test/x" });
  assert.equal(of("acct").connectUrl, null);
  globalThis.__acct = () => { throw new Error("token store locked"); };
  assert.deepEqual(of("acct"), { connected: false, detail: "token store locked", connectUrl: null });
  assert.equal(of("none"), null, "no account: none");
  delete globalThis.__acct;
});

test("setup texts name this Kepler's own address where they say {{origin}}", (t) => {
  const port = process.env.PORT;
  t.after(() => { if (port === undefined) delete process.env.PORT; else process.env.PORT = port; });
  process.env.PORT = "8099";
  folder(builtinDir, manifest({ id: "oauthy", setup: { summary: "Runs at {{origin}}.", steps: ["Add the redirect URI `{{origin}}/api/oauthy/callback`.", "Then connect."] } }));
  discoverPlugins({ builtinDir, installedDir });
  const { setup } = pluginSummaries().find((p) => p.id === "oauthy");
  assert.equal(setup.summary, "Runs at http://127.0.0.1:8099.");
  assert.deepEqual(setup.steps, ["Add the redirect URI `http://127.0.0.1:8099/api/oauthy/callback`.", "Then connect."]);
});

test("an installed plugin may not mount routes at /api, nor read secrets it did not declare", async () => {
  folder(installedDir, manifest({ id: "outsider", server: "server.js", secrets: [{ env: "OUTSIDER_TOKEN", label: "t" }] }), {
    "server.js": [
      "export default function activate(ctx) {",
      "  let refused = 0;",
      "  try { ctx.apiRouter(() => {}); } catch { refused++; }",
      "  try { ctx.secret('OTHER_TOKEN'); } catch { refused++; }",
      "  ctx.secret('OUTSIDER_TOKEN');",
      "  if (refused !== 2) throw new Error('not refused');",
      "}",
    ].join("\n"),
  });
  getConfig().plugins = { outsider: { enabled: true } };
  discoverPlugins({ builtinDir, installedDir });
  await activatePlugins();
  assert.equal(getPlugin("outsider").state, "active", getPlugin("outsider").reason);
});

test("summaries say whether a secret is set, never its value", () => {
  folder(builtinDir, manifest({ id: "keyed", secrets: [{ env: "KEYED_TEST_TOKEN", label: "Token" }] }));
  process.env.KEYED_TEST_TOKEN = "super-secret-value";
  try {
    discoverPlugins({ builtinDir, installedDir });
    assert.ok(!JSON.stringify(pluginSummaries()).includes("super-secret-value"));
    assert.equal(pluginSummaries()[0].secrets[0].set, true);
  } finally {
    delete process.env.KEYED_TEST_TOKEN;
  }
});

test("a list setting's choices come from the plugin, active or not; only for settings that offer them", async () => {
  folder(builtinDir, manifest({ id: "picker", server: "server.js", settings: [
    { key: "folders", type: "list", label: "Folders", choices: true },
    { key: "teams", type: "list", label: "Teams", choices: "auto" },
    { key: "plain", type: "list", label: "Plain" },
  ] }), {
    "server.js": [
      "export async function choices(key) {",
      "  if (key === 'teams') return { unavailable: 'connect the tracker first', plugin: 'tracker' };",
      "  return key === 'folders' ? [{ value: 'Backend', group: 'Top' }, { value: 'Backend/web-app', label: 'Backend / web-app', group: 'Top' }] : [];",
      "}",
      "export default function activate() {}",
    ].join("\n"),
  });
  discoverPlugins({ builtinDir, installedDir });
  assert.equal(getPlugin("picker").state, "disabled");
  assert.deepEqual(await pluginChoices("picker", "folders"), { choices: [
    { value: "Backend", label: "Backend", group: "Top" },
    { value: "Backend/web-app", label: "Backend / web-app", group: "Top" },
  ] });
  assert.deepEqual(await pluginChoices("picker", "teams"), { choices: [], unavailable: "connect the tracker first", plugin: "tracker" });
  await assert.rejects(pluginChoices("picker", "plain"), { status: 400 });
  await assert.rejects(pluginChoices("nobody", "folders"), { status: 404 });
  // Its npm packages not there yet: it says so, instead of an error over a module that is still on its way.
  fs.writeFileSync(path.join(getPlugin("picker").dir, "package.json"), JSON.stringify({ dependencies: { "not-there-yet": "1.0.0" } }));
  assert.match((await pluginChoices("picker", "folders")).unavailable, /still being installed/);
});

test("a plugin's own npm dependencies: none, missing (not activated, install started) or ready", async () => {
  folder(builtinDir, manifest({ id: "plain-one", defaultEnabled: true }));
  const dir = folder(builtinDir, manifest({ id: "needs-deps", defaultEnabled: true, server: "server.js" }), {
    "package.json": JSON.stringify({ name: "needs-deps", private: true, dependencies: { "left-pad-fake": "1.0.0" } }),
    "server.js": "export default function activate() {}",
  });
  const found = discoverPlugins({ builtinDir, installedDir });
  assert.equal(depsState(found.find((p) => p.manifest.id === "plain-one")), "none");
  assert.equal(depsState(getPlugin("needs-deps")), "missing");
  fs.mkdirSync(path.join(dir, "node_modules", "left-pad-fake"), { recursive: true });
  fs.writeFileSync(path.join(dir, "node_modules", "left-pad-fake", "package.json"), "{}");
  assert.equal(depsState(getPlugin("needs-deps")), "ready");
  await activatePlugins();
  assert.equal(isPluginActive("needs-deps"), true);
});

test("version ranges", () => {
  assert.equal(satisfies("0.1.0", ">=0.1.0"), true);
  assert.equal(satisfies("0.1.0", ">=0.2.0"), false);
  assert.equal(satisfies("0.2.5", ">=0.2.0 <0.3.0"), true);
  assert.equal(satisfies("0.3.0", ">=0.2.0 <0.3.0"), false);
  assert.throws(() => satisfies("0.1.0", ">=banana"), /Not a version/);
});

test("its Marketplace page: icon, README and screenshots are files of its own, of the right kind", () => {
  assert.equal(validateManifest(manifest({ icon: "icon.svg", readme: "README.md", screenshots: [{ file: "shots/a.png", caption: "The widget" }] }), "/x").id, "demo");
  assert.throws(() => validateManifest(manifest({ icon: "../logo.svg" }), "/x"), /outside the plugin folder/);
  assert.throws(() => validateManifest(manifest({ icon: "icon.jpg" }), "/x"), /"icon" must be an \.svg or \.png/);
  assert.throws(() => validateManifest(manifest({ readme: "README.txt" }), "/x"), /"readme" must be a \.md/);
  assert.throws(() => validateManifest(manifest({ screenshots: [{ file: "notes.txt" }] }), "/x"), /must be an image/);
  assert.throws(() => validateManifest(manifest({ screenshots: Array.from({ length: 9 }, (_, i) => ({ file: `${i}.png` })) }), "/x"), /at most 8/);
});

test("the list carries the icon as a data URL; the README and only the declared screenshots are served", async () => {
  const { pluginReadme, pluginMediaFile } = await import("../../core/plugins.js");
  const dir = folder(builtinDir, manifest({ icon: "icon.svg", readme: "README.md", screenshots: [{ file: "shot.png", caption: "The station" }] }), {
    "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"/>', "README.md": "# Demo\nWhat it does.", "shot.png": "png", "server.js": "export default () => {}",
  });
  discoverPlugins({ builtinDir, installedDir });
  const [s] = pluginSummaries();
  assert.equal(s.icon, `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString("base64")}`);
  assert.equal(s.readme, true);
  assert.deepEqual(s.screenshots, [{ url: "/api/plugins/demo/media?file=shot.png", caption: "The station" }]);
  assert.equal(pluginReadme("demo"), "# Demo\nWhat it does.");
  assert.equal(pluginMediaFile("demo", "shot.png"), path.resolve(dir, "shot.png"));
  for (const other of ["server.js", "icon.svg", "plugin.json", "../demo/shot.png", ""]) assert.equal(pluginMediaFile("demo", other), null, other);
});

test("themes: an id and a title each, no id twice, the screensaver a script of the plugin's own", () => {
  assert.equal(validateManifest(manifest({ themes: [{ id: "night", title: "Night", screensaver: "saver.js" }, { id: "day", title: "Day" }] }), "/x").id, "demo");
  assert.throws(() => validateManifest(manifest({ themes: { id: "night" } }), "/x"), /"themes" must be a list/);
  assert.throws(() => validateManifest(manifest({ themes: [{ id: "a b", title: "A" }] }), "/x"), /a theme needs an "id"/);
  assert.throws(() => validateManifest(manifest({ themes: [{ id: "night", title: "N" }, { id: "night", title: "M" }] }), "/x"), /listed twice/);
  assert.throws(() => validateManifest(manifest({ themes: [{ id: "night", title: " " }] }), "/x"), /"title" is required/);
  assert.throws(() => validateManifest(manifest({ themes: [{ id: "night", title: "N", screensaver: "../saver.js" }] }), "/x"), /outside the plugin folder/);
  assert.throws(() => validateManifest(manifest({ themes: [{ id: "night", title: "N", screensaver: "saver.css" }] }), "/x"), /must be a \.js file/);
});

test("a theme's screensaver script is served only while its plugin runs, and only the file it names", async () => {
  const { themeScreensaverFile } = await import("../../core/plugins.js");
  const themes = [{ id: "night", title: "Night", screensaver: "saver.js" }, { id: "day", title: "Day" }];
  const dir = folder(builtinDir, manifest({ id: "skies", defaultEnabled: true, themes }), { "saver.js": "" });
  folder(builtinDir, manifest({ id: "dusk", themes: [{ id: "dusk", title: "Dusk", screensaver: "saver.js" }] }), { "saver.js": "" });
  discoverPlugins({ builtinDir, installedDir });
  await activatePlugins();
  assert.deepEqual(pluginSummaries().find((s) => s.id === "skies").themes, [{ id: "night", title: "Night" }, { id: "day", title: "Day" }]);
  assert.equal(themeScreensaverFile("skies/night"), path.resolve(dir, "saver.js"));
  for (const key of ["skies/day", "skies/noon", "dusk/dusk", "earth", "", undefined]) assert.equal(themeScreensaverFile(key), null, String(key));
});
