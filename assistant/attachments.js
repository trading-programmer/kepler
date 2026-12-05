// What the owner attaches to a message from the phone (a photo just taken, pictures, any file): pictures go to the model
// as they are; other files are kept under data/uploads/<day>/ for the assistant session to read with its own tools.

import fs from "node:fs";
import path from "node:path";

export const MAX_IMAGES = 6;
export const MAX_FILES = 6;
const IMAGE_TYPE = /^image\/(png|jpe?g|gif|webp)$/i;
// What Windows refuses in a file name, and control characters: the rest of the owner's name for it stays.
const UNSAFE = /[<>:"/\\|?*\x00-\x1f]+/g;
const UPLOADS = path.resolve("data", "uploads");

// multer's files (field "images") → askKepler's images ({ contentType, base64 }); refused before anything is asked.
export function uploadedImages(list = []) {
  if (list.length > MAX_IMAGES) throw new Error(`at most ${MAX_IMAGES} pictures a message, not ${list.length}`);
  return list.map((f, i) => {
    if (!IMAGE_TYPE.test(String(f.mimetype ?? ""))) throw new Error(`picture ${i + 1}: not one Claude reads (${f.mimetype}) — PNG, JPEG, GIF or WebP; send it as a file`);
    return { contentType: f.mimetype, base64: f.buffer.toString("base64") };
  });
}

// multer's files (field "files") written to the day's folder → [{ name, path, contentType, size }].
export function keepFiles(list = [], { dir = UPLOADS, now = new Date() } = {}) {
  if (list.length > MAX_FILES) throw new Error(`at most ${MAX_FILES} files a message, not ${list.length}`);
  if (!list.length) return [];
  const day = path.join(dir, now.toISOString().slice(0, 10));
  fs.mkdirSync(day, { recursive: true });
  return list.map((f, i) => {
    const name = path.basename(String(f.originalname ?? "")).replace(UNSAFE, "_").trim().slice(-120) || `file-${i + 1}`;
    const file = path.join(day, `${now.getTime().toString(36)}-${i}-${name}`);
    fs.writeFileSync(file, f.buffer);
    return { name, path: file, contentType: f.mimetype || "application/octet-stream", size: f.size ?? f.buffer.length };
  });
}

// The question as the chat's memory keeps it: what came along, named.
export function withAttachments(question, images = 0, files = []) {
  const notes = [
    images ? `+${images} image${images > 1 ? "s" : ""}` : "",
    ...files.map((f) => f.name),
  ].filter(Boolean);
  return [String(question ?? "").trim(), notes.length ? `[${notes.join(", ")}]` : ""].filter(Boolean).join(" ");
}
