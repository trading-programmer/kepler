// Settings › Mail & Calendar: the provider switch and each provider's settings, checked before they are saved; the ICS
// feed URL goes in but never comes back out. A stand-in save merges into the live config — data/config.json stays untouched.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { getConfig, deepMerge } from "../../core/config.js";
import createMailCalendarRouter, { mailCalendarPatch } from "../../api/mailCalendar.js";

const cfg = getConfig();
const saved = structuredClone({ mailCalendar: cfg.mailCalendar, mail: cfg.mail, calendar: cfg.calendar });
const app = express();
app.use(express.json());
app.use("/api", createMailCalendarRouter({ save: (patch) => deepMerge(cfg, patch) }));
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
after(() => { server.close(); Object.assign(cfg, saved); });
const base = `http://127.0.0.1:${server.address().port}/api/mail-calendar`;
const post = (body) => fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("the status names the provider and whether a feed is set — never the feed itself", async () => {
  cfg.mailCalendar = { provider: "microsoft" };
  process.env.OUTLOOK_ICS_URL = "https://outlook.example.test/owa/calendar/secret-token/calendar.ics";
  const res = await fetch(base);
  delete process.env.OUTLOOK_ICS_URL;
  const text = await res.text();
  assert.equal(res.status, 200);
  assert.doesNotMatch(text, /secret-token/);
  const s = JSON.parse(text);
  assert.equal(s.provider, "microsoft");
  assert.deepEqual(s.providers, ["off", "microsoft", "google"]);
  assert.equal(s.microsoft.icsUrlSet, true);
  assert.deepEqual(s.google.calendars, ["primary"]);
});

test("switching to Google and choosing calendars saves; the answer is the new status", async () => {
  const res = await post({ provider: "google", googleCalendars: ["primary", "family@group.calendar.google.com"], gmailQuery: "  in:inbox  " });
  assert.equal(res.status, 200);
  const s = await res.json();
  assert.equal(s.provider, "google");
  assert.deepEqual(s.google.calendars, ["primary", "family@group.calendar.google.com"]);
  assert.equal(cfg.mail.gmailQuery, "in:inbox");
});

test("anything off is refused with what is wrong", async () => {
  for (const [body, why] of [
    [{ provider: "outlook" }, /provider must be one of off, microsoft, google/],
    [{ icsUrl: "http://plain.example/cal.ics" }, /https:\/\/ URL/],
    [{ dropDirs: ["Kepler/mail"] }, /absolute paths/],
    [{ googleCalendars: [] }, /at least one calendar/],
    [{ password: "x" }, /unknown field\(s\): password/],
  ]) {
    const res = await post(body);
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, why);
  }
});

test("a cleared value deletes its key — only when there is one; the ICS link is a secret, never in the config", () => {
  cfg.mail = { gmailQuery: "in:inbox" };
  assert.deepEqual(mailCalendarPatch({ gmailQuery: "", dropDirs: [] }), { mail: { gmailQuery: null } });
  process.env.OUTLOOK_ICS_URL = "https://example.test/a.ics";
  assert.deepEqual(mailCalendarPatch({ icsUrl: "" }), {});
  assert.equal(process.env.OUTLOOK_ICS_URL, undefined, "cleared");
  assert.deepEqual(mailCalendarPatch({ icsUrl: "https://example.test/b.ics" }), {});
  assert.equal(process.env.OUTLOOK_ICS_URL, "https://example.test/b.ics");
  delete process.env.OUTLOOK_ICS_URL;
});
