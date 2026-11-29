// What must exist before the rest of Kepler loads: the data folder and a config file. A first start writes an empty
// config; the setup wizard (/setup) fills it, and `setup.completedAt` marks it done. Imports nothing of Kepler's own:
// core/config.js watches data/config.json from the moment it is imported.

import fs from "fs";
import path from "path";

export const DATA_DIR = path.resolve("data");
export const CONFIG_FILE = path.join(DATA_DIR, "config.json");

export function prepareDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(CONFIG_FILE)) {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({ setup: { startedAt: new Date().toISOString() } }, null, 2));
    console.log(`[kepler] first start: wrote ${CONFIG_FILE}; finish the setup in the browser`);
  }
}
