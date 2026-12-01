// What a plugin manifest (plugin.json) must hold: checked before a plugin is listed, installed or loaded. Pure, so CI and
// tools can check manifests without starting Kepler (scripts/check-plugins.mjs).

import path from "path";

const ID = /^[a-z][a-z0-9-]{1,39}$/;
const PLATFORMS = new Set(["win32", "darwin", "linux"]);
const CATEGORIES = new Set(["work", "code", "communication", "productivity", "media", "system", "fun"]);
const SETTING_TYPES = new Set(["bool", "number", "text", "textarea", "select", "list", "model"]);
const MEDIA_EXT = /\.(svg|png|jpe?g|webp)$/i;

// Throws with the first thing wrong in a manifest: a plugin that does not say what it is does not load.
export function validateManifest(m, dir) {
  const fail = (why) => { throw new Error(`${path.join(dir, "plugin.json")}: ${why}`); };
  if (!m || typeof m !== "object") fail("not a JSON object");
  if (!ID.test(m.id ?? "")) fail(`"id" must match ${ID}`);
  for (const k of ["name", "version", "description"]) if (typeof m[k] !== "string" || !m[k].trim()) fail(`"${k}" is required`);
  if (m.kepler != null && typeof m.kepler !== "string") fail(`"kepler" must be a version range like ">=0.1.0"`);
  if (m.platforms != null && (!Array.isArray(m.platforms) || m.platforms.some((p) => !PLATFORMS.has(p)))) fail(`"platforms" may only list ${[...PLATFORMS].join(", ")}`);
  if (m.category != null && !CATEGORIES.has(m.category)) fail(`"category" must be one of ${[...CATEGORIES].join(", ")}`);
  const inside = (rel, what) => {
    if (typeof rel !== "string" || !rel) fail(`${what} must be a relative path`);
    const abs = path.resolve(dir, rel);
    if (!abs.startsWith(path.resolve(dir) + path.sep)) fail(`${what} points outside the plugin folder`);
    return abs;
  };
  if (m.server != null) inside(m.server, `"server"`);
  for (const f of m.ui?.scripts ?? []) inside(f, `"ui.scripts"`);
  for (const f of m.ui?.styles ?? []) inside(f, `"ui.styles"`);
  // Themes: what the orbit shows at its centre and behind it instead of the Earth (their look: KeplerOrbit.registerTheme
  // in the ui scripts), and the screensaver's own script for one.
  if (m.themes != null) {
    if (!Array.isArray(m.themes) || m.themes.length > 8) fail(`"themes" must be a list of at most 8`);
    const ids = new Set();
    for (const t of m.themes) {
      if (!/^[\w-]{1,64}$/.test(t?.id ?? "")) fail(`a theme needs an "id" (letters, digits, - or _)`);
      if (ids.has(t.id)) fail(`theme "${t.id}" is listed twice`);
      ids.add(t.id);
      if (typeof t.title !== "string" || !t.title.trim()) fail(`theme "${t.id}": "title" is required`);
      if (t.screensaver != null && !/\.js$/i.test(inside(t.screensaver, `theme "${t.id}": "screensaver"`))) fail(`theme "${t.id}": "screensaver" must be a .js file`);
    }
  }
  // Its page in the Marketplace: an icon, a README, screenshots — files of the plugin's own.
  if (m.icon != null && !/\.(svg|png)$/i.test(inside(m.icon, `"icon"`))) fail(`"icon" must be an .svg or .png file`);
  if (m.readme != null && !/\.md$/i.test(inside(m.readme, `"readme"`))) fail(`"readme" must be a .md file`);
  if (m.screenshots != null) {
    if (!Array.isArray(m.screenshots) || m.screenshots.length > 8) fail(`"screenshots" must be a list of at most 8`);
    for (const s of m.screenshots) {
      if (!s || !MEDIA_EXT.test(inside(s.file, `a screenshot's "file"`))) fail(`a screenshot's "file" must be an image (.png, .jpg, .webp, .svg)`);
      if (s.caption != null && typeof s.caption !== "string") fail(`a screenshot's "caption" must be text`);
    }
  }
  for (const s of m.settings ?? []) {
    if (!/^[a-zA-Z][\w]*$/.test(s.key ?? "")) fail(`a setting needs a "key" (letters, digits, _)`);
    if (!SETTING_TYPES.has(s.type)) fail(`setting "${s.key}": "type" must be one of ${[...SETTING_TYPES].join(", ")}`);
    if (typeof s.label !== "string") fail(`setting "${s.key}": "label" is required`);
    if (s.path != null && !/^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/.test(s.path)) fail(`setting "${s.key}": "path" must be a dotted config path like mail.dropDirs`);
    if (s.placeholder != null && typeof s.placeholder !== "string") fail(`setting "${s.key}": "placeholder" must be text`);
    if (s.choices != null && s.choices !== true && s.choices !== "auto") fail(`setting "${s.key}": "choices" must be true (loaded on a click) or "auto" (loaded when shown)`);
  }
  for (const s of m.secrets ?? []) {
    if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(s.env ?? "")) fail(`a secret needs "env": an environment variable name`);
    if (typeof s.label !== "string") fail(`secret "${s.env}": "label" is required`);
  }
  return m;
}
