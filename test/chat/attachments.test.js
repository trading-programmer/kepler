// What the phone attaches to a message (assistant/attachments.js): pictures as askKepler takes them, files kept in the
// day's folder under a name Windows accepts, and the note the chat's memory keeps.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { uploadedImages, keepFiles, withAttachments } from "../../assistant/attachments.js";

const upload = (originalname, mimetype, text) => ({ originalname, mimetype, buffer: Buffer.from(text), size: Buffer.byteLength(text) });

test("pictures: base64 for the model; another type, or more than six, refused", () => {
  assert.deepEqual(uploadedImages([upload("a.jpg", "image/jpeg", "jpg")]), [{ contentType: "image/jpeg", base64: Buffer.from("jpg").toString("base64") }]);
  assert.deepEqual(uploadedImages(), []);
  assert.throws(() => uploadedImages([upload("a.heic", "image/heic", "x")]), /picture 1: not one Claude reads \(image\/heic\)/);
  assert.throws(() => uploadedImages(Array(7).fill(upload("a.png", "image/png", "x"))), /at most 6 pictures/);
});

test("files: kept in the day's folder, the owner's name for them made safe, nothing written for none", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-uploads-"));
  const now = new Date("2026-12-05T10:00:00Z");
  const kept = keepFiles([upload("Bericht: Q4?.pdf", "application/pdf", "%PDF"), upload("../../etc/passwd", "", "root")], { dir, now });
  assert.deepEqual(kept.map((f) => [f.name, f.contentType, f.size]), [["Bericht_ Q4_.pdf", "application/pdf", 4], ["passwd", "application/octet-stream", 4]]);
  for (const f of kept) {
    assert.equal(path.dirname(f.path), path.join(dir, "2026-12-05"), "inside the day's folder, whatever the name said");
    assert.ok(fs.existsSync(f.path));
  }
  assert.equal(fs.readFileSync(kept[0].path, "utf8"), "%PDF");
  assert.notEqual(kept[0].path, kept[1].path);
  assert.deepEqual(keepFiles([], { dir: path.join(dir, "none"), now }), []);
  assert.equal(fs.existsSync(path.join(dir, "none")), false);
  assert.throws(() => keepFiles(Array(7).fill(upload("a.txt", "text/plain", "x")), { dir, now }), /at most 6 files/);
});

test("the memory's note names what came along", () => {
  assert.equal(withAttachments("Was steht da?", 2, [{ name: "log.txt" }]), "Was steht da? [+2 images, log.txt]");
  assert.equal(withAttachments("", 1, []), "[+1 image]");
  assert.equal(withAttachments("Hallo", 0, []), "Hallo");
});
