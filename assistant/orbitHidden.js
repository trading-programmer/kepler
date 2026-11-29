// assistant/orbitHidden.js — the cards the owner laid aside in the orbit (× on a panel session's card): hidden on every
// device (kept here, not per page) until the session moves on — a lastAt later than the one it was hidden at. Kept over
// a restart in data/orbit-hidden.json; an entry is let go 2 days after its session left the list (it cannot come back
// with that lastAt).
import fs from "node:fs";
import path from "node:path";

const FILE = path.resolve("data", "orbit-hidden.json");
const KEEP = !process.env.NODE_TEST_CONTEXT; // not the live file under node --test
const GONE_MS = 2 * 86_400_000;

let hidden = {}; // key → the lastAt (ms) it was hidden at
if (KEEP && fs.existsSync(FILE)) hidden = JSON.parse(fs.readFileSync(FILE, "utf8"));
const keep = () => { if (KEEP) fs.writeFileSync(FILE, JSON.stringify(hidden)); };

export function hide(entries) {
  for (const [key, at] of Object.entries(entries ?? {})) {
    if (!Number.isFinite(at)) throw Object.assign(new Error(`hide ${key}: "${at}" is no time`), { status: 400 });
    hidden[key] = Math.max(hidden[key] ?? 0, at);
  }
  keep();
}

// The orbit's "N hidden" chip: all of them back.
export function unhideAll() {
  hidden = {};
  keep();
}

// The orbit's list less what is hidden.
export function unhidden(sessions, now = Date.now()) {
  const keys = new Set(sessions.map((s) => s.key));
  const gone = Object.entries(hidden).filter(([k, at]) => !keys.has(k) && at < now - GONE_MS);
  for (const [k] of gone) delete hidden[k];
  if (gone.length) keep();
  return sessions.filter((s) => !((Date.parse(s.lastAt) || 0) <= hidden[s.key]));
}
