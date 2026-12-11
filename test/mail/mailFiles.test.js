// Mail handed over as a file (assistant/mailFiles.js): a .eml in the watched folder taken — kept with its attachments,
// into the inbox, gone from the folder; the .eml that were there before, or are still being written, left alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getConfig } from "../../core/config.js";
import { createMailFiles, keepMail, keepFiles, folderOf, openableFile, mailFilePath, safeName } from "../../assistant/mailFiles.js";

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-mailfiles-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const EML = (id, extra = "") => [
  `From: Jana <jana@example.test>`, `To: Alex <alex@example.test>`, `Subject: Report ${id}`, `Message-ID: <${id}@example.test>`,
  `Date: Wed, 9 Dec 2026 07:22:10 +0000`, `Content-Type: multipart/mixed; boundary=m`, ``, `--m`, `Content-Type: text/plain; charset=utf-8`, ``,
  `Please check the list.`, ``, `From: AD Team`, `Sent: Monday`, `The accounts below used cleartext LDAP.${extra}`, `--m`,
  `Content-Type: application/octet-stream; name="list.xlsx"`, `Content-Disposition: attachment; filename="list.xlsx"`, `Content-Transfer-Encoding: base64`, ``,
  Buffer.from("XLSX").toString("base64"), `--m--`, ``,
].join("\r\n");
const past = (file, ms) => { const t = new Date(Date.now() - ms); fs.utimesSync(file, t, t); };

test("a new .eml is taken: its files kept, its row with the whole text (the quoted mail too), gone from the folder", async (t) => {
  const root = tmp(t), drop = tmp(t), rows = [];
  const since = Date.now() - 60_000;
  const files = createMailFiles({ root, dirs: () => [drop], since: () => since, upsert: (r) => rows.push(r), log: { info() {}, warn() {} } });
  const old = path.join(drop, "old.eml"), fresh = path.join(drop, "fresh.eml"), writing = path.join(drop, "writing.eml"), other = path.join(drop, "notes.txt");
  fs.writeFileSync(old, EML("old")); past(old, 3_600_000); // there before: his
  fs.writeFileSync(fresh, EML("fresh")); past(fresh, 5_000);
  fs.writeFileSync(writing, EML("writing")); // just now: Outlook may still write it
  fs.writeFileSync(other, "not a mail");
  const taken = await files.scan();
  assert.deepEqual(taken.map((r) => r.subject), ["Report fresh"]);
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.match(r.id, /^eml:[0-9a-f]{16}$/);
  assert.equal(r.fromAddr, "Jana <jana@example.test>");
  assert.equal(r.account, "file", "no address of the owner's known here: no mailbox claimed (see the test below)");
  assert.match(r.bodyText, /Please check the list\.[\s\S]*cleartext LDAP/, "the quoted history stays");
  assert.deepEqual(r.files, [{ name: "list.xlsx", bytes: 4, type: "application/octet-stream" }]);
  assert.equal(fs.readFileSync(mailFilePath(root, r.id, "list.xlsx"), "utf8"), "XLSX");
  assert.ok(fs.existsSync(mailFilePath(root, r.id, "mail.eml")));
  assert.deepEqual(fs.readdirSync(drop).sort(), ["notes.txt", "old.eml", "writing.eml"]);
  past(writing, 5_000);
  assert.deepEqual((await files.scan()).map((r2) => r2.subject), ["Report writing"], "settled: taken at the next look");
});

test("a file that is no mail stays where it is and is said once; the same mail saved twice is one", async (t) => {
  const root = tmp(t), drop = tmp(t), warned = [], rows = [];
  const files = createMailFiles({ root, dirs: () => [drop], since: () => 0, upsert: (r) => rows.push(r), log: { info() {}, warn: (m) => warned.push(m) } });
  const bad = path.join(drop, "bad.eml");
  fs.writeFileSync(bad, "no header block at all"); past(bad, 5_000);
  await files.scan(); await files.scan();
  assert.equal(warned.length, 1);
  assert.ok(fs.existsSync(bad));
  for (const n of ["a.eml", "b.eml"]) { fs.writeFileSync(path.join(drop, n), EML("same", n === "b.eml" ? " Again." : "")); past(path.join(drop, n), 5_000); }
  await files.scan();
  assert.equal(new Set(rows.map((r) => r.id)).size, 1, "one Message-ID, one mail");
  assert.match(rows.at(-1).bodyText, /Again\./, "kept as it was dropped last");
});

test("a file of a mail is found by its name only — never a path out of its folder; prune keeps only the mails still kept", (t) => {
  const root = tmp(t);
  const r = keepMail(Buffer.from(EML("p")), { root });
  assert.throws(() => mailFilePath(root, r.id, "../../secret.env"), /no file/);
  assert.throws(() => mailFilePath(root, r.id, "missing.pdf"), /no file/);
  const files = createMailFiles({ root, dirs: () => [], since: () => 0, upsert() {} });
  const other = keepMail(Buffer.from(EML("q")), { root });
  assert.equal(files.prune(new Set([r.id])), 1);
  assert.ok(fs.existsSync(mailFilePath(root, r.id, "list.xlsx")));
  assert.throws(() => mailFilePath(root, other.id, "list.xlsx"), /no file/);
});

test("names a file may have on Windows, each once", () => {
  const taken = new Set();
  assert.equal(safeName('a:b/c?.xlsx', taken), "a_b_c_.xlsx");
  assert.equal(safeName("report.pdf", taken), "report.pdf");
  assert.equal(safeName("Report.pdf", taken), "Report (2).pdf");
  assert.equal(safeName("  ..  ", taken), "attachment");
});

test("a mail's files are marked as from the internet, as Outlook's are: Office opens them protected", { skip: process.platform !== "win32" }, (t) => {
  const root = tmp(t);
  const [f] = keepFiles(root, "eml:abc", [{ name: "plan.xlsm", type: "x", bytes: Buffer.from("PK") }], { eml: Buffer.from("From: a") });
  const dir = folderOf(root, "eml:abc");
  assert.match(fs.readFileSync(path.join(dir, `${f.name}:Zone.Identifier`), "utf8"), /ZoneId=3/);
  assert.match(fs.readFileSync(path.join(dir, "mail.eml:Zone.Identifier"), "utf8"), /ZoneId=3/);
});

test("a file opens only as one of its mail's, and never one Windows would run", (t) => {
  const root = tmp(t);
  keepFiles(root, "eml:abc", [{ name: "report.xlsx", type: "x", bytes: Buffer.from("PK") }, { name: "invoice.js", type: "x", bytes: Buffer.from("x") }]);
  const mail = { id: "eml:abc", files: [{ name: "report.xlsx" }, { name: "invoice.js" }] };
  assert.equal(openableFile(root, mail, "report.xlsx"), path.join(folderOf(root, "eml:abc"), "report.xlsx"));
  assert.throws(() => openableFile(root, mail, "invoice.js"), (e) => e.status === 403 && /\.js/.test(e.message));
  assert.throws(() => openableFile(root, mail, "other.pdf"), { status: 404 });
  assert.throws(() => openableFile(root, null, "report.xlsx"), { status: 404 }, "an id the page made up: no mail, nothing opened");
});

test("a dropped mail's mailbox is the owner's address among its recipients, never simply its first To", (t) => {
  const root = tmp(t), cfg = getConfig(), before = cfg.identity;
  cfg.identity = { ...(before ?? {}), name: "Alex Owner", aliases: ["alex@example.test"] };
  t.after(() => { cfg.identity = before; });
  const two = EML("r").replace("To: Alex <alex@example.test>", `To: "Doe, Alice" <alice@example.test>, Alex <alex@example.test>`);
  assert.equal(keepMail(Buffer.from(two), { root }).account, "alex@example.test");
  const none = EML("s").replace("To: Alex <alex@example.test>", "To: Team <team@example.test>");
  assert.equal(keepMail(Buffer.from(none), { root }).account, "file", "the owner not among them: no mailbox claimed");
});
