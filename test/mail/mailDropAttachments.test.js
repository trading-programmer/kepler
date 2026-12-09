// The Power Automate flow's attachments (assistant/mailDrop.js): kept as files beside the mails handed over, by the
// mail's hashed id; a signature's inline logo is none; a flow that sends none works as before. Made-up mail.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getConfig } from "../../core/config.js";
import { readMailById } from "../../core/db.js";
import { ingestMailDrop } from "../../assistant/mailDrop.js";
import { mailFilePath, createMailFiles } from "../../assistant/mailFiles.js";

const cfg = getConfig();
const saved = structuredClone({ mail: cfg.mail });
after(() => Object.assign(cfg, saved));
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-dropatt-")); after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const GRAPH_ID = "AAMkAGI2THVSAAA=/+x"; // a Graph id: characters no folder name takes

test("the flow's attachments are kept as the mail's files; the inline logo is left out; pruned with the mail's text", () => {
  const drop = tmp(), root = tmp();
  cfg.mail = { dropDirs: [drop] };
  fs.writeFileSync(path.join(drop, "a.json"), JSON.stringify({
    id: GRAPH_ID, account: "Acme", from: "jana@example.test", subject: "Port 389 list", receivedAt: new Date().toISOString(), hasAttachments: "true", body: "<p>See attached.</p>",
    attachments: [
      { name: "ClearTextPort389.xlsx", contentType: "application/vnd.ms-excel", contentBytes: Buffer.from("XLSX").toString("base64"), isInline: false },
      { name: "image001.png", contentType: "image/png", contentBytes: Buffer.from("PNG").toString("base64"), isInline: true },
    ],
  }));
  fs.writeFileSync(path.join(drop, "b.json"), JSON.stringify({ id: "plain-1", account: "Acme", from: "x@example.test", subject: "No files", receivedAt: new Date().toISOString(), body: "<p>hi</p>" }));
  assert.equal(ingestMailDrop({ filesRoot: root }), 2);
  const m = readMailById(GRAPH_ID);
  assert.deepEqual(m.files, [{ name: "ClearTextPort389.xlsx", bytes: 4, type: "application/vnd.ms-excel" }]);
  assert.equal(fs.readFileSync(mailFilePath(root, GRAPH_ID, "ClearTextPort389.xlsx"), "utf8"), "XLSX");
  assert.deepEqual(readMailById("plain-1").files, [], "no attachments sent: as before");
  const files = createMailFiles({ root, dirs: () => [], since: () => 0, upsert() {} });
  assert.equal(files.prune(new Set([GRAPH_ID])), 0, "its folder stays while its text is kept");
  assert.equal(files.prune(new Set()), 1);
});
