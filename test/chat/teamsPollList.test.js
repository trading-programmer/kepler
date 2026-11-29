// The Teams poll's chat list (teams/teams.js listChatsSince): newest first, read only down to the oldest watermark.
// Filtered by type, Graph pages through every chat before it filters: 15 pages of 50 for 84 1:1 and 195 group chats,
// 9 s of every 30 s round (2026-11-13).
import { test } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import { listChatsSince } from "../../teams/teams.js";

const chat = (id, at) => ({ id, chatType: "oneOnOne", lastMessagePreview: at ? { createdDateTime: at } : null });
// A Graph over these pages, newest first: what was asked, and how.
function graph(...lists) {
  const asked = [];
  const get = async (url, headers, opts) => {
    asked.push({ url, opts });
    const i = asked.length - 1;
    return { data: { value: lists[i], "@odata.nextLink": i + 1 < lists.length ? `next-${i + 1}` : undefined } };
  };
  return { get, asked };
}

test("the chats are read newest first, and only down to the oldest watermark", async () => {
  const quiet = graph([chat("a", "2026-11-13T08:00:05Z"), chat("b", "2026-11-13T07:59:00Z")], [chat("c", "2026-11-12T10:00:00Z")]);
  const few = await listChatsSince("2026-11-13T08:00:00Z", {}, { get: quiet.get });
  assert.equal(quiet.asked.length, 1, "one request in a quiet round");
  assert.match(quiet.asked[0].url, /\$orderby=lastMessagePreview\/createdDateTime%20desc/);
  assert.doesNotMatch(quiet.asked[0].url, /\$filter/);
  assert.deepEqual(few.map((c) => c.id), ["a", "b"]);

  const busy = graph(
    [chat("a", "2026-11-13T08:00:09Z"), chat("x", null), chat("b", "2026-11-13T08:00:05Z")],
    [chat("c", "2026-11-13T08:00:01Z"), chat("d", "2026-11-13T07:00:00Z")],
    [chat("e", "2026-11-01T00:00:00Z")],
  );
  const many = await listChatsSince("2026-11-13T08:00:00Z", {}, { get: busy.get });
  assert.equal(busy.asked.length, 2, "on to the page that reaches back past the watermark, no further");
  assert.equal(busy.asked[1].url, "next-1");
  assert.deepEqual(many.map((c) => c.id), ["a", "x", "b", "c", "d"]);
});

test("the poll does not wait out a Graph 502 inside its round: the next round comes 30 s on", async () => {
  const get = axios.get;
  axios.get = async () => { const e = new Error("Request failed with status code 502"); e.response = { status: 502, headers: {} }; throw e; };
  try {
    const t0 = Date.now();
    await assert.rejects(listChatsSince("2026-11-13T08:00:00Z", {}), /502/);
    assert.ok(Date.now() - t0 < 1000, `failed after ${Date.now() - t0} ms, not after a 30 s sleep`);
  } finally { axios.get = get; }
});
