// Mail and calendar behind one switch (Settings › Mail & Calendar): the switch decides what syncs, the drop folder
// still lands in the inbox. In-memory database.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getConfig } from "../../core/config.js";
import { readMailSince } from "../../core/db.js";
import { mailCalendarProvider } from "../../assistant/mailCalendar.js";
import { syncMail, mailConnected, mailUnavailableReason, formatMail } from "../../assistant/mail.js";
import { syncCalendar, syncCalendarIfDue } from "../../assistant/calendarSync.js";

const cfg = getConfig();
const saved = structuredClone({ mailCalendar: cfg.mailCalendar, mail: cfg.mail, calendar: cfg.calendar });
after(() => Object.assign(cfg, saved));

test("off syncs nothing and says where to switch it on; an unknown provider is refused", async () => {
  cfg.mailCalendar = { provider: "off" };
  assert.equal(await syncCalendarIfDue(), null);
  assert.equal(mailConnected(), false);
  assert.match(mailUnavailableReason(), /Settings › Mail & Calendar/);
  cfg.mailCalendar = { provider: "outlook" };
  assert.throws(() => mailCalendarProvider(), /none of off, microsoft/);
});

test("microsoft without an ICS feed yet: the calendar waits instead of failing every tick", async () => {
  cfg.mailCalendar = { provider: "microsoft" };
  cfg.calendar = {};
  assert.equal(await syncCalendar(), null);
});

test("microsoft: a mail dropped by the flow lands in the inbox and its file is gone", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-drop-"));
  cfg.mailCalendar = { provider: "microsoft" };
  cfg.mail = { dropDirs: [dir] };
  fs.writeFileSync(path.join(dir, "m1.json"), "﻿" + JSON.stringify({
    id: "drop-1", account: "Acme", from: "lead@example.com", to: "owner@example.com", subject: "Review PROJ-42",
    receivedAt: new Date().toISOString(), importance: "High", hasAttachments: "false", body: "<p>Please review&nbsp;today.</p><p>From: x<br>Sent: y</p>",
  }));
  await syncMail();
  assert.deepEqual(fs.readdirSync(dir), []);
  const [m] = readMailSince(new Date(Date.now() - 60_000).toISOString(), 5).filter((r) => r.id === "drop-1");
  assert.equal(m.account, "acme");
  assert.equal(m.importance, "high");
  assert.equal(m.bodyText, "Please review today."); // quoted history cut
  assert.equal(mailConnected(), true);
  fs.rmSync(dir, { recursive: true });
});

test("the account is named only when the mail comes from more than one", () => {
  const row = (id, account) => ({ id, account, receivedAt: new Date().toISOString(), fromAddr: "a@b", subject: "s", importance: "normal" });
  assert.doesNotMatch(formatMail([row("1", "owner@gmail.com"), row("2", "owner@gmail.com")]), /\(owner@gmail\.com\)/);
  assert.match(formatMail([row("1", "owner@gmail.com"), row("2", "acme")]), /\(acme\)/);
});
