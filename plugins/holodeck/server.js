// The Holodeck: holograms streamed as the model writes them (assistant/holodeck/), its routes and chat tools.

export default async function activate(ctx) {
  const { default: createHolodeckRouter } = await import("../../api/holodeck.js");
  ctx.apiRouter((router) => router.use(createHolodeckRouter()));
  const { default: holodeckTools } = await import("../../assistant/tools/holodeck.js");
  for (const t of holodeckTools) ctx.tool({ ...t, outward: true });
}
