// The Earth at the orbit's centre: the newest Meteosat full disk (assistant/earth.js) and the whole Earth's map from
// five geostationary satellites for the turning globe (assistant/earthMap.js), each looked for every minute and fetched
// at the plugin's interval; each warns once per reason when SLIDER cannot be read. Their routes are served with the
// orbit's (api/orbit.js) while this plugin is active.

export default async function activate(ctx) {
  const every = (key) => Math.max(15, Number(ctx.settings()[key])) * 60_000;
  ctx.task({
    name: "earth",
    every: 60,
    delay: 60,
    run: async () => (await import("../../assistant/earth.js")).earthTick({ every: every("diskIntervalMinutes") }),
  });
  ctx.task({
    name: "earth-map",
    every: 60,
    delay: 60,
    run: async () => (await import("../../assistant/earthMap.js")).earthMapTick({ every: every("mapIntervalMinutes") }),
  });
}
