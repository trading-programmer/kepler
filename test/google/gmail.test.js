// Gmail as the mail provider: a message becomes the same inbox row the Power Automate drop delivers — plain text
// first, quoted history cut (German mail clients' reply headers too), attachments and importance noticed — and the
// sync fetches each mail once.
// In-memory database, Gmail stubbed.
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import { upsertMail, readMailSince, upsertGoogleTokens, deleteGoogleTokens } from "../../core/db.js";
import { normalizeGmail } from "../../integrations/google/gmail.js";
import { SCOPE } from "../../integrations/google/oauth.js";
import { syncMail, mailConnected, mailUnavailableReason } from "../../assistant/mail.js";

const b64 = (s, enc = "utf8") => Buffer.from(s, enc).toString("base64url");
const h = (name, value) => ({ name, value });
const HOUR = 3600_000;

const invoice = (id, receivedMs) => ({
  id, threadId: `t-${id}`, internalDate: String(receivedMs),
  snippet: "Bitte bis Freitag &#39;zahlen&#39; &amp; bestätigen",
  payload: {
    mimeType: "multipart/mixed",
    headers: [h("From", "Bank <bank@example.com>"), h("To", "owner@example.com"), h("Subject", "Rechnung KONTO-12"), h("Importance", "High")],
    parts: [
      { mimeType: "multipart/alternative", parts: [
        { mimeType: "text/plain", headers: [h("Content-Type", 'text/plain; charset="UTF-8"')],
          body: { data: b64("Hallo Alex,\r\nbitte bis Freitag zahlen.\r\n\r\nAm Mo., 28. Sept. 2026 um 09:00 schrieb Bank <bank@example.com>:\r\n> alt") } },
        { mimeType: "text/html", body: { data: b64("<p>the html alternative</p>") } },
      ] },
      { mimeType: "application/pdf", filename: "rechnung.pdf", body: { attachmentId: "a1" } },
    ],
  },
});

test("a Gmail message: plain text first with the quoted history cut, attachment and importance noticed", () => {
  const at = Date.parse("2026-09-28T08:00:00Z");
  const m = normalizeGmail(invoice("g1", at), "Owner@Example.com");
  assert.equal(m.account, "owner@example.com");
  assert.equal(m.fromAddr, "Bank <bank@example.com>");
  assert.equal(m.subject, "Rechnung KONTO-12");
  assert.equal(m.receivedAt, "2026-09-28T08:00:00.000Z");
  assert.equal(m.importance, "high");
  assert.equal(m.hasAttachments, true);
  assert.equal(m.conversationId, "t-g1");
  assert.equal(m.preview, "Bitte bis Freitag 'zahlen' & bestätigen");
  assert.equal(m.bodyText, "Hallo Alex,\nbitte bis Freitag zahlen.");
});

test("an HTML-only reply loses Gmail's quote block; a Latin-1 body keeps its umlauts", () => {
  const html = {
    id: "g2", threadId: "t2", internalDate: String(Date.now()), snippet: "",
    payload: { mimeType: "text/html", headers: [h("From", "Tom <tom@example.com>"), h("X-Priority", "5 (Lowest)")],
      body: { data: b64('<div dir="ltr">Kurz: passt.</div><br><div class="gmail_quote"><div class="gmail_attr">On Mon, Sep 28, 2026 at 9:00 AM Tom &lt;tom@example.com&gt; wrote:<br></div><blockquote>old</blockquote></div>') } },
  };
  const m = normalizeGmail(html, "a@b");
  assert.equal(m.bodyText, "Kurz: passt.");
  assert.equal(m.importance, "low");
  assert.equal(m.hasAttachments, false);
  assert.equal(m.preview, null);

  const latin1 = { ...html, payload: { mimeType: "text/plain", headers: [h("Content-Type", "text/plain; charset=ISO-8859-1")], body: { data: b64("Viele Grüße", "latin1") } } };
  assert.equal(normalizeGmail(latin1, "a@b").bodyText, "Viele Grüße");
});

const cfg = getConfig();
const saved = structuredClone({ mailCalendar: cfg.mailCalendar, mail: cfg.mail });
const realFetch = globalThis.fetch;
after(() => { Object.assign(cfg, saved); globalThis.fetch = realFetch; });
let calls = [];
globalThis.fetch = async (url) => {
  const u = new URL(String(url));
  calls.push(u);
  const id = /\/messages\/([^/?]+)$/.exec(u.pathname)?.[1];
  const body = id ? invoice(id, Date.now() - (id === "n1" ? 2 : 1) * HOUR) : { messages: [{ id: "n2" }, { id: "n1" }, { id: "k0" }] };
  return new Response(JSON.stringify(body), { status: 200 });
};
beforeEach(() => { calls = []; cfg.mailCalendar = { provider: "google" }; cfg.mail = {}; });
const connect = (scope) => upsertGoogleTokens({ accessToken: "a", refreshToken: "r", expiresAt: new Date(Date.now() + HOUR).toISOString(), scope, email: "Owner@Example.com" });

test("the sync fetches only the mail not yet in, oldest first, from the inbox of the last two days", async () => {
  connect(`${SCOPE.gmail} ${SCOPE.calendarEvents}`);
  upsertMail({ ...normalizeGmail(invoice("k0", Date.now()), "owner@example.com") });
  await syncMail();
  assert.match(calls[0].searchParams.get("q"), /^in:inbox -category:promotions -category:social newer_than:2d$/);
  assert.deepEqual(calls.slice(1).map((u) => u.pathname.split("/").pop()), ["n1", "n2"]);
  const ids = readMailSince(new Date(Date.now() - 3 * HOUR).toISOString(), 10).map((m) => m.id);
  assert.ok(ids.includes("n1") && ids.includes("n2"));
  assert.equal(mailConnected(), true);

  calls = [];
  await syncMail();
  assert.equal(calls.length, 1); // the listing only — both are in now
});

test("Google not connected yet: nothing to sync, the tool says where to connect; no Gmail access: reconnect", async () => {
  deleteGoogleTokens();
  await syncMail();
  assert.equal(calls.length, 0);
  assert.equal(mailConnected(), false);
  assert.match(mailUnavailableReason(), /connect the Google account in Settings/);

  connect(SCOPE.drive); // the old Drive-only consent
  await assert.rejects(syncMail(), /no Gmail access — reconnect/);
  deleteGoogleTokens();
});
