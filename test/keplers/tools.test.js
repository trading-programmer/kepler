import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import express from "express";
import { buildContext } from "../../assistant/chatAgent.js";
import { useKeplers } from "../../assistant/keplers/current.js";
import { keplersBlock } from "../../assistant/keplers/index.js";
import tools, { pickKepler } from "../../assistant/tools/keplers.js";
import { OUTWARD_TOOLS, channelTools, frontDeskTools } from "../../assistant/tools/index.js";
import createKeplersRouter from "../../api/keplers.js";

const work = { id: "w", name: "Work laptop", connected: true, about: { about: "The team's repositories.", repos: ["billing"], plugins: ["Teams"], may: { act: false } } };
const home = { id: "h", name: "Attic", connected: false, why: "nothing answers at its address", about: null };
afterEach(() => useKeplers(null));
const run = (name, args) => tools.find((x) => x.name === name).handler(args);

test("the one meant is found by its name or a piece of it, an absent one is said to be", () => {
  assert.equal(pickKepler("work", [work, home]).id, "w");
  assert.equal(pickKepler("the work laptop", [work, home]).id, "w");
  assert.equal(pickKepler(undefined, [work]).id, "w");
  assert.throws(() => pickKepler(undefined, [work, home]), /which one: "Work laptop", "Attic"/);
  assert.throws(() => pickKepler("office", [work, home]), /no Kepler is called "office"/);
  assert.throws(() => pickKepler("attic", [work, home]), /cannot be reached right now \(nothing answers/);
  assert.throws(() => pickKepler("x", []), /no other Kepler is paired/);
});

test("ask, tell and do go to the other one, and what still runs is said to run", async () => {
  const sent = [];
  let answer = { text: "three builds are red" };
  useKeplers({ all: () => [work], call: async (id, does, input) => { sent.push([id, does, input.text]); return answer; } });
  assert.equal(await run("keplerAsk", { text: "which builds are red?" }), '"Work laptop" answers:\nthree builds are red');
  assert.equal(await run("keplerTell", { kepler: "work", text: "lunch" }), '"Work laptop" has the message.');
  answer = { running: true };
  assert.match(await run("keplerDo", { text: "start the build" }), /still working on it/);
  assert.deepEqual(sent, [["w", "ask", "which builds are red?"], ["w", "tell", "lunch"], ["w", "act", "start the build"]]);
});

test("the owner's channels and the front desk have them only while it is on; a colleague and a question from another Kepler never", () => {
  const names = (list) => list.map((x) => x.name).filter((n) => n.startsWith("kepler"));
  assert.deepEqual(names(frontDeskTools()), []);
  useKeplers({ all: () => [work] });
  assert.deepEqual(names(frontDeskTools()), ["keplerAsk", "keplerTell", "keplerDo"]);
  assert.deepEqual(names(channelTools({ isDashboard: true })), ["keplerAsk", "keplerTell", "keplerDo"]);
  assert.deepEqual(names(channelTools({ isDashboard: false })), []);
  assert.ok(["keplerAsk", "keplerTell", "keplerDo"].every((n) => OUTWARD_TOOLS.has(n)), "a read-only turn has none of them");
});

test("a question from another Kepler changes nothing here: no timer, no time away, no talk, no picture", () => {
  const plugin = (file) => fs.readFileSync(new URL(`../../plugins/${file}/server.js`, import.meta.url), "utf8");
  for (const n of ["setAway", "talkMode", "drawSketch"]) assert.ok(OUTWARD_TOOLS.has(n), n);
  for (const [file, names] of [["timers", ["timerSet", "timerCancel"]], ["mascot-evolution", ["mascotEvolve", "mascotUseLook"]], ["own-time", ["ownTime"]]]) for (const n of names) assert.match(plugin(file).split(`name: "${n}"`)[1].split("handler:")[0], /outward: true/, n);
});

test("every way a turn of the owner's gets its context names the others; a question from one of them does not", async () => {
  useKeplers({ all: () => [work], call: async () => ({ sessions: [{ id: "1", title: "Billing main", repo: "billing", status: "working", at: new Date().toISOString(), said: "fix the rounding" }] }) });
  for (const ctx of [{ chatId: "dashboard:owner" }, { chatId: "dashboard:owner", voice: true }]) {
    const c = await buildContext("which builds are red?", { ...ctx, senderName: "Alex" });
    for (const part of ["dynamicContext", "turnBlocks", "fullPrompt"]) {
      assert.match(c[part], /"Work laptop" \(connected\)/, part);
      assert.match(c[part], /- "Billing main" on "Work laptop" in billing, working; .* said to it last: "fix the rounding"/, part);
    }
    assert.doesNotMatch(c.staticPrompt, /Work laptop/, "a warm process keeps its prompt");
  }
  assert.doesNotMatch((await buildContext("which builds are red?", { chatId: "dashboard:kepler:w", senderName: "Alex", readOnly: true })).fullPrompt, /Work laptop/);
});

test("the prompt says who there is, what each knows and what it takes", () => {
  assert.equal(keplersBlock(), "");
  useKeplers({ all: () => [work, home] });
  const text = keplersBlock();
  assert.match(text, /"Work laptop" \(connected\): The team's repositories\.; repositories: billing; plugins: Teams; takes no work/);
  assert.match(text, /"Attic" \(NOT reachable right now\)/);
});

test("the routes: the state without a key, refusals with their reason", async (t) => {
  const calls = [];
  let net = null;
  const app = express().use(express.json()).use("/api", createKeplersRouter({ keplers: () => net })), server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  t.after(() => server.close());
  const api = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/keplers${path}`, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  assert.deepEqual(await api("GET", ""), { status: 200, on: false, enabled: false, me: null, keplers: [], pairing: null, notes: [] });
  assert.equal((await api("POST", "/pair", { address: "x" })).status, 409);
  let open = 0;
  net = { openForPairing: () => { open++; }, me: () => ({ id: "me", name: "Home", port: 1 }), all: () => [work], pairing: () => null, pair: async (a) => { calls.push(a); if (!a) throw new Error("not an address"); }, setMay: (...a) => calls.push(a), unpair: (id) => calls.push(id), search: async () => [{ id: "n" }] };
  assert.equal((await api("GET", "")).keplers[0].name, "Work laptop");
  assert.equal(open, 1, "the settings are open: a pairing may come in");
  assert.deepEqual((await api("POST", "/search")).found, [{ id: "n" }]);
  assert.equal((await api("POST", "/pair", { address: "10.0.0.2" })).status, 200);
  assert.deepEqual(await api("POST", "/pair", {}), { status: 400, error: "not an address" });
  assert.equal((await api("PATCH", "/w", { may: { act: true } })).status, 200);
  assert.equal((await api("PATCH", "/w", { may: { everything: true } })).status, 400);
  assert.equal((await api("PATCH", "/nobody", { may: { act: true } })).status, 404);
  assert.equal((await api("DELETE", "/w")).status, 200);
  assert.deepEqual(calls, ["10.0.0.2", undefined, ["w", { act: true }], "w"]);
});
