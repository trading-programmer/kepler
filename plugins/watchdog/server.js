// The watchdog: learns what to watch from the tools this machine reaches, judges each signal against its own history and
// alerts when a round is confident (brain/modules/onCall, see its README.md). This plugin runs its tick and gives the
// chat its tools for the findings; switched off, nothing of it runs.

export default async function activate(ctx) {
  const { default: findingTools } = await import("../../assistant/tools/oncall.js");
  for (const t of findingTools) ctx.tool({ ...t, outward: t.name === "answerOnCallFinding" });

  // The live feed (the wire plugin): its alerts, and signals leaving or regaining their usual range.
  const { watchdogFeed } = await import("./feed.js");
  const store = () => import("../../brain/modules/onCall/store.js");
  const { readRounds, getMeta } = await store();
  ctx.feed(watchdogFeed({ rounds: ({ since }) => readRounds({ since, limit: 200 }), lastPass: () => getMeta("lastPass") }));

  // Every minute; the module's own interval (5 min) decides when it ticks, recorded with the brain's runs.
  ctx.task({
    name: "tick",
    every: 60,
    delay: 45,
    run: async () => (await import("../../brain/scheduler.js")).runPluginModule("onCall"),
  });
}
