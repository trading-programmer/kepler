// Writing with the Google account, on the owner's explicit word only: a mail or reply, a new event, an answer to an
// invitation — each first described, done only with confirmed=true; the tools exist only with the Google provider.
// In-memory database, Google stubbed.
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import { upsertGoogleTokens } from "../../core/db.js";
import { buildRawMessage, prepareMail } from "../../integrations/google/gmail.js";
import { eventBody, respondToEvent } from "../../integrations/google/calendar.js";
import { SCOPE } from "../../integrations/google/oauth.js";
import { mailCalendarTools } from "../../plugins/mail-calendar/tools.js";

const cfg = getConfig();
const saved = structuredClone({ mailCalendar: cfg.mailCalendar, calendar: cfg.calendar, identity: cfg.identity });
cfg.identity = { ...cfg.identity, ownerName: "Alex Morgan", timezone: "America/New_York" };
const realFetch = globalThis.fetch;
after(() => { Object.assign(cfg, saved); globalThis.fetch = realFetch; });

let calls = [];
let reply = () => ({});
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url));
  const call = { url: u, method: opts.method ?? "GET", body: opts.body ? JSON.parse(opts.body) : null };
  calls.push(call);
  return new Response(JSON.stringify(reply(call)), { status: 200 });
};
beforeEach(() => {
  calls = [];
  cfg.mailCalendar = { provider: "google" };
  cfg.calendar = {};
  upsertGoogleTokens({ accessToken: "a", refreshToken: "r", expiresAt: new Date(Date.now() + 3600_000).toISOString(), scope: `${SCOPE.gmail} ${SCOPE.calendarEvents}`, email: "owner@example.com" });
});
cfg.mailCalendar = { provider: "google" };
const tools = mailCalendarTools();
const tool = (name) => tools.find((t) => t.name === name);
const decode = (raw) => Buffer.from(raw, "base64url").toString("utf8");

test("the raw mail: UTF-8 subject encoded, text in base64, a reply's threading headers", () => {
  const raw = decode(buildRawMessage({ to: ["Sam Rivera <sam@example.com>"], subject: "Grüße from Acme", body: "Hi Sam, see you Friday.", inReplyTo: "<m1@x>", references: "<m0@x>" }));
  assert.match(raw, /^To: Sam Rivera <sam@example\.com>\r\n/);
  assert.match(raw, new RegExp(`Subject: =\\?UTF-8\\?B\\?${Buffer.from("Grüße from Acme").toString("base64").replace(/[+=]/g, "\\$&")}\\?=`));
  assert.match(raw, /In-Reply-To: <m1@x>\r\nReferences: <m0@x> <m1@x>/);
  assert.equal(Buffer.from(raw.split("\r\n\r\n")[1], "base64").toString("utf8"), "Hi Sam, see you Friday.");
});

test("a reply goes to Reply-To in the same thread under Re:; a wrong address or no text is refused", async () => {
  reply = () => ({ threadId: "t9", payload: { headers: [
    { name: "Message-ID", value: "<orig@x>" }, { name: "Subject", value: "Meeting" },
    { name: "From", value: "Sam Rivera <sam@example.com>" }, { name: "Reply-To", value: "office@example.com" },
  ] } });
  const mail = await prepareMail({ body: "Works for me.", replyToId: "g1" });
  assert.deepEqual([mail.to, mail.subject, mail.threadId, mail.inReplyTo], [["office@example.com"], "Re: Meeting", "t9", "<orig@x>"]);
  assert.equal(calls[0].url.searchParams.get("format"), "metadata");
  await assert.rejects(prepareMail({ to: ["sam at example"], subject: "x", body: "y" }), /not an e-mail address in to: sam at example/);
  await assert.rejects(prepareMail({ to: ["sam@example.com"], subject: "x", body: "  " }), /no text/);
});

test("sendMail: the first call only describes the mail, the confirmed one sends it", async () => {
  const args = { to: ["sam@example.com"], subject: "Quote", body: "Hi Sam" };
  const first = await tool("sendMail").handler(args);
  assert.match(first, /^CONFIRMATION REQUIRED — this would send from owner@example\.com to sam@example\.com — subject "Quote":\n---\nHi Sam\n---/);
  assert.equal(calls.length, 0);
  reply = () => ({ id: "sent-1" });
  assert.equal(await tool("sendMail").handler({ ...args, confirmed: true }), "Sent (Gmail id sent-1).");
  assert.equal(calls[0].url.pathname, "/gmail/v1/users/me/messages/send");
  assert.match(decode(calls[0].body.raw), /Subject: Quote/);
});

test("an event: wall-clock in the owner's timezone, an hour by default; all-day ends the next day; nonsense refused", () => {
  assert.deepEqual(eventBody({ title: "Design review", start: "2026-10-01T14:00" }), {
    summary: "Design review",
    start: { dateTime: "2026-10-01T14:00:00", timeZone: "America/New_York" },
    end: { dateTime: "2026-10-01T15:00:00", timeZone: "America/New_York" },
  });
  assert.deepEqual(eventBody({ title: "Vacation", start: "2026-12-31", allDay: true }).end, { date: "2027-01-01" });
  assert.throws(() => eventBody({ title: "x", start: "2026-10-01T14:00+02:00" }), /without an offset/);
  assert.throws(() => eventBody({ title: "x", start: "2026-10-01T14:00", end: "2026-10-01T13:00" }), /ends before it starts/);
});

test("createCalendarEvent: described first, invitations named; confirmed it is created with Google's mails", async () => {
  const args = { title: "Design review", start: "2026-10-01T14:00", attendees: ["sam@example.com"] };
  assert.match(await tool("createCalendarEvent").handler(args), /^CONFIRMATION REQUIRED — this would create "Design review" 2026-10-01 14:00–15:00 America\/New_York in the primary calendar and invite sam@example\.com/);
  assert.equal(calls.length, 0);
  reply = (c) => (c.method === "POST" ? { id: "e1", htmlLink: "https://calendar.google.com/e1" } : { items: [] });
  assert.equal(await tool("createCalendarEvent").handler({ ...args, confirmed: true }), "Created: https://calendar.google.com/e1");
  assert.equal(calls[0].url.searchParams.get("sendUpdates"), "all");
  assert.deepEqual(calls[0].body.attendees, [{ email: "sam@example.com" }]);
  assert.ok(calls.slice(1).every((c) => c.method === "GET")); // the calendar refreshed at once
});

test("an answer changes only the owner's entry; an event they are not invited to has nothing to answer", async () => {
  const event = { id: "e7", attendees: [{ email: "sam@example.com", responseStatus: "accepted" }, { email: "owner@example.com", self: true, responseStatus: "needsAction" }] };
  await respondToEvent(event, "declined", "On vacation");
  assert.equal(calls[0].method, "PATCH");
  assert.equal(calls[0].url.searchParams.get("sendUpdates"), "all");
  assert.deepEqual(calls[0].body.attendees, [event.attendees[0], { email: "owner@example.com", self: true, responseStatus: "declined", comment: "On vacation" }]);
  await assert.rejects(respondToEvent({ id: "e8", attendees: [{ email: "sam@example.com" }] }, "accepted"), /not invited/);
});

test("the writing tools exist only with the Google provider", () => {
  for (const name of ["sendMail", "createCalendarEvent", "respondToCalendarEvent"]) {
    assert.equal(tool(name).condition(), true);
    cfg.mailCalendar = { provider: "microsoft" };
    assert.equal(tool(name).condition(), false);
    cfg.mailCalendar = { provider: "google" };
  }
});
