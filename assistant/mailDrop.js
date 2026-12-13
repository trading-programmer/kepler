// assistant/mailDrop.js — the "microsoft" mail provider (mailCalendar.js): inbox
// via a Power Automate drop folder. A cloud flow ("Kepler Mail Drop") writes
// one JSON file per new inbox mail into OneDrive:/Kepler/mail, the OneDrive
// client syncs it to this machine, and this module ingests the files into
// mail_messages and deletes them (the DB is the copy). No Graph permission is
// involved, so it works where a tenant grants no mail consent. Headers, preview
// and the HTML body as plain text: what is new in it, and the whole with its
// quoted history — never attachments.
//
// File shape (the flow's addProperty() expression):
//   { id, from, to, subject, receivedAt, importance, hasAttachments,
//     conversationId, preview, body, account }

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { getConfig } from "../core/config.js";
import { upsertMail, touchEntities, knownMailIds } from "../core/db.js";
import { DATA_DIR } from "../core/firstRun.js";
import { keepFiles } from "./mailFiles.js";
import { htmlToText, EXTERNAL_BANNER_RE, FULL_TEXT_MAX } from "./mailText.js";
import { ticketKeysIn } from "./memoryStore.js";

// Configured drop folders that do not exist (yet) — warned about once each.
const missingDirsReported = new Set();

/** Synced drop folders: config `mail.dropDirs` wins, else every business
 *  OneDrive ("OneDrive - <tenant>") that has Kepler/mail — one per account. */
export function resolveDropDirs() {
  const configured = getConfig().mail?.dropDirs;
  if (Array.isArray(configured) && configured.length) {
    return configured.filter(p => {
      if (fs.existsSync(p)) { missingDirsReported.delete(p); return true; }
      if (!missingDirsReported.has(p)) { missingDirsReported.add(p); console.warn(`[mail] configured drop folder missing: ${p}`); }
      return false;
    });
  }
  // No Dirent type check: OneDrive roots are reparse points, which Node does
  // not report as directories — existsSync on the subpath follows them.
  const home = os.homedir();
  return fs.readdirSync(home)
    .filter(name => name.startsWith("OneDrive - "))
    .map(name => path.join(home, name, "Kepler", "mail"))
    .filter(p => fs.existsSync(p));
}

function normalize(raw) {
  const s = (v) => (v == null ? null : String(v).trim() || null);
  const id = s(raw.id);
  const account = s(raw.account);
  const receivedAt = s(raw.receivedAt);
  if (!id || !account || !receivedAt || Number.isNaN(Date.parse(receivedAt))) {
    throw new Error("missing id, account or receivedAt");
  }
  return {
    id,
    account: account.toLowerCase(),
    fromAddr: s(raw.from),
    toAddrs: s(raw.to),
    subject: s(raw.subject),
    receivedAt: new Date(receivedAt).toISOString(),
    importance: (s(raw.importance) ?? "normal").toLowerCase(),
    hasAttachments: String(raw.hasAttachments).toLowerCase() === "true",
    conversationId: s(raw.conversationId),
    preview: s(s(raw.preview)?.replace(/\s+/g, " ").replace(EXTERNAL_BANNER_RE, ""))?.slice(0, 400) ?? null,
    bodyText: htmlToText(raw.body),
    fullText: htmlToText(raw.body, { quoted: true, max: FULL_TEXT_MAX }),
    // The flow's attachments when it sends them ([{ name, contentType, contentBytes, isInline }]); the pictures the mail
    // shows inline (a signature's logo) are none.
    attachments: (Array.isArray(raw.attachments) ? raw.attachments : [])
      .filter(a => a && !a.isInline && a.contentBytes)
      .map(a => ({ name: s(a.name) ?? "attachment", type: s(a.contentType) ?? "application/octet-stream", bytes: Buffer.from(String(a.contentBytes), "base64") })),
  };
}

// A file that fails to parse is retried every tick (OneDrive may still be
// writing it) — logged once, never deleted.
const reported = new Set();

// filesRoot: where a mail's attachments are kept (data/mail-files, beside the mails handed over as files).
export function ingestMailDrop({ filesRoot = path.join(DATA_DIR, "mail-files") } = {}) {
  let ingested = 0;
  for (const dir of resolveDropDirs()) {
    for (const name of fs.readdirSync(dir).filter(n => n.toLowerCase().endsWith(".json"))) {
      const file = path.join(dir, name);
      let msg;
      try {
        msg = normalize(JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, "")));
      } catch (e) {
        if (!reported.has(file)) { reported.add(file); console.warn(`[mail] cannot ingest ${name} yet: ${e.message}`); }
        continue;
      }
      const { attachments, ...row } = msg;
      // Delivered again (OneDrive, a retry): the inbox keeps the first (upsertMail ignores a known id) and so do its
      // files — rewritten, a folder with one of them open in Excel failed (EBUSY) and stopped the mail sync every tick.
      const known = knownMailIds([row.id]).has(row.id);
      upsertMail({ ...row, files: !known && attachments.length ? keepFiles(filesRoot, row.id, attachments) : null });
      try {
        fs.unlinkSync(file);
      } catch (e) {
        // OneDrive may hold the file (EBUSY/EPERM) — it is re-ingested next
        // tick, harmless since upsertMail ignores known ids. Entities are
        // touched only once the file is gone, so retries don't inflate them.
        if (!reported.has(file)) { reported.add(file); console.warn(`[mail] cannot delete ${name} yet: ${e.message}`); }
        continue;
      }
      const tickets = ticketKeysIn(msg.subject ?? "");
      if (tickets.length) touchEntities(tickets.map(t => `ticket:${t}`));
      reported.delete(file);
      ingested++;
    }
  }
  if (ingested) console.log(`[mail] ingested ${ingested} message(s)`);
  return ingested;
}
