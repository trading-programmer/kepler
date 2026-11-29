// The morning edition's settings as plugin.json declares them, overlaid with config `plugins.morning-edition` — read
// here so assistant/edition.js and assistant/briefing.js see the same values as the plugin's ctx.settings().

import fs from "node:fs";
import { getConfig } from "../../core/config.js";

const manifest = JSON.parse(fs.readFileSync(new URL("./plugin.json", import.meta.url), "utf-8"));
const DEFAULTS = Object.fromEntries((manifest.settings ?? []).map((s) => [s.key, s.default ?? null]));

export const editionSettings = () => ({ ...DEFAULTS, ...(getConfig().plugins?.["morning-edition"] ?? {}) });
