// The plugin's settings where no activate(ctx) is at hand (the modules it registers, the MCP hub's own process): the
// manifest's defaults overlaid with config `plugins.<id>`, exactly as ctx.settings() reads them.
import fs from "node:fs";
import { getConfig } from "../../core/config.js";

const manifest = JSON.parse(fs.readFileSync(new URL("./plugin.json", import.meta.url), "utf8"));
const defaults = Object.fromEntries((manifest.settings ?? []).map((s) => [s.key, s.default ?? null]));

export const settings = () => ({ ...defaults, ...(getConfig().plugins?.[manifest.id] ?? {}) });
