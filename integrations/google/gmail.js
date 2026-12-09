// Gmail over the Google account connection: the inbox listing, one message,
// and a message turned into a mail_messages row (the same fields the Power
// Automate drop delivers).

import { googleFetch } from "./client.js";
import { htmlToText, cleanBodyText, FULL_TEXT_MAX } from "../../assistant/mailText.js";

const API = "https://gmail.googleapis.com/gmail/v1/users/me";

// Primary and updates; promotions and social would only cost triage calls.
export const DEFAULT_QUERY = "in:inbox -category:promotions -category:social";

/** Ids of the matching mail of the last `days` days, newest first. */
export async function listMessageIds(query, days = 2) {
  const params = new URLSearchParams({ q: `${query} newer_than:${days}d`, maxResults: "100" });
  const data = await googleFetch(`${API}/messages?${params}`);
  return (data?.messages ?? []).map((m) => m.id);
}

export function getMessage(id) {
  return googleFetch(`${API}/messages/${encodeURIComponent(id)}?format=full`);
}

const header = (part, name) => part?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? null;

function* parts(part) {
  if (!part) return;
  yield part;
  for (const p of part.parts ?? []) yield* parts(p);
}

function decodeBody(part) {
  const bytes = Buffer.from(part.body.data, "base64url");
  const charset = /charset="?([^";\s]+)/i.exec(header(part, "Content-Type") ?? "")?.[1] ?? "utf-8";
  let decoder;
  try { decoder = new TextDecoder(charset); } catch { decoder = new TextDecoder("utf-8"); } // a label Node does not know
  return decoder.decode(bytes);
}

function importanceOf(payload) {
  const imp = (header(payload, "Importance") ?? "").toLowerCase();
  const prio = (header(payload, "X-Priority") ?? "").trim();
  if (imp === "high" || /^[12]\b/.test(prio)) return "high";
  if (imp === "low" || /^[45]\b/.test(prio)) return "low";
  return "normal";
}

function decodeEntities(s) {
  return s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

// ── Sending ────────────────────────────────────────────────────────────────

const ADDRESS_RE = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
const addressOf = (a) => /<([^>]+)>\s*$/.exec(a)?.[1] ?? a;
const encodeHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`);

function addressList(v, what) {
  const list = (Array.isArray(v) ? v : String(v ?? "").split(/[,;]/)).map((a) => String(a).trim()).filter(Boolean);
  const bad = list.filter((a) => !ADDRESS_RE.test(addressOf(a)));
  if (bad.length) throw new Error(`not an e-mail address in ${what}: ${bad.join(", ")}`);
  return list;
}

/** RFC 2822, plain text in UTF-8, base64url as Gmail's messages.send takes it. */
export function buildRawMessage({ to, cc = [], subject, body, inReplyTo, references }) {
  const lines = [
    `To: ${to.join(", ")}`,
    ...(cc.length ? [`Cc: ${cc.join(", ")}`] : []),
    `Subject: ${encodeHeader(subject)}`,
    ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`, `References: ${[references, inReplyTo].filter(Boolean).join(" ")}`] : []),
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(body, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n"),
  ];
  return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
}

/** A mail ready to send: addresses checked; a reply takes the original's
 *  thread, sender (or Reply-To) and "Re:" subject unless given. */
export async function prepareMail({ to, cc, subject, body, replyToId }) {
  if (!String(body ?? "").trim()) throw new Error("the mail has no text");
  let reply = null;
  if (replyToId) {
    const params = new URLSearchParams({ format: "metadata" });
    for (const h of ["Message-ID", "References", "Subject", "From", "Reply-To"]) params.append("metadataHeaders", h);
    const orig = await googleFetch(`${API}/messages/${encodeURIComponent(replyToId)}?${params}`);
    const hd = (name) => header(orig.payload, name);
    reply = { threadId: orig.threadId, messageId: hd("Message-ID"), references: hd("References"), subject: hd("Subject") ?? "", from: hd("Reply-To") ?? hd("From") };
  }
  const toList = addressList(to ?? reply?.from, "to");
  if (!toList.length) throw new Error("the mail has no recipient");
  const subj = String(subject ?? "").trim() || (reply ? (/^re:/i.test(reply.subject) ? reply.subject : `Re: ${reply.subject}`) : "");
  if (!subj) throw new Error("the mail has no subject");
  return {
    to: toList, cc: addressList(cc, "cc"), subject: subj, body: String(body),
    threadId: reply?.threadId ?? null, inReplyTo: reply?.messageId ?? null, references: reply?.references ?? null,
  };
}

export async function sendPrepared(mail) {
  return googleFetch(`${API}/messages/send`, {
    method: "POST",
    body: { raw: buildRawMessage(mail), ...(mail.threadId ? { threadId: mail.threadId } : {}) },
  });
}

/** A Gmail message (format=full) as a mail_messages row. The plain-text part
 *  wins over the HTML one; quoted history is cut either way. */
export function normalizeGmail(msg, account) {
  const payload = msg.payload;
  const all = [...parts(payload)];
  const plain = all.find((p) => p.mimeType === "text/plain" && p.body?.data && !p.filename);
  const html = all.find((p) => p.mimeType === "text/html" && p.body?.data && !p.filename);
  return {
    id: msg.id,
    account: String(account).toLowerCase(),
    fromAddr: header(payload, "From"),
    toAddrs: header(payload, "To"),
    subject: header(payload, "Subject"),
    receivedAt: new Date(Number(msg.internalDate)).toISOString(),
    importance: importanceOf(payload),
    hasAttachments: all.some((p) => p.filename),
    conversationId: msg.threadId ?? null,
    preview: msg.snippet ? decodeEntities(msg.snippet).replace(/\s+/g, " ").trim().slice(0, 400) || null : null,
    bodyText: plain ? cleanBodyText(decodeBody(plain)) : html ? htmlToText(decodeBody(html)) : null,
    fullText: plain ? cleanBodyText(decodeBody(plain), { quoted: true, max: FULL_TEXT_MAX }) : html ? htmlToText(decodeBody(html), { quoted: true, max: FULL_TEXT_MAX }) : null,
  };
}
