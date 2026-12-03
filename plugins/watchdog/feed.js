// The live feed's source from the watchdog (the wire plugin reads it, ctx.feed), no request: its alerts since the last
// read, and a signal that left its usual range at the last pass — or came back to it. Each signal a story of its own.

// rounds({ since }) → the watchdog's rounds since then (store.js readRounds); lastPass() → its last pass (meta).
export function watchdogFeed({ rounds, lastPass }) {
  return {
    key: "watchdog", label: "Watchdog", how: "its alerts and passes · no extra call",
    read: async (ctx) => {
      const since = ctx.since ?? new Date(Date.now() - 6 * 3_600_000).toISOString();
      // Rounds are read by when they were made, an alert goes out later (after its session, or held while muted): the
      // rounds of a day before, those that alerted since the last read.
      const made = new Date(Date.parse(since) - 24 * 3_600_000).toISOString();
      const out = rounds({ since: made }).filter((r) => r.alertedAt && r.alertedAt >= since && r.verdict?.alert && r.verdict.title).map((r) => ({
        id: `wd:${r.id}`, at: r.alertedAt, text: `${r.verdict.title}${r.verdict.scope ? ` (${r.verdict.scope})` : ""}${r.verdict.message ? `: ${r.verdict.message}` : ""}`,
        place: r.verdict.scope ?? "Watchdog", refs: [], mine: true, level: r.verdict.kind === "notice" ? "normal" : "high",
      }));
      const pass = lastPass();
      if (!pass?.at) return out;
      const was = new Set(ctx.state.out ?? []), now = new Set((pass.outliers ?? []).map((o) => o.signal));
      if (ctx.state.passAt !== pass.at) {
        const names = ctx.state.names ?? {};
        for (const o of pass.outliers ?? []) {
          names[o.signal] = `${o.name}${o.scope ? ` (${o.scope})` : ""}`;
          if (was.has(o.signal)) continue;
          out.push({ id: `wd:out:${o.signal}:${pass.at}`, at: pass.at, text: `${o.name}${o.scope ? ` (${o.scope})` : ""} out of its usual range: ${o.value}, usually ${o.usual}`, place: o.scope ?? "Watchdog", group: `wd:signal:${o.signal}`, mine: true, level: "normal" });
        }
        for (const id of was) {
          if (now.has(id)) continue;
          out.push({ id: `wd:back:${id}:${pass.at}`, at: pass.at, text: `${names[id] ?? "A signal"} back in its usual range`, place: "Watchdog", group: `wd:signal:${id}`, mine: true, level: "low" });
          delete names[id];
        }
        ctx.state.names = names;
        ctx.state.out = [...now];
        ctx.state.passAt = pass.at;
      }
      return out;
    },
  };
}
