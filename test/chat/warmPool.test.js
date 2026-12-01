// The warm pool (core/llm.js) over a stand-in for the SDK's startup(): no claude.exe. Lazy — nothing is spawned
// until a turn pre-spawns its key's next process; a warm process nobody takes within idleMinutes is closed and the
// next turn starts cold; cfg.llm.warmPool says when (a warm process holds a few hundred MB while it waits).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWarmPool, warmPoolConfig } from "../../core/llm.js";

// startup() as the pool sees it: a promise of a WarmQuery, closed at most once.
function fakeStartup() {
  const spawned = [];
  const start = ({ options }) => {
    const w = { options, closed: 0, close() { this.closed++; } };
    spawned.push(w);
    return Promise.resolve(w);
  };
  return { start, spawned };
}
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const opts = (systemPrompt) => ({ model: "m", systemPrompt, mcpServers: { kepler: {} }, env: { A: "1" } });

test("lazy: a key is cold until a turn pre-spawned its next process; options that differ discard it", async () => {
  const { start, spawned } = fakeStartup();
  const pool = createWarmPool({ start, idleMs: () => 0 });
  assert.equal(await pool.take("voice", opts("p")), null); // first turn: cold, nothing spawned for it
  assert.equal(spawned.length, 0);

  pool.prewarm("voice", opts("p"));                        // after the turn: the next one waits
  assert.equal(spawned.length, 1);
  assert.equal(await pool.take("voice", { ...opts("p"), mcpServers: { kepler: { other: 1 } }, env: {} }), spawned[0]); // per-subprocess parts do not count
  assert.equal(pool.has("voice"), false);

  pool.prewarm("voice", opts("p"));
  assert.equal(await pool.take("voice", opts("changed")), null); // a mismatch starts cold…
  await tick(0);
  assert.equal(spawned[1].closed, 1);                             // …and closes the one that waited
});

test("a warm process nobody takes within the idle time is closed; the next turn starts cold", async () => {
  const { start, spawned } = fakeStartup();
  const pool = createWarmPool({ start, idleMs: () => 30 });
  pool.prewarm("dashboard", opts("p"));
  await tick(60);
  assert.equal(spawned[0].closed, 1);
  assert.equal(pool.has("dashboard"), false);
  assert.equal(await pool.take("dashboard", opts("p")), null);

  pool.prewarm("dashboard", opts("p"));                       // the turn warms it again
  const taken = await pool.take("dashboard", opts("p"));      // taken in time: its idle timer is gone
  await tick(60);
  assert.equal(taken, spawned[1]);
  assert.equal(spawned[1].closed, 0);
});

test("idle 0 keeps a warm process; a newer one for its key replaces and closes it", async () => {
  const { start, spawned } = fakeStartup();
  const pool = createWarmPool({ start, idleMs: () => 0 });
  pool.prewarm("board", opts("p"));
  await tick(30);
  assert.equal(pool.has("board"), true);
  pool.prewarm("board", opts("p"));
  await tick(0);
  assert.deepEqual(spawned.map((w) => w.closed), [1, 0]);
});

test("cfg.llm.warmPool: warm at boot and closed after 30 idle minutes unless the config says otherwise; a wrong value throws", () => {
  assert.deepEqual(warmPoolConfig({}), { atBoot: true, idleMinutes: 30 });
  assert.deepEqual(warmPoolConfig({ llm: { warmPool: { atBoot: false, idleMinutes: 0 } } }), { atBoot: false, idleMinutes: 0 });
  assert.throws(() => warmPoolConfig({ llm: { warmPool: { idleMinutes: "30" } } }), /idleMinutes/);
  assert.throws(() => warmPoolConfig({ llm: { warmPool: { atBoot: "no" } } }), /atBoot/);
});
