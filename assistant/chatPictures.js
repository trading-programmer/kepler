// Pictures the assistant puts into the owner's conversation (the showPicture tool, assistant/tools/pictures.js; the
// drawSketch tool, assistant/sketch.js): a file from this computer copied to data/chat-pictures/<uuid>.<ext>, served by
// GET /api/chat/pictures/:name (api/chat.js), and handed to the turn under way — the owner session's ownerTurn or a chat
// turn of askKepler listens while it runs, the voice stream shows it at once and the chat's memory keeps it with the
// turn's entry.

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export const PICTURES_DIR = path.resolve("data", "chat-pictures");
export const MAX_PICTURE_MB = 10;
export const PICTURE_TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };
// A kept picture's name: its uuid and the extension it was kept under — nothing else is ever served.
const KEPT_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp|gif)$/;

// file → { name, url, contentType }: copied under dir; a missing, odd or too large file is refused with its reason.
export function keepPicture(file, { dir = PICTURES_DIR } = {}) {
  if (typeof file !== "string" || !file.trim()) throw new Error("'path' must be the picture's file path");
  if (!path.isAbsolute(file)) throw new Error(`'path' must be absolute, not ${file}`);
  const ext = path.extname(file).toLowerCase();
  const contentType = PICTURE_TYPES[ext];
  if (!contentType) throw new Error(`${path.basename(file)}: not a picture the app shows — PNG, JPEG, WebP or GIF`);
  let stat;
  try { stat = fs.statSync(file); } catch { throw new Error(`${file}: no such file`); }
  if (!stat.isFile()) throw new Error(`${file}: not a file`);
  if (stat.size === 0) throw new Error(`${file}: the file is empty`);
  if (stat.size > MAX_PICTURE_MB * 1024 * 1024) throw new Error(`${path.basename(file)}: ${(stat.size / 1024 / 1024).toFixed(1)} MB, more than ${MAX_PICTURE_MB} MB`);
  const name = `${randomUUID()}${ext === ".jpeg" ? ".jpg" : ext}`;
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(file, path.join(dir, name));
  return { name, url: `/api/chat/pictures/${name}`, contentType };
}

// :name → { file, contentType } of a kept picture; anything that is not one of its names is refused (no path escapes).
export function keptPicture(name, { dir = PICTURES_DIR } = {}) {
  if (!KEPT_NAME.test(String(name ?? ""))) throw new Error("not a picture's name");
  return { file: path.join(dir, name), contentType: PICTURE_TYPES[path.extname(name)] };
}

// The turn under way that shows pictures: one at a time — the owner session runs one turn at a time (ownerTurn), askKepler
// one under its mutex. Should both listen at once (a phone call beside a session turn), the later one gets the pictures,
// and once it ends the earlier one again.
const listeners = [];
export function listenForPictures(fn) {
  listeners.push(fn);
  return () => { const i = listeners.lastIndexOf(fn); if (i >= 0) listeners.splice(i, 1); };
}
export const showingPictures = () => listeners.length > 0;

// The tool's work: kept, then shown in the turn under way; without one there is nowhere to show it, and that is said.
export function presentPicture({ path: file, caption } = {}, { dir = PICTURES_DIR } = {}) {
  const listener = listeners.at(-1);
  if (!listener) throw new Error("no conversation turn is under way to show the picture in");
  if (caption != null && typeof caption !== "string") throw new Error("'caption' must be text");
  const kept = keepPicture(file, { dir });
  const picture = { url: kept.url, ...(caption?.trim() ? { caption: caption.trim() } : {}) };
  listener(picture);
  return picture;
}
