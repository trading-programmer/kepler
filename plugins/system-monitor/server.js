// The machine's load in the orbit (assistant/systemLoad.js, served by api/orbit.js while this plugin is active) and
// memory reserved for the server (assistant/memoryReserve.js), set within a minute of a change of the setting.

export default async function activate(ctx) {
  ctx.task({
    name: "memory-reserve",
    every: 60,
    delay: 5,
    run: async () => (await import("../../assistant/memoryReserve.js")).memoryReserveTick({ desired: ctx.settings().memoryReserveMb }),
  });
}
