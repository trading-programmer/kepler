// A link onto the owner's phone (the sendLinkToPhone tool, assistant/proactiveDispatcher.js sendLink) and the request the
// app holds open for its messages (GET /api/chat/proactive-wait).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import createChatRouter from "../../api/chat.js";
import { sendLink, pushToPhone } from "../../assistant/proactiveDispatcher.js";
import { proactiveBus } from "../../assistant/proactiveBus.js";
import { channelTools, frontDeskTools } from "../../assistant/tools/index.js";

const app = express();
app.use("/api", createChatRouter({ cfg: {}, phoneWaitMs: 150 }));
const server = app.listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
after(() => server.close());
const get = async (path) => {
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api/chat/${path}`);
  return { status: r.status, body: await r.json() };
};
const now = () => encodeURIComponent(new Date().toISOString());
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

test("a link is a phone message that is nothing but the link, whatever silent mode says", async () => {
  const since = now();
  await tick();
  sendLink({ url: "https://shop.example/a_(b)?q=1", title: " The [good]\nscrewdriver " });
  const { body } = await get(`proactive-since?since=${since}`);
  assert.equal(body.length, 1);
  assert.equal(body[0].message, "[The good screwdriver](https://shop.example/a_%28b%29?q=1)");
  assert.equal(body[0].route, "phone");
});

test("refused with a reason: no full address, another scheme, no title", () => {
  assert.throws(() => sendLink({ url: "shop.example", title: "x" }), /not a full address/);
  assert.throws(() => sendLink({ url: "javascript:alert(1)", title: "x" }), /must start with https/);
  assert.throws(() => sendLink({ url: "https://shop.example", title: " [] " }), /'title'/);
});

test("the waiting request answers when a message comes, at once when it is already there", async () => {
  const since = now();
  await tick();
  const waiting = get(`proactive-wait?since=${since}`);
  await tick(40);
  sendLink({ url: "https://maps.example/", title: "The way" });
  assert.deepEqual((await waiting).body, { fresh: true });
  assert.deepEqual((await get(`proactive-wait?since=${since}`)).body, { fresh: true });
});

test("nothing for the phone: the wait ends, and nothing listens on", async () => {
  await tick();
  const waiting = get(`proactive-wait?since=${now()}`);
  await tick(40);
  await pushToPhone({ message: "quiet", triggerSource: "test", cfg: { silentMode: true } });
  assert.deepEqual((await waiting).body, { fresh: false });
  assert.equal(proactiveBus.listenerCount("phone-ready"), 0);
  assert.equal((await get("proactive-wait")).status, 400);
});

test("sendLinkToPhone is the owner session's only", () => {
  const has = (tools) => tools.some((t) => t.name === "sendLinkToPhone");
  assert.ok(has(channelTools({ isDashboard: true, ownerSession: true })));
  assert.ok(!has(channelTools({ isDashboard: true })));
  assert.ok(!has(channelTools({ isDashboard: false })));
  assert.ok(!has(frontDeskTools()));
});
