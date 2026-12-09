// A mail saved as a file (assistant/eml.js): Outlook's shape — mixed > related > alternative, a signature's inline logo,
// an attachment with a long non-ASCII name, encoded header words. Made-up mails.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseEml, parameters, words } from "../../assistant/eml.js";

const b64 = (s) => Buffer.from(s).toString("base64").replace(/.{76}/g, "$&\r\n");
const XLSX = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0xff, 0x80, 0x00, 0x01]);

const MAIL = [
  "Received: from mail.example.test (10.0.0.1) by mx.example.test",
  "From: =?utf-8?Q?M=C3=BCller_Jana?= <jana.mueller@example.test>",
  "To: Alex Owner <alex@example.test>, \"Sam, Ops\" <sam@example.test>",
  "CC: lead@example.test",
  "Subject: =?utf-8?B?UmVtZWRpYXRpb24gb2YgTERBUCBDbGllbnRz?= =?utf-8?Q?_=E2=80=93_bitte_pr=C3=BCfen?=",
  "Date: Wed, 9 Dec 2026 07:22:10 +0000",
  "Message-ID: <AB12CD@mail.example.test>",
  "Importance: high",
  "Content-Type: multipart/mixed;",
  "\tboundary=\"_mixed_\"",
  "MIME-Version: 1.0",
  "",
  "--_mixed_",
  "Content-Type: multipart/related; boundary=\"_related_\"; type=\"multipart/alternative\"",
  "",
  "--_related_",
  "Content-Type: multipart/alternative; boundary=\"_alt_\"",
  "",
  "--_alt_",
  "Content-Type: text/plain; charset=\"utf-8\"",
  "Content-Transfer-Encoding: quoted-printable",
  "",
  "Hi Alex,",
  "",
  "bitte pr=C3=BCfe die Liste im Anhang; das ist eine sehr lange Zeile, die umbro=",
  "chen wurde.",
  "",
  "--_alt_",
  "Content-Type: text/html; charset=\"utf-8\"",
  "Content-Transfer-Encoding: base64",
  "",
  b64("<p>Hi Alex,</p><p>bitte prüfe die Liste</p><img src=\"cid:logo1\">"),
  "",
  "--_alt_--",
  "",
  "--_related_",
  "Content-Type: image/png; name=\"logo.png\"",
  "Content-ID: <logo1>",
  "Content-Transfer-Encoding: base64",
  "",
  b64("PNGDATA"),
  "--_related_--",
  "",
  "--_mixed_",
  "Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;",
  " name*0*=utf-8''ClearText%C3%9Cbersicht;",
  " name*1*=%20Port389.xlsx",
  "Content-Disposition: attachment;",
  " filename*0*=utf-8''ClearText%C3%9Cbersicht;",
  " filename*1*=%20Port389.xlsx",
  "Content-Transfer-Encoding: base64",
  "",
  XLSX.toString("base64"),
  "",
  "--_mixed_--",
  "",
].join("\r\n");

test("Outlook's mail: headers decoded, the plain and the HTML text, the attachment's bytes, no inline logo", () => {
  const m = parseEml(Buffer.from(MAIL, "latin1"));
  assert.equal(m.messageId, "AB12CD@mail.example.test");
  assert.equal(m.from, "Müller Jana <jana.mueller@example.test>");
  assert.equal(m.to, "Alex Owner <alex@example.test>, \"Sam, Ops\" <sam@example.test>");
  assert.equal(m.cc, "lead@example.test");
  assert.equal(m.subject, "Remediation of LDAP Clients – bitte prüfen", "two encoded words, the space between them dropped");
  assert.equal(m.date, "2026-12-09T07:22:10.000Z");
  assert.equal(m.importance, "high");
  assert.match(m.text, /^Hi Alex,\r?\n\r?\nbitte prüfe die Liste im Anhang; das ist eine sehr lange Zeile, die umbrochen wurde\./);
  assert.match(m.html, /<p>bitte prüfe die Liste<\/p>/);
  assert.equal(m.attachments.length, 1, "the logo the HTML shows by its Content-ID is no attachment");
  assert.equal(m.attachments[0].name, "ClearTextÜbersicht Port389.xlsx", "RFC 2231 pieces joined and decoded");
  assert.deepEqual(m.attachments[0].bytes, XLSX);
});

test("a plain mail in Latin-1, 8-bit, no MIME at all; a forwarded mail attached as .eml", () => {
  const plain = Buffer.concat([Buffer.from("From: a@example.test\r\nSubject: Gr\xfc\xdfe\r\nContent-Type: text/plain; charset=iso-8859-1\r\n\r\n", "latin1"), Buffer.from("Sch\xf6ne Gr\xfc\xdfe\r\n", "latin1")]);
  const p = parseEml(plain);
  assert.equal(p.text.trim(), "Schöne Grüße");
  assert.equal(p.subject, "Grüße", "a raw 8-bit header is read as UTF-8 only when it is UTF-8; Latin-1 bytes stay readable");
  const fwd = parseEml(Buffer.from([
    "From: b@example.test", "Subject: Fw: incident", "Content-Type: multipart/mixed; boundary=b1", "", "--b1",
    "Content-Type: text/plain", "", "see below", "--b1", "Content-Type: message/rfc822", "", "From: c@example.test",
    "Subject: Incident 42", "", "it broke", "--b1--", "",
  ].join("\r\n"), "latin1"));
  assert.equal(fwd.text.trim(), "see below");
  assert.equal(fwd.attachments[0].name, "Incident 42.eml");
  assert.match(fwd.attachments[0].bytes.toString(), /it broke/);
});

test("parameters: quoted values with a semicolon, encoded words, RFC 2231 with a charset; words() joins encoded neighbours", () => {
  assert.deepEqual(parameters('attachment; filename="a; b.txt"'), { value: "attachment", params: { filename: "a; b.txt" } });
  assert.equal(parameters("attachment; filename*=iso-8859-1''Gr%FC%DFe.txt").params.filename, "Grüße.txt");
  assert.equal(parameters('attachment; filename="=?utf-8?Q?=C3=84nderung.pdf?="').params.filename, "Änderung.pdf");
  assert.equal(words("=?utf-8?Q?a?= =?utf-8?Q?b?= c"), "ab c");
});

test("what is no mail is refused with its reason", () => {
  assert.throws(() => parseEml(Buffer.from("just some text without a header block")), /no header block/);
  assert.throws(() => parseEml(Buffer.from("Foo: bar\r\n\r\nbody")), /not a mail file/);
  assert.throws(() => parseEml(Buffer.from("From: a@b\r\nContent-Type: multipart/mixed\r\n\r\nx")), /without its boundary/);
});
