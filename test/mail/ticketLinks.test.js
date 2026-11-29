// A mail's or a meeting's subject links the tickets it names into the knowledge net — only keys of a ticket project
// (memory.ticketProjects, assistant/memoryStore.js ticketKeysIn), like every fact's: not every KEY-123 shape is a ticket
// (UTF-8, SHA-256, CN-260824). In-memory database, the drop folder a temp dir, Google stubbed.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getConfig } from "../../core/config.js";
import { readEntities, upsertGoogleTokens } from "../../core/db.js";
import { SCOPE } from "../../integrations/google/oauth.js";
import { syncMail } from "../../assistant/mail.js";
import { syncCalendar } from "../../assistant/calendarSync.js";

const cfg = getConfig();
const saved = structuredClone({ mailCalendar: cfg.mailCalendar, mail: cfg.mail, calendar: cfg.calendar, memory: cfg.memory });
const realFetch = globalThis.fetch;
after(() => { Object.assign(cfg, saved); globalThis.fetch = realFetch; });
cfg.memory = { ...cfg.memory, ticketProjects: ["PROJ"] };

const HOUR = 3600_000;
const tickets = () => readEntities({ kind: "ticket", limit: 100 }).map((e) => e.key).sort();
globalThis.fetch = async (url) => {
  const u = new URL(String(url));
  const body = u.pathname.startsWith("/calendar/")
    ? { items: [{ id: "ev1", summary: "PROJ-3 review, CN-260824", start: { dateTime: new Date(Date.now() + HOUR).toISOString() }, end: { dateTime: new Date(Date.now() + 2 * HOUR).toISOString() } }] }
    : /\/messages\/[^/]+$/.test(u.pathname)
      ? { id: "g2", threadId: "t2", internalDate: String(Date.now()), snippet: "", payload: { mimeType: "text/plain", headers: [{ name: "Subject", value: "PROJ-2 checksum is SHA-256" }], body: { data: "" } } }
      : { messages: [{ id: "g2" }] };
  return new Response(JSON.stringify(body), { status: 200 });
};

test("a dropped mail, a Gmail message and a meeting link only a ticket project's keys", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-drop-"));
  cfg.mailCalendar = { provider: "microsoft" };
  cfg.mail = { dropDirs: [dir] };
  fs.writeFileSync(path.join(dir, "m1.json"), JSON.stringify({
    id: "drop-1", account: "work", from: "lead@example.com", subject: "PROJ-1 after the UTF-8 fix on NET-HUB-EU-1441", receivedAt: new Date().toISOString(),
  }));
  await syncMail();
  assert.deepEqual(tickets(), ["ticket:PROJ-1"]);

  cfg.mailCalendar = { provider: "google" };
  cfg.mail = {};
  cfg.calendar = { googleCalendars: ["primary"] };
  upsertGoogleTokens({ accessToken: "a", refreshToken: "r", expiresAt: new Date(Date.now() + HOUR).toISOString(), scope: `${SCOPE.gmail} ${SCOPE.calendarEvents}`, email: "a@example.com" });
  await syncMail();
  assert.deepEqual(tickets(), ["ticket:PROJ-1", "ticket:PROJ-2"]);

  assert.deepEqual(await syncCalendar(), { events: 1, tickets: 1 });
  assert.deepEqual(tickets(), ["ticket:PROJ-1", "ticket:PROJ-2", "ticket:PROJ-3"]);
});
