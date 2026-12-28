// The whole Earth's map from five geostationary satellites for the screensaver's turning globe (assistant/earthMap.js),
// looked for every minute and fetched at the plugin's interval, while the screensaver that shows it is on; it warns once per
// reason when SLIDER cannot be read. Its routes are served with the orbit's (api/orbit.js) while this plugin is active.
import { isPluginActive } from "../../core/plugins.js";

export default async function activate(ctx) {
  ctx.task({
    name: "earth-map",
    every: 60,
    delay: 60,
    run: async () => {
      if (!isPluginActive("screensaver")) return;
      await (await import("../../assistant/earthMap.js")).earthMapTick({ every: Math.max(15, Number(ctx.settings().mapIntervalMinutes)) * 60_000 });
    },
  });
}
