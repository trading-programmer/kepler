// assistant/mailReply.js — a reply to a mail, sent by the owner's own Outlook (the Mail station's Reply): whom it goes to
// (the sender; all of them on Reply all, the owner's own addresses left out), its subject, the draft's request in their
// voice (prompts/mail-draft.md), and the mailto: link that opens Outlook's compose window with all of it. Kepler sends
// nothing itself: where a tenant grants no mail access, Outlook is the only way out of either mailbox. Pure.
import { mailBlock } from "./mailSession.js";

const ADDRESS = /[\w.%+'-]+@[\w-]+(?:\.[\w-]+)+/g;
export const addressesIn = (s) => [...new Set((String(s ?? "").match(ADDRESS) ?? []).map((a) => a.toLowerCase()))];

// { to, ccAll, subject }: the sender; everyone else the mail went to (Reply all) but the owner — the mailbox's address
// and any whose name part carries their surname (a forwarded copy, another of their mailboxes); the subject without its
// Re:/AW:/WG:/FW: run, with the reply mark of the mail's language.
export function replyHeaders(mail, { ownerName = "", lang = null } = {}) {
  const from = addressesIn(mail.fromAddr)[0] ?? null;
  const surname = String(ownerName).trim().split(/\s+/).pop()?.toLowerCase() ?? "";
  // the surname as a whole part of the address's name (a.ott, ott.a), never inside another one (scott)
  const mine = (a) => a === String(mail.account ?? "").toLowerCase() || (surname.length > 2 && a.split("@")[0].split(/[._-]+/).includes(surname));
  const ccAll = addressesIn(mail.toAddrs).filter((a) => a !== from && !mine(a));
  const subject = String(mail.subject ?? "").replace(/^\s*((re|aw|wg|fw|fwd|antw)\s*:\s*)+/i, "").trim();
  return { to: from && !mine(from) ? [from] : [], ccAll, subject: `${lang === "German" ? "AW" : "Re"}: ${subject}` };
}

// Outlook takes a link up to about 2,000 characters from the shell; a longer one loses its end. → { url, bodyInUrl }:
// too long, the link carries the head only and the body goes another way (the clipboard).
export const MAILTO_MAX = 2000;
export function mailtoUrl({ to = [], cc = [], subject = "", body = "" }) {
  const query = (o) => Object.entries(o).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
  const head = `mailto:${to.map(encodeURIComponent).join(",")}`;
  const full = `${head}?${query({ cc: cc.join(","), subject, body: String(body).replace(/\r?\n/g, "\r\n") })}`;
  if (full.length <= MAILTO_MAX) return { url: full, bodyInUrl: true };
  return { url: `${head}?${query({ cc: cc.join(","), subject })}`, bodyInUrl: false };
}

// The draft's request: the mail as data, what the owner wants to say (their note) or the reply they would most likely
// send, in the mail's language when the words tell.
export function draftQuestion({ mail, note = "", owner, when, lang = null }) {
  const n = String(note ?? "").trim();
  return [
    mailBlock({ mail, owner, when, about: "The mail to reply to" }),
    n ? `What ${owner} wants to say, in their words — write it as their reply: ${n}` : `Write the reply ${owner} would most likely send.`,
    `${lang ? `Reply language: ${lang}. ` : ""}Output ONLY the mail's text.`,
  ].join("\n\n");
}
