// The watchdog (README.md): a watcher that runs its own watch plan, read-only worker rounds when something stands out
// or changed, alerts only when a round is confident. It belongs to the watchdog plugin (plugins/watchdog): it runs only
// while that plugin is active, on the plugin's settings, driven by the plugin's task (brain/scheduler.js
// runPluginModule). Its files load on the first tick, so with the plugin off not even its tables are made.

export const plugin = "watchdog";
export const intervalSeconds = 300;

export async function evaluate({ config }) {
  await import("./alert.js"); // the card handler for the owner's answers
  const { tick } = await import("./tick.js");
  const r = await tick(config);
  return { outcome: r.outcome, stages: [] };
}

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const idOf = (body) => {
  const id = Number(body?.id);
  if (!Number.isInteger(id)) throw bad("id: a number");
  return id;
};

// What the owner may change from the station (api/brain.js): unignore — an Ignore taken back; retire / restore — a
// signal of the plan taken out or brought back; survey — a new survey at the next tick.
export async function act({ action, body }) {
  const store = await import("./store.js");
  if (action === "unignore") return { removed: store.removeIgnore(idOf(body)) };
  if (action === "retire" || action === "restore") {
    const signal = store.getSignal(idOf(body));
    if (!signal) throw bad(`no signal #${body.id}`, 404);
    if (action === "retire") store.updateSignal(signal.id, { state: "retired", why: String(body.why ?? "retired by the owner").slice(0, 300) });
    else store.updateSignal(signal.id, { state: "active", failures: 0, lastError: null });
    return { id: signal.id, state: store.getSignal(signal.id).state };
  }
  if (action === "survey") {
    store.setMeta("surveyRequested", true);
    return { requested: true };
  }
  throw bad(`no action "${action}"`, 404);
}

// What it is at, for the Watchdog station (api/brain.js).
export async function overview({ config, brief = false }) {
  const { overview } = await import("./overview.js");
  return overview(config, { brief });
}
