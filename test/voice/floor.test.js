// One voice at a time (assistant/floor.js): here, and between two Keplers that tell each other.
import test from "node:test";
import assert from "node:assert/strict";
import { createFloor } from "../../assistant/floor.js";

// A clock that jumps to whoever waits next.
function clock() {
  let t = 1_000_000;
  const waiting = [];
  return {
    now: () => t, sleep: (ms) => new Promise((r) => waiting.push({ at: t + ms, r })),
    async run(ms) {
      for (const end = t + ms; ;) {
        await new Promise((r) => setImmediate(r));
        waiting.sort((a, b) => a.at - b.at);
        if (!waiting.length || waiting[0].at > end) { t = end; return; }
        const w = waiting.shift();
        t = Math.max(t, w.at);
        w.r();
      }
    },
  };
}
const starts = (floor, c, said, who, ms, o) => floor.take(who, o).then(() => { said.push([who, c.now() - 1_000_000]); floor.sounds(who, ms); });

test("who comes second waits until the first is through; going on needs no waiting", async () => {
  const c = clock(), f = createFloor(c), said = [];
  await starts(f, c, said, "a", 5000);
  assert.deepEqual([f.free("a"), f.free("b")], [true, false]);
  starts(f, c, said, "b", 1000);
  await c.run(3000);
  f.sounds("a", 2000); // a's next sentence
  await c.run(3500);
  assert.equal(said.length, 1);
  await c.run(3000);
  assert.deepEqual(said.map(([w]) => w), ["a", "b"]);
  assert.ok(said[1][1] >= 7000 && said[1][1] < 9000, `after both of a's sentences: ${said[1][1]}`);
});

test("an answer the owner waits for goes first, cut off means free, and who does not want to any more takes nothing", async () => {
  const c = clock(), f = createFloor(c), said = [], stop = new AbortController();
  await starts(f, c, said, "a", 60_000);
  await starts(f, c, said, "answer", 1000, { direct: true });
  assert.equal(said.length, 2);
  starts(f, c, said, "b", 1000);
  const never = f.take("c", { signal: stop.signal });
  stop.abort();
  await c.run(5000);
  await never;
  f.leave("a");
  await c.run(3000);
  assert.deepEqual(said.map(([w]) => w), ["a", "answer", "b"]);
});

test("two Keplers: one waits for the other, and when both begin at once only one does", async () => {
  const c = clock(), a = createFloor(c), b = createFloor(c), said = [];
  a.join("aaa", (m) => c.sleep(5).then(() => b.heard("aaa", m)));
  b.join("bbb", (m) => c.sleep(5).then(() => a.heard("bbb", m)));
  a.came(); b.came();
  await c.run(10);
  const both = [starts(a, c, said, "session", 4000), starts(b, c, said, "session", 4000)];
  await c.run(20_000);
  await Promise.all(both);
  assert.equal(said.length, 2);
  assert.ok(said[1][1] - said[0][1] >= 4000, `one after the other: ${JSON.stringify(said)}`);
  starts(a, c, said, "session", 600_000);
  await c.run(8000);
  assert.equal(said.length, 3);
  assert.equal(b.free("pc"), false);
  b.gone("aaa");
  assert.equal(b.free("pc"), true, "nobody waits for one that is gone");
});

test("quiet for a while: a voice is over a little later than reckoned", async () => {
  const c = clock(), f = createFloor(c);
  assert.equal(f.free("room", 3000), true, "nobody ever spoke");
  f.sounds("session", 1000);
  await c.run(2000);
  assert.deepEqual([f.free("room"), f.free("room", 3000), f.free("session", 3000)], [true, false, true]);
  await c.run(2000);
  assert.equal(f.free("room", 3000), true);
});

test("who took the floor and has nothing to say gives it back, but keeps it while its last words sound", async () => {
  const c = clock(), f = createFloor(c);
  await f.take("a");
  assert.equal(f.free("b"), false, "its first sound is still being made");
  f.pass("a");
  assert.equal(f.free("b"), true);
  await f.take("a");
  f.sounds("a", 5000);
  await f.take("a"); // the turn's next item: nothing in it is said
  f.pass("a");
  assert.equal(f.free("b"), false, "what it said before is still heard");
  await c.run(5000);
  assert.equal(f.free("b"), true);
});

test("the owner talks: the floor is theirs as long as they do and a moment after, and the others are told now and then", async () => {
  const c = clock(), f = createFloor(c), told = [];
  f.join("k1", (m) => told.push(m.ms));
  for (let i = 0; i < 80; i++) { f.owner("o", 5000); await c.run(128); } // ten seconds, a piece of sound at a time
  assert.equal(f.free("a"), false);
  assert.ok(told.length > 2 && told.length < 8, `told ${told.length} times`);
  await c.run(5000);
  assert.equal(f.free("a"), true, "the microphone went away in the middle of it");
});
