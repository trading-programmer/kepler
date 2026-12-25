// assistant/orbitChannel.js — the channels of the orbit's pages: one per client, its host (assistant/orbitHost.js) behind
// it. A client is reached through a sink — the SSE stream of a browser, the phone app or a VS Code webview
// (api/orbit.js): sink.send(event, data, id) for `hello` and every `m`, sink.end() when the channel goes. A sink that drops leaves its host for a grace period, hidden: the client comes back
// to it (hello { fresh: false }) or, after a Kepler restart, to a new one (fresh: true).
// What is said aloud (`talk`) has a number: a network that changes leaves a dead stream nobody notices at once, and what
// went into it comes again when the client is back and says the last it got. All else the page catches up on by itself.
// What a client sends comes in numbered batches: one it heard no answer to comes again, and is taken once.

export function createChannels({ createHost, graceMs = 120_000 }) {
  const clients = new Map(); // client id → { page, host, sink, queue, pending, rid, gone, nth, said: speech sent of the item being said, batch: the last one of its messages, { load, n } }

  function open(id, page, origin) {
    const c = { page, sink: null, queue: [], pending: new Map(), rid: 0, gone: null, nth: 0, said: [], batch: null };
    // Away (between a sink's drop and its return), what goes to the page waits.
    const emit = (m) => { if (c.sink) deliver(c, m); else c.queue.push(m); };
    // timeoutMs (the diagnostics assistant/ide.js asks a VS Code window for): a question not answered by then fails, and
    // its late answer is dropped. Without it a question waits for its client (a modal waits for the owner).
    const ui = {
      tell: (type, payload) => emit({ ...payload, type: "host:" + type }),
      ask: (type, payload, { timeoutMs } = {}) => new Promise((resolve, reject) => {
        const rid = ++c.rid;
        const timer = timeoutMs && setTimeout(() => {
          c.pending.delete(rid);
          reject(Object.assign(new Error(`no answer to ${type} within ${timeoutMs} ms`), { code: "TIMEOUT" }));
        }, timeoutMs);
        c.pending.set(rid, (value) => { clearTimeout(timer); resolve(value); });
        emit({ ...payload, type: "host:" + type, rid });
      }),
    };
    c.host = createHost({ page, send: emit, ui, origin });
    c.dispose = () => {
      clearTimeout(c.gone);
      clients.delete(id);
      c.host.dispose();
      for (const resolve of c.pending.values()) resolve(null); // a question its client will not answer any more
      // Its sink ends without its drop setting a wait for a return (the sink is not the client's any more).
      const sink = c.sink;
      c.sink = null;
      sink?.end();
    };
    clients.set(id, c);
    return c;
  }

  function deliver(c, m) {
    if (m.type !== "talk") { c.sink.send("m", m); return; }
    c.said.push({ nth: ++c.nth, m });
    c.sink.send("m", m, c.nth);
  }

  // A client's sink comes (first, or back): hello, then what waited. Throws { status, message } for a client id that
  // holds another page, or a page there is none of. origin: where the client is, "pc" or "phone" (core/access.js).
  // since: the number of the last speech it got; null: it does not say, and gets none again.
  function attach(id, page, sink, { origin = "pc", since = null } = {}) {
    let c = clients.get(id);
    const fresh = !c;
    if (c && c.page !== page) throw Object.assign(new Error(`client ${id} holds a ${c.page} page`), { status: 409 });
    if (!c) {
      try { c = open(id, page, origin); } catch (e) { throw Object.assign(e, { status: 400 }); }
    }
    clearTimeout(c.gone);
    const was = c.sink;
    c.sink = null;
    was?.end(); // a second sink for one client: the newer wins
    const again = fresh || since === null ? [] : c.said.filter((x) => x.nth > since);
    sink.send("hello", { fresh }, again.length ? since : c.nth);
    c.sink = sink;
    for (const { m, nth } of again) sink.send("m", m, nth);
    for (const m of c.queue.splice(0)) deliver(c, m);
    return { fresh };
  }

  // The page a client's channel holds; null: none (gone, or never opened).
  const pageOf = (id) => clients.get(id)?.page ?? null;

  // A sink dropped (its stream closed): nobody looks — the host's streams and polls rest — until it comes back.
  function detach(id, sink) {
    const c = clients.get(id);
    if (!c || c.sink !== sink) return;
    c.sink = null;
    c.host.visible(false);
    c.gone = setTimeout(c.dispose, graceMs);
    c.gone.unref?.();
  }

  // The client's messages, in order: its own (host:reply, host:visible, host:bye) and its page's; false: no such
  // channel (gone, or Kepler restarted) — the client opens it again. onSeed: a client's host:seed. load, batch: which load of
  // the page sends, and the number of its batch.
  function post(id, messages, { onSeed, load = null, batch = null } = {}) {
    const c = clients.get(id);
    if (!c) return false;
    if (load !== null && batch !== null) {
      if (c.batch?.load === load && batch <= c.batch.n) return true; // it did not hear that it got through
      c.batch = { load, n: batch };
    }
    for (const m of messages ?? []) {
      if (m?.type === "host:reply") { c.pending.get(m.rid)?.(m.value ?? null); c.pending.delete(m.rid); continue; }
      if (m?.type === "host:visible") { c.host.visible(!!m.visible); continue; }
      if (m?.type === "host:seed") { onSeed?.(m); continue; }
      if (m?.type === "host:bye") { c.dispose(); return true; }
      if (m?.type === "talk" || m?.type === "talkStop") c.said = []; // it has the item before, or wants no more of it
      // Each started before the next (an action that asks its client waits for the answer, not the rest).
      Promise.resolve(c.host.handle(m)).catch((e) => console.error(`[orbit] ${m?.type}: ${e.stack ?? e.message}`));
    }
    return true;
  }

  return { attach, detach, post, pageOf };
}
