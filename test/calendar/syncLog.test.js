// The calendar sync speaks only when the calendar changed, not every five minutes. In-memory database, Google stubbed.
import { test, after, mock } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import { upsertGoogleTokens, readEntities } from "../../core/db.js";
import { SCOPE } from "../../integrations/google/oauth.js";
import { syncCalendar } from "../../assistant/calendarSync.js";

const cfg = getConfig();
const saved = structuredClone({ mailCalendar: cfg.mailCalendar, calendar: cfg.calendar });
const realFetch = globalThis.fetch;
after(() => { Object.assign(cfg, saved); globalThis.fetch = realFetch; });

const inHours = (h) => new Date(Date.now() + h * 3600_000).toISOString();
let items = [{ id: "e1", summary: "Werft", start: { dateTime: inHours(2) }, end: { dateTime: inHours(3) } }];
globalThis.fetch = async () => new Response(JSON.stringify({ items }), { status: 200 });

test("a sync logs when the events changed, not when they stayed the same", async () => {
  cfg.mailCalendar = { provider: "google" };
  cfg.calendar = { googleCalendars: ["primary"] };
  upsertGoogleTokens({ accessToken: "a", refreshToken: "r", expiresAt: inHours(1), scope: `${SCOPE.gmail} ${SCOPE.calendarEvents}` });
  const log = mock.method(console, "log", () => {});
  const synced = () => log.mock.calls.filter((c) => String(c.arguments[0]).startsWith("[calendar] synced")).length;

  await syncCalendar();
  assert.equal(synced(), 1);
  await syncCalendar();
  assert.equal(synced(), 1);
  items = [...items, { id: "e2", summary: "Kran", start: { dateTime: inHours(5) }, end: { dateTime: inHours(6) } }];
  assert.deepEqual(await syncCalendar(), { events: 2, tickets: 0 });
  assert.equal(synced(), 2);
  log.mock.restore();
});

test("a meeting's ticket counts once, not again with every sync of the same calendar", async () => {
  const memory = cfg.memory;
  cfg.memory = { ...(memory ?? {}), ticketProjects: ["BOAT"] };
  try {
    items = [{ id: "e3", summary: "BOAT-7 Werft", start: { dateTime: inHours(2) }, end: { dateTime: inHours(3) } }];
    const count = () => readEntities({ kind: "ticket" }).find((e) => e.key === "ticket:BOAT-7")?.factCount;
    await syncCalendar();
    assert.equal(count(), 1);
    await syncCalendar();
    assert.equal(count(), 1);
  } finally {
    cfg.memory = memory;
  }
});
