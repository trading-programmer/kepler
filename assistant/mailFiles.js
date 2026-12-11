// assistant/mailFiles.js — mail the owner hands over as a file. Where the tenant grants no mail access, a mail leaves
// Outlook as a .eml ("… → Save as" lands in Downloads); it is picked up within seconds, kept with its attachments in
// data/mail-files/<key>/, goes into the inbox (mail_messages) as dropped — in the Mail station until Done, whatever its
// date — and leaves Downloads. Only files that appear after the first start are taken: the .eml already in Downloads
// are his. Its whole text is kept, the quoted history too: a mail handed over is often about the one below it.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { parseEml } from "./eml.js";
import { htmlToText, cleanBodyText, EXTERNAL_BANNER_RE } from "./mailText.js";
import { addressesIn } from "./mailReply.js";
import { isOwner } from "../core/identity.js";

export const DROPPED_TEXT_MAX = 40_000;
const SETTLE_MS = 1500; // a file younger than this may still be being written
const UNSAFE = /[<>:"/\\|?*\x00-\x1f]/g;

// The mail's key: its Message-ID's (a mail saved twice is one), else its bytes'.
export const mailFileId = (mail, bytes) => `eml:${crypto.createHash("sha1").update(mail.messageId ?? bytes).digest("hex").slice(0, 16)}`;
// A mail's folder of files: a dropped mail's by its key, a delivered one's (the flow's long Graph id) by its hash.
export const folderOf = (root, id) => path.join(root, id.startsWith("eml:") ? id.slice(4) : crypto.createHash("sha1").update(id).digest("hex").slice(0, 16));

// A name a file may have on Windows, unique in its folder: "a.xlsx", then "a (2).xlsx".
export function safeName(name, taken) {
  const clean = String(name ?? "").replace(UNSAFE, "_").replace(/^[\s.]+|[\s.]+$/g, "").slice(0, 120) || "attachment";
  const ext = path.extname(clean), base = clean.slice(0, clean.length - ext.length);
  let n = 1, out = clean;
  while (taken.has(out.toLowerCase())) out = `${base} (${++n})${ext}`;
  taken.add(out.toLowerCase());
  return out;
}

// A file from a mail marked as Outlook marks it — from the internet (the Mark of the Web): Office opens it in Protected
// View, a macro stays blocked, Windows warns before running it. NTFS only; Windows only.
function markFromInternet(file) {
  if (process.platform === "win32") fs.writeFileSync(`${file}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n");
}

// A mail's attachments ([{ name, type, bytes: Buffer }]) written into its folder, as it is now (what was there goes),
// names made safe and unique; eml: the mail itself, kept beside them as mail.eml. → [{ name, bytes, type }].
export function keepFiles(root, id, attachments, { eml = null } = {}) {
  const dir = folderOf(root, id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const taken = new Set();
  if (eml) { fs.writeFileSync(path.join(dir, "mail.eml"), eml); markFromInternet(path.join(dir, "mail.eml")); taken.add("mail.eml"); }
  return attachments.map((a) => {
    const name = safeName(a.name, taken);
    fs.writeFileSync(path.join(dir, name), a.bytes);
    markFromInternet(path.join(dir, name));
    return { name, bytes: a.bytes.length, type: a.type };
  });
}

// The mail in bytes kept in its folder (mail.eml and each attachment): the row for upsertDroppedMail.
export function keepMail(bytes, { root }) {
  const mail = parseEml(bytes);
  const id = mailFileId(mail, bytes);
  const files = keepFiles(root, id, mail.attachments, { eml: bytes });
  const text = mail.text ? cleanBodyText(mail.text, { quoted: true, max: DROPPED_TEXT_MAX }) : htmlToText(mail.html, { quoted: true, max: DROPPED_TEXT_MAX });
  // The mailbox is the owner's own address among its recipients (their aliases in Settings): the first To was someone
  // else's as often, and Reply all then left that person out. Not among them: no mailbox claimed.
  const own = addressesIn([mail.to, mail.cc].filter(Boolean).join(", ")).find((a) => isOwner(a));
  return {
    id, account: own ?? "file",
    fromAddr: mail.from, toAddrs: [mail.to, mail.cc && `cc: ${mail.cc}`].filter(Boolean).join("; ") || null,
    subject: mail.subject, receivedAt: mail.date ?? new Date().toISOString(), importance: mail.importance,
    preview: text ? text.replace(/\s+/g, " ").replace(EXTERNAL_BANNER_RE, "").slice(0, 400) : null,
    bodyText: text, files,
  };
}

// What Outlook blocks as an attachment because Windows would run it (its Level-1 types): never opened from a mail.
const RUNS = /\.(exe|com|bat|cmd|scr|pif|cpl|msc|msi|msp|mst|msu|js|jse|vbs|vbe|vb|wsf|wsh|ws|wsc|hta|lnk|url|scf|inf|reg|ps1|ps1xml|ps2|psc1|psm1|psd1|jar|jnlp|application|appref-ms|gadget|chm|hlp|sct|shb|shs|xll|xbap|website|settingcontent-ms|diagcab|appx|appxbundle|msix|msixbundle|iso|img|vhd|vhdx)$/i;

// The file of a mail to open in its program: one of that mail's own (mail: its row, looked up by the id the page sent —
// never the page's id alone), and none Windows would run. → its absolute path.
export function openableFile(root, mail, name) {
  const n = String(name ?? "");
  if (!mail || !(n === "mail.eml" || (mail.files ?? []).some((f) => f.name === n))) throw Object.assign(new Error(`no file "${n}" with this mail`), { status: 404 });
  if (RUNS.test(n)) throw Object.assign(new Error(`"${n}" is a program Windows would run: not opened from a mail (Outlook blocks its ${path.extname(n)} too)`), { status: 403 });
  return mailFilePath(root, mail.id, n);
}

// The absolute path of a dropped mail's file, by its name — only one of its own (a name from the row, never a path).
export function mailFilePath(root, id, name) {
  const dir = folderOf(root, id), file = path.join(dir, String(name));
  if (path.dirname(file) !== dir || !fs.existsSync(file)) throw Object.assign(new Error(`no file "${name}" with this mail`), { status: 404 });
  return file;
}

// The .eml in the folders watched, new since `since` (ms) and settled, each taken: kept, into the inbox (upsert), its
// file deleted. A file that cannot be read yet is tried again at the next look and said once. → the rows taken.
export function createMailFiles({ root, dirs, since, upsert, log = console }) {
  const reported = new Set();
  let running = null;

  async function look() {
    const taken = [];
    for (const dir of dirs()) {
      let names;
      try { names = await fsp.readdir(dir); } catch (e) { if (!reported.has(dir)) { reported.add(dir); log.warn(`[mail-files] cannot read ${dir}: ${e.message}`); } continue; }
      for (const name of names.filter((n) => n.toLowerCase().endsWith(".eml"))) {
        const file = path.join(dir, name);
        try {
          const st = await fsp.stat(file);
          if (st.mtimeMs < since() || Date.now() - st.mtimeMs < SETTLE_MS) continue;
          const row = keepMail(await fsp.readFile(file), { root });
          upsert(row);
          await fsp.unlink(file);
          reported.delete(file);
          taken.push(row);
          log.info(`[mail-files] took "${row.subject ?? name}" (${row.files.length} attachment${row.files.length === 1 ? "" : "s"})`);
        } catch (e) {
          if (!reported.has(file)) { reported.add(file); log.warn(`[mail-files] cannot take ${name} yet: ${e.message}`); }
        }
      }
    }
    return taken;
  }
  // One look at a time; a look asked for while one runs follows it.
  let again = false;
  function scan() {
    if (running) { again = true; return running; }
    running = look().finally(() => { running = null; if (again) { again = false; scan(); } });
    return running;
  }

  // The folders watched: a new or renamed .eml is looked at 2 s on (Outlook writes it in pieces).
  function watch(onTaken = () => {}) {
    const watchers = [];
    let timer = null;
    const soon = () => { clearTimeout(timer); timer = setTimeout(() => scan().then((rows) => { if (rows.length) onTaken(rows); }), 2000); };
    for (const dir of dirs()) {
      try {
        watchers.push(fs.watch(dir, (event, name) => { if (!name || String(name).toLowerCase().endsWith(".eml")) soon(); }).on("error", (e) => log.warn(`[mail-files] watching ${dir} stopped: ${e.message}`)));
      } catch (e) { log.warn(`[mail-files] cannot watch ${dir}: ${e.message}`); }
    }
    return () => { clearTimeout(timer); for (const w of watchers) w.close(); };
  }

  // Folders of mails whose text is gone (the inbox's retention) or that are gone: deleted. keep: the ids still kept.
  function prune(keep) {
    if (!fs.existsSync(root)) return 0;
    const names = new Set([...keep].map((id) => path.basename(folderOf(root, id))));
    let n = 0;
    for (const name of fs.readdirSync(root)) if (!names.has(name)) { fs.rmSync(path.join(root, name), { recursive: true, force: true }); n++; }
    return n;
  }

  return { scan, watch, prune };
}

// Where Outlook's "Save as" puts a mail: the owner's Downloads.
export const downloadsDir = () => path.join(os.homedir(), "Downloads");
