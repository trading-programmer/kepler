// A browser for the sessions. Leading the owner's Chrome through its extension costs a picture and a round trip a step; here
// a session gets the page as text and gives several steps at once. It runs in a process of its own (serve.mjs), which
// assistant/mcpHub.js starts and enters in Claude Code like Kepler's other shared servers. Here only Settings' connection test.
const NAME = "kepler-browser";

export default async function activate(ctx) {
  ctx.testConnection(async () => {
    if (ctx.settings().claudeTools === false) return { ok: false, detail: "Tools for Claude sessions is off" };
    const { hubPorts, hubToken } = await ctx.import("assistant/mcpHub.js"), port = hubPorts()[NAME];
    if (!port) return { ok: false, detail: "It runs from Kepler's next start on" };
    const r = await fetch(`http://127.0.0.1:${port}/status`, { headers: { authorization: `Bearer ${hubToken()}` }, signal: AbortSignal.timeout(5000) }).catch(() => null);
    if (!r) return { ok: false, detail: "Its process does not answer: restart Kepler" };
    const s = await r.json();
    if (!r.ok) return { ok: false, detail: s.error };
    const n = (x, one) => `${x} ${one}${x === 1 ? "" : "s"}`;
    return { ok: true, detail: `${s.program}: ${s.open ? `open${s.visible ? " as a window" : ""}, ${n(s.tabs, "tab")} of ${n(s.sessions, "session")}` : "closed, it opens when a session needs it"}` };
  });
}
