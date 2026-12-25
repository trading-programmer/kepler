// assistant/orbitArchive.js — the archive of Kepler's own sessions: laid away by the owner, or by itself once nobody
// touched one for a week. It stays Kepler's (a tap opens it, its transcript is untouched); only the list is shorter. One
// that moves on, asks or works is out of it again. Kept over a restart in data/orbit-archive.json.
import fs from "node:fs";
import path from "node:path";

const FILE = path.resolve("data", "orbit-archive.json");
const KEEP = !process.env.NODE_TEST_CONTEXT; // not the live file under node --test
export const UNTOUCHED_MS = 7 * 86_400_000;
const GONE_MS = 2 * 86_400_000;

let marks = {}; // session id → { on, at }: the owner's word and when (ms)
if (KEEP && fs.existsSync(FILE)) marks = JSON.parse(fs.readFileSync(FILE, "utf8"));
const keep = () => { if (KEEP) fs.writeFileSync(FILE, JSON.stringify(marks)); };

// on: into the archive; false: out of it, for another week at least.
export function archive(sessionId, on, now = Date.now()) {
  if (typeof sessionId !== "string" || !sessionId || typeof on !== "boolean") throw Object.assign(new Error("archive needs sessionId and on (true or false)"), { status: 400 });
  marks[sessionId] = { on, at: now };
  keep();
}

const RESTS = new Set(["idle", "dormant", "ended"]);
const canRest = (s) => (s.kind === "kepler" || s.kind === "dormant") && s.sessionId && RESTS.has(s.status) && !s.ask && !s.card && !s.owner && !s.operator && !s.voice;

// The orbit's list with `archived: true` on those in the archive.
export function withArchive(sessions, now = Date.now()) {
  const ids = new Set(sessions.map((s) => s.sessionId));
  const gone = Object.entries(marks).filter(([id, m]) => !ids.has(id) && m.at < now - GONE_MS);
  for (const [id] of gone) delete marks[id];
  if (gone.length) keep();
  return sessions.map((s) => {
    if (!canRest(s)) return s;
    const m = marks[s.sessionId], last = Date.parse(s.lastAt) || 0;
    const away = m?.on && last <= m.at ? true : Math.max(last, m?.at ?? 0) < now - UNTOUCHED_MS;
    return away ? { ...s, archived: true } : s;
  });
}
