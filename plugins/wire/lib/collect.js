// One collecting round: every feed source the active plugins contribute (ctx.feed) is read for what is new since its
// watermark — a source that waits (its backoff, the work network) is passed over —, the items bundled into stories, the
// source's state kept. A source rate-limited (429) waits as long as it was told, else longer each time; any other
// failure waits 5, 10, 20 … minutes, at most an hour. Its calls are counted per day for the station.

const TICKET = /\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/g;

// The story an item belongs to: its own group (a chat), else the first ticket it names among the known projects, else
// the pull request it is about, else itself. ticketKeys(text) → the keys of the known projects (assistant/memoryStore.js).
const isTicket = (s) => /^[A-Z][A-Z0-9]{1,9}-\d{1,6}$/.test(s);
export function storyKey(item, ticketKeys = (t) => String(t).match(TICKET) ?? []) {
  if (item.group) return item.group;
  const refs = item.refs ?? [];
  const known = (k) => ticketKeys(k).includes(k);
  const ticket = [...refs.filter(isTicket), ...ticketKeys(item.text)].find(known);
  if (ticket) return `ticket:${ticket}`;
  return refs.find((r) => r.startsWith("pr:")) ?? `item:${item.id}`;
}

const MAX_BACKOFF_MS = 3_600_000;
export function backoffMs(error, failures) {
  if (error?.status === 429) return Math.min(MAX_BACKOFF_MS, Math.max(60, Number(error.retryAfter) || 60 * 2 ** Math.min(failures, 5)) * 1000);
  return Math.min(MAX_BACKOFF_MS, 5 * 60_000 * 2 ** Math.max(0, failures - 1));
}

// An item a source gave, checked: what is missing makes it no item (said once per round and source).
function validItem(it) {
  return it && typeof it.id === "string" && it.id && typeof it.text === "string" && it.text.trim() && !Number.isNaN(Date.parse(it.at));
}

// sources: [{ key, plugin, label, how, network?, read }]; store (store.js); networkUp() → whether the work network is
// there; keyOf(item) → its story key. Returns { added, bySource }.
export async function collect({ sources, store, keyOf, networkUp = async () => true, now = Date.now(), log = console }) {
  const day = new Date(now).toLocaleDateString("sv-SE");
  const added = [], bySource = {};
  for (const src of sources) {
    const row = store.source(src.key);
    const counts = row.day === day ? { calls: row.calls, free: row.free, items: row.items } : { calls: 0, free: 0, items: 0 };
    store.saveSource(src.key, { plugin: src.plugin ?? null, label: src.label ?? src.key, how: src.how ?? null, day, ...counts });
    if (row.backoff_until && Date.parse(row.backoff_until) > now) { bySource[src.key] = "waits"; continue; }
    let needsNetwork = false;
    try { needsNetwork = !!src.network?.(); } catch { needsNetwork = false; }
    if (needsNetwork && !(await networkUp())) {
      store.saveSource(src.key, { waits: "the work network" });
      bySource[src.key] = "network";
      continue;
    }
    const startedAt = new Date(now).toISOString();
    const state = row.state ?? {};
    const ctx = { since: row.watermark ?? null, state, call: (n = 1) => { counts.calls += n; }, free: (n = 1) => { counts.free += n; } };
    try {
      const items = (await src.read(ctx)) ?? [];
      // An item's topic — the recurring thing it is about, what a mute names — its source's own, else the source and place.
      const good = items.filter(validItem).map((it) => ({
        ...it, source: src.key, at: new Date(it.at).toISOString(),
        topic: it.topic ?? `${src.key}:${it.place ?? "?"}`, topicLabel: it.topicLabel ?? it.place ?? src.label ?? src.key,
      }));
      if (good.length < items.length) log.warn(`[wire] ${src.key}: ${items.length - good.length} item(s) without id, time or text left out`);
      const fresh = store.addItems(good, keyOf, startedAt);
      counts.items += fresh.length;
      added.push(...fresh);
      store.saveSource(src.key, { ...counts, last_run_at: startedAt, last_ok_at: startedAt, watermark: startedAt, state: ctx.state, failures: 0, backoff_until: null, error: null, waits: null });
      bySource[src.key] = fresh.length;
    } catch (e) {
      const failures = (row.failures ?? 0) + 1, wait = backoffMs(e, failures);
      const until = new Date(now + wait).toISOString();
      store.saveSource(src.key, { ...counts, last_run_at: startedAt, failures, backoff_until: until, error: String(e.message ?? e).split("\n")[0].slice(0, 300), waits: null });
      if (failures === 1 || e.status === 429) log.warn(`[wire] ${src.key}: ${e.message} — waits until ${until.slice(11, 16)} UTC`);
      bySource[src.key] = "failed";
    }
  }
  return { added, bySource };
}
