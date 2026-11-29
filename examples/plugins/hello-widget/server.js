// Hello widget, the server side: the counter lives here, so every open orbit page (VS Code, a browser, the phone) shows
// the same number. The page asks with KeplerOrbit.send("hello-widget", type, data); ctx.orbit.on(type) answers it.

export default async function activate(ctx) {
  let count = 0;

  ctx.orbit.on("count", () => ({ count }));

  ctx.orbit.on("increment", ({ by } = {}) => {
    const step = Number(by);
    if (!Number.isInteger(step) || step < 1 || step > 100) throw new Error("by must be a whole number from 1 to 100");
    count += step;
    // Every other open page hears it too (KeplerOrbit.on("hello-widget", "count", …)).
    ctx.orbit.broadcast("count", { count });
    return { count };
  });

  ctx.log.info("ready");
}
