// The plugins' side of the orbit: a plugin's UI (KeplerOrbit in media/orbit.js) sends { type: "plugin", plugin, msg,
// data, rid } up its page's channel; the host hands it to the handler the plugin registered with ctx.orbit.on(msg)
// (core/pluginContext.js) and answers that page alone with { type: "plugin:reply", rid, ok, data | error }. A plugin's
// ctx.orbit.broadcast(type, data) reaches every open orbit page as { type: "plugin:event", plugin, msg, data }.

import { orbitHandlers } from "../core/plugins.js";

const pages = new Set(); // the send() of every open orbit page

// An orbit page's host joins the broadcasts; the function returned leaves them (its dispose).
export function joinBroadcasts(send) {
  pages.add(send);
  return () => pages.delete(send);
}

// A message of the orbit's own for every open page (the theme one page picked: assistant/orbitHost.js).
export function toEveryPage(m) {
  for (const send of pages) send(m);
  return pages.size;
}

export function broadcast(pluginId, type, data) {
  if (typeof type !== "string" || !type) throw new Error(`[plugin:${pluginId}] orbit.broadcast() needs a message type`);
  const m = { type: "plugin:event", plugin: pluginId, msg: type, data: data ?? null };
  for (const send of pages) send(m);
  return pages.size;
}

// A page's message to a plugin: its handler's answer goes back to that page by the request id. handlers: plugin id →
// Map(type → handler) | null (core/plugins.js orbitHandlers; a test's own). origin: where the page is, "pc" or "phone":
// the handler's second argument carries it.
export async function handlePluginMessage(msg, send, { handlers = orbitHandlers, origin = "pc" } = {}) {
  const reply = (r) => { if (msg.rid != null) send({ type: "plugin:reply", rid: msg.rid, plugin: msg.plugin, msg: msg.msg, ...r }); };
  const own = typeof msg.plugin === "string" ? handlers(msg.plugin) : null;
  if (!own) return reply({ ok: false, error: `no active plugin "${msg.plugin}"` });
  const handler = own.get(msg.msg);
  if (!handler) return reply({ ok: false, error: `${msg.plugin} has no orbit handler for "${msg.msg}"` });
  try {
    reply({ ok: true, data: (await handler(msg.data ?? null, { origin })) ?? null });
  } catch (e) {
    console.warn(`[plugin:${msg.plugin}] orbit "${msg.msg}" failed: ${e.message}`);
    reply({ ok: false, error: e.message });
  }
}
