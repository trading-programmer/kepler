// Whereabouts: whether the owner is at home or out, or where they are, as their phone last said (the app, Whereabouts.kt).
// What the phone may tell this Kepler is chosen there; only its last word is kept, no history.
import { z } from "zod";

const OLD_MS = 45 * 60_000; // it reports about every 15 minutes: three missed, and the word is old
const KEEP_MS = 86_400_000; // a phone that no longer speaks to this Kepler leaves nothing here for good
const Word = z.object({
  at: z.string().datetime({ offset: true }),
  home: z.boolean().nullable(),
  lat: z.number().min(-90).max(90).optional(), lon: z.number().min(-180).max(180).optional(),
  accuracy: z.number().nonnegative().optional(), place: z.string().max(200).optional(),
}).strict().refine((w) => (w.lat === undefined) === (w.lon === undefined), "lat and lon go together");

// since: from when on they are at home or out, as far as the phone's words tell.
export const next = (was, word) => ({ ...word, since: was && was.home === word.home ? was.since : word.at });

// What the assistant is told. clock(iso) → the time as the owner reads it.
export function said(w, { owner, clock, now = Date.now() }) {
  if (!w) return null;
  const age = now - Date.parse(w.at), where = w.lat === undefined ? null : `${w.place ? `${w.place} ` : ""}(${w.lat.toFixed(4)}, ${w.lon.toFixed(4)}${w.accuracy ? `, within ${Math.round(w.accuracy)} m` : ""})`;
  const is = w.home === null ? null : w.home ? `at home since ${clock(w.since)}` : `out since ${clock(w.since)}`;
  if (!is && !where) return null;
  return `${owner}'s phone, ${age > OLD_MS ? `last heard of at ${clock(w.at)}, so maybe no longer true` : `at ${clock(w.at)}`}: ${[is, where && `the place is ${where}`].filter(Boolean).join("; ")}. Use it where it helps, do not mention it by the way.`;
}

export default async function activate(ctx) {
  await ctx.migrate(1, "CREATE TABLE IF NOT EXISTS whereabouts (one INTEGER PRIMARY KEY CHECK (one = 1), word TEXT NOT NULL)");
  const db = await ctx.db();
  const forget = () => db.prepare("DELETE FROM whereabouts").run();
  function last() {
    const word = JSON.parse(db.prepare("SELECT word FROM whereabouts").get()?.word ?? "null");
    if (!word || Date.now() - Date.parse(word.at) < KEEP_MS) return word;
    forget();
    return null;
  }
  const clock = (iso) => new Intl.DateTimeFormat("en-GB", { timeZone: ctx.identity.timezone(), weekday: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  const line = () => said(last(), { owner: ctx.identity.ownerFirstName(), clock });

  ctx.router((r) => {
    r.post("/here", (req, res) => {
      const word = Word.safeParse(req.body), was = last();
      if (!word.success) return res.status(400).json({ error: word.error.issues[0].message });
      if (was && Date.parse(word.data.at) < Date.parse(was.at)) return res.json({ ok: true }); // two came at once, the older one later
      db.prepare("INSERT OR REPLACE INTO whereabouts (one, word) VALUES (1, ?)").run(JSON.stringify(next(was, word.data)));
      res.json({ ok: true });
    });
    r.delete("/here", (_, res) => { forget(); res.json({ ok: true }); });
  });
  // Not where another Kepler asks: what that one may know the phone tells it itself, by its own setting.
  ctx.chatContext(({ readOnly }) => (readOnly ? null : line()));
}
