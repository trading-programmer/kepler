// A forwarded mail's history (assistant/mailText.js splitQuoted, the drop's fullText): the triage reads what is new, the
// Mail station and a session's brief the whole mail — the forwarded one below it too. Made-up mail.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getConfig } from "../../core/config.js";
import { readMailById } from "../../core/db.js";
import { ingestMailDrop } from "../../assistant/mailDrop.js";
import { splitQuoted } from "../../assistant/mailText.js";
import { mailBrief } from "../../assistant/mailSession.js";

const cfg = getConfig();
const saved = structuredClone({ mailCalendar: cfg.mailCalendar, mail: cfg.mail });
after(() => Object.assign(cfg, saved));

const BODY = "<p>Hi Alex,</p><p>can you please check the mail below?</p><p>Thanks, Jana</p>"
  + "<p>Von: Directory Team<br>Gesendet: Montag, 7. Dezember 2026<br>Betreff: Cleartext LDAP</p><p>Your accounts bound in cleartext on port 389.</p>";

test("the drop keeps both: what is new for the triage, the whole with the forwarded mail for the station", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-hist-"));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  cfg.mail = { dropDirs: [dir] };
  fs.writeFileSync(path.join(dir, "m.json"), JSON.stringify({ id: "fwd-1", account: "Acme", from: "jana@example.test", subject: "WG: Cleartext LDAP", receivedAt: new Date().toISOString(), body: BODY }));
  ingestMailDrop();
  const m = readMailById("fwd-1");
  assert.doesNotMatch(m.bodyText, /port 389/, "the triage reads what is new");
  assert.match(m.fullText, /can you please check the mail below\?[\s\S]*Von: Directory Team[\s\S]*port 389/);
  const { text, history } = splitQuoted(m.fullText);
  assert.match(text, /Thanks, Jana$/);
  assert.match(history, /^Von: Directory Team\nGesendet:[\s\S]*port 389\.$/);
  assert.match(mailBrief({ mail: m, task: "Check it", owner: "Alex", when: String }).prompt, /port 389/, "the brief carries the forwarded mail");
});

test("splitQuoted: a mail without history is all text; nothing is nothing", () => {
  assert.deepEqual(splitQuoted("Just this."), { text: "Just this.", history: null });
  assert.deepEqual(splitQuoted(null), { text: null, history: null });
});
