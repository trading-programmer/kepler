// Checks every built-in plugin's manifest, the example plugins and the marketplace registry, without starting Kepler.
// CI runs it; so can you: node scripts/check-plugins.mjs

import fs from "node:fs";
import path from "node:path";
import { validateManifest } from "../core/pluginManifest.js";

let problems = 0;
const fail = (msg) => { problems++; console.error(`✗ ${msg}`); };

for (const root of ["plugins", path.join("examples", "plugins")]) {
  if (!fs.existsSync(root)) continue;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    const file = path.join(dir, "plugin.json");
    if (fs.readdirSync(dir).every((f) => f === "node_modules")) continue; // what git leaves of a plugin that was removed; Kepler passes it over too
    try {
      const m = validateManifest(JSON.parse(fs.readFileSync(file, "utf-8")), dir);
      if (m.id !== entry.name) throw new Error(`folder "${entry.name}" holds plugin "${m.id}"`);
      for (const rel of [m.server, ...(m.ui?.scripts ?? []), ...(m.ui?.styles ?? [])].filter(Boolean)) {
        if (!fs.existsSync(path.join(dir, rel))) throw new Error(`${rel} is named in plugin.json but missing`);
      }
      console.log(`✓ ${dir}`);
    } catch (e) {
      fail(`${dir}: ${e.message}`);
    }
  }
}

const registry = JSON.parse(fs.readFileSync(path.join("registry", "index.json"), "utf-8"));
if (!Array.isArray(registry.plugins)) fail("registry/index.json: no plugins list");
for (const e of registry.plugins ?? []) {
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(e.id ?? "")) fail(`registry: bad id ${JSON.stringify(e.id)}`);
  if (!/^https:\/\//.test(e.repo ?? "")) fail(`registry ${e.id}: repo must be an https URL`);
  if (!/^[0-9a-f]{40}$/.test(e.commit ?? "")) fail(`registry ${e.id}: commit must be a full commit hash`);
}
console.log(`✓ registry/index.json (${registry.plugins?.length ?? 0} plugins)`);

if (problems) {
  console.error(`${problems} problem(s)`);
  process.exit(1);
}
