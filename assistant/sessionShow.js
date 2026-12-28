// The file behind what a session showed last (sessionList.js shownOf), for a big screen: read here, or brought over in pieces from the
// Kepler the session runs on. Only what the session itself put into its chat, named by its step, never by a path.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PICTURE_TYPES } from "./chatPictures.js";
import { mediaType } from "./mediaTool.js";
import { shownFile } from "./sessionList.js";

const PIECE = 2 * 1024 * 1024, MOST = 520 * 1024 * 1024, DIR = path.resolve("data", "one-shows");
const typeOf = (file) => PICTURE_TYPES[path.extname(file).toLowerCase()] ?? mediaType(file);
const gone = () => new Error("that is not kept any more");

export function showHere(host, { id, show }) {
  const file = shownFile(host, id, show), type = file && typeOf(file);
  if (!type || !fs.existsSync(file)) throw gone();
  return { file, type };
}
// For another Kepler: its bytes from at on → { type, size, data }.
export async function pieceOf(host, { id, show, at = 0 }) {
  if (!Number.isSafeInteger(at) || at < 0) throw new Error("at is a number of bytes");
  const { file, type } = showHere(host, { id, show }), h = await fs.promises.open(file);
  try {
    const { size } = await h.stat(), b = Buffer.alloc(Math.max(0, Math.min(PIECE, size - at)));
    const { bytesRead } = await h.read(b, 0, b.length, at);
    return { type, size, data: b.subarray(0, bytesRead).toString("base64") };
  } finally { await h.close(); }
}
// ask(at) → such a piece; still(): whether it is wanted yet. → { file, type, done }: done() once nobody looks at it any more.
export async function bring(ask, { dir = DIR, still = () => true, most = MOST } = {}) {
  await fs.promises.mkdir(dir, { recursive: true });
  const file = path.join(dir, crypto.randomUUID()), out = await fs.promises.open(file, "w"), done = () => fs.promises.rm(file, { force: true, maxRetries: 5, retryDelay: 1000 }).catch((e) => console.warn(`[one] ${file} is left over: ${e.message}`));
  let type = null;
  try {
    for (let at = 0, size = 1; at < size;) {
      const p = await ask(at), data = Buffer.from(p.data, "base64");
      ({ type, size } = p);
      if (!still()) throw new Error("another one stands there by now");
      if (!data.length) throw gone();
      if (!(size <= most)) throw new Error("that is too large to be shown");
      if (!/^(?:image|video)\/[\w.+-]+$/.test(type)) throw new Error(`neither a picture nor a film: ${type}`);
      await out.write(data);
      at += data.length;
    }
  } catch (e) { await out.close(); await done(); throw e; }
  await out.close();
  return { file, type, done };
}
// What a Kepler that ended in the middle left there.
export const sweep = (dir = DIR) => fs.rmSync(dir, { recursive: true, force: true });
