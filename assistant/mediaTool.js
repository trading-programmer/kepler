// Audio and video in a hosted session's chat (kepler-view's showMedia): the session names files on this computer, the
// chat shows each with a player, on the phone too. A copy is kept with the session's pictures (sessionHost.js
// createShots) — the session may write the file anew or clean it up — and served in ranges (api/sessions.js), so a long
// video starts at once and can be wound.

import fs from "node:fs";
import path from "node:path";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

export const MEDIA_TOOL = "mcp__kepler-view__showMedia";
// What a browser and the phone's WebView play.
export const MEDIA_TYPES = {
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".opus": "audio/ogg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".flac": "audio/flac",
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/mp4", ".webm": "video/webm",
};
const MAX_FILES = 24, MAX_BYTES = 500 * 1024 * 1024;

export const mediaType = (file) => MEDIA_TYPES[path.extname(file).toLowerCase()] ?? null;
export const mediaName = ({ path: file, label }) => label?.trim() || path.basename(file);

/** Each file there, playable, on this disk (a share would get the owner's login from Windows) — or the reason thrown. */
export async function checkMedia(files) {
  for (const { path: file } of files) {
    if (!path.isAbsolute(file) || /^[\\/]{2}/.test(file)) throw new Error(`${file}: an absolute path on this computer's own disk, please`);
    if (!mediaType(file)) throw new Error(`${file}: the chat plays ${Object.keys(MEDIA_TYPES).join(" ")} — convert it first`);
    const st = await fs.promises.stat(file).catch(() => null);
    if (!st?.isFile()) throw new Error(`${file}: no such file`);
    if (!st.size) throw new Error(`${file} is empty`);
    if (st.size > MAX_BYTES) throw new Error(`${file} is larger than ${MAX_BYTES / 1024 / 1024} MB`);
  }
}

export async function showMediaAnswer({ files }) {
  try {
    await checkMedia(files);
    return { content: [{ type: "text", text: `In the chat now, each with a player:\n${files.map((f, i) => `${i + 1}. ${mediaName(f)}`).join("\n")}` }] };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: e.message }] };
  }
}

export const mediaTool = () => tool(
  "showMedia",
  "Puts audio and video files of this computer into the chat, each with a player: the owner hears or watches them right there, on the "
    + "phone too, without opening a page or a folder. Several in one call are numbered in their order, so the owner can name one by its "
    + "number. Nothing starts by itself, and you do not learn what was played.",
  {
    files: z.array(z.object({
      path: z.string().describe(`Absolute path (${Object.keys(MEDIA_TYPES).join(" ")})`),
      label: z.string().optional().describe("What stands beside the player; the file's name when left out"),
    })).min(1).max(MAX_FILES),
  },
  showMediaAnswer,
  { annotations: { readOnlyHint: true }, alwaysLoad: true },
);
