// The live feed's sources from the calendar and the mail (the wire plugin reads them, ctx.feed), no request: what the
// syncs keep. The calendar: the next two weeks compared with the last read — a meeting moved, added in the coming week,
// or gone from it. The first read only remembers. The mail: what the triage found needs the owner.

const SPAN_MS = 14 * 86_400_000, NEAR_MS = 7 * 86_400_000;
const clip = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// when(iso) → how the owner reads a time ("Wed 15:30").
export function calendarFeed({ db, when, now = () => Date.now() }) {
  const upcoming = db.prepare("SELECT id, subject, startAt, endAt FROM calendar_events WHERE startAt >= ? AND startAt < ? AND (isAllDay IS NULL OR isAllDay = 0)");
  return {
    key: "calendar", label: "Calendar", how: "the calendar sync's meetings · no extra call",
    read: async (ctx) => {
      const t = now(), seen = ctx.state.snap ?? null;
      const snap = {};
      for (const e of upcoming.all(new Date(t).toISOString(), new Date(t + SPAN_MS).toISOString())) snap[e.id] = { s: e.startAt, e: e.endAt, n: e.subject ?? "" };
      ctx.state.snap = snap;
      if (!seen) return [];
      const at = new Date(t).toISOString(), out = [];
      for (const [id, e] of Object.entries(snap)) {
        const was = seen[id], soon = Date.parse(e.s) - t < 86_400_000;
        if (was && was.s !== e.s) out.push({ id: `cal:${id}:${e.s}`, at, text: `${clip(e.n, 100)} moved from ${when(was.s)} to ${when(e.s)}`, place: "Calendar", group: `cal:${id}`, topic: `calendar:${id}`, topicLabel: clip(e.n, 80), mine: true, level: soon ? "normal" : "low" });
        else if (!was && Date.parse(e.s) - t < NEAR_MS) out.push({ id: `cal:${id}:new`, at, text: `${clip(e.n, 100)} added: ${when(e.s)}`, place: "Calendar", group: `cal:${id}`, topic: `calendar:${id}`, topicLabel: clip(e.n, 80), mine: true, level: soon ? "normal" : "low" });
      }
      for (const [id, was] of Object.entries(seen)) {
        if (snap[id] || Date.parse(was.s) <= t) continue;
        out.push({ id: `cal:${id}:gone`, at, text: `${clip(was.n, 100)} cancelled (${when(was.s)})`, place: "Calendar", group: `cal:${id}`, topic: `calendar:${id}`, topicLabel: clip(was.n, 80), mine: true, level: Date.parse(was.s) - t < 86_400_000 ? "normal" : "low" });
      }
      return out;
    },
  };
}

export function mailFeed({ db }) {
  const needs = db.prepare("SELECT id, fromAddr, subject, summary, triagedAt FROM mail_messages WHERE relevance = 'needs_you' AND triagedAt > ? AND dismissedAt IS NULL ORDER BY triagedAt LIMIT 100");
  return {
    key: "mail", label: "Mail", how: "the mail triage's needs-you · no extra call",
    read: async (ctx) => needs.all(ctx.since ?? new Date(Date.now() - 6 * 3_600_000).toISOString()).map((m) => ({
      id: `mail:${m.id}`, at: m.triagedAt, text: `${clip(String(m.fromAddr ?? "").replace(/\s*<[^>]*>/, ""), 40)}: ${clip(m.summary || m.subject, 160)}`,
      actor: String(m.fromAddr ?? "").replace(/\s*<[^>]*>/, "") || null, place: "Mail", mine: true, level: "normal",
      topic: `mail:${String(m.fromAddr ?? "").replace(/^.*<|>.*$/g, "").toLowerCase()}`, topicLabel: String(m.fromAddr ?? "").replace(/\s*<[^>]*>/, "") || "this sender",
    })),
  };
}
