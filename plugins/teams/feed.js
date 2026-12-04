// The live feed's source from Teams (the wire plugin reads it, ctx.feed): the messages the poll logged since the last
// read — to the owner in a 1:1, naming them in a group or channel, and, while the setting allows, the watched group
// chats' messages — each chat a story of its own. A muted chat never. No request: the teams-poll task read them.

const clip = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const TO_OWNER = new Set(["skipped-manual", "dry-run", "group-mention", "channel-mention"]);

// db: Kepler's database (audit_log); muted() → the muted chats' ids; groups() → whether group messages count too.
export function teamsFeed({ db, muted, groups = () => true }) {
  const rows = db.prepare(`SELECT id, ts, action, chatId, sender, payload FROM audit_log
    WHERE ts > ? AND action IN ('skipped-manual', 'dry-run', 'group-mention', 'channel-mention', 'group-message') ORDER BY ts LIMIT 400`);
  return {
    key: "teams", label: "Teams", how: "the Teams poll's messages · no extra call",
    read: async (ctx) => {
      const quiet = new Set(muted()), withGroups = groups();
      const out = [];
      // A row's ts is when the message was sent (Graph's), logged by a poll that may come later or retry a chat: the read
      // looks back a quarter of an hour (the wire skips the ids it has).
      const from = ctx.since ? new Date(Date.parse(ctx.since) - 15 * 60_000) : new Date(Date.now() - 6 * 3_600_000);
      for (const r of rows.all(from.toISOString())) {
        if (quiet.has(r.chatId)) continue;
        let p = {};
        try { p = JSON.parse(r.payload ?? "{}"); } catch { /* a row without its payload: its sender and time only */ }
        // the poll logs a watched group's batch as group-message, its messages with the owner's mentions in them
        const named = r.action === "group-message" && (p.messages ?? []).some((m) => m.mentionsMe?.length);
        if (r.action === "group-message" && !named && !withGroups) continue;
        const toOwner = TO_OWNER.has(r.action) || named, one = r.action === "skipped-manual" || r.action === "dry-run";
        const text = clip(p.message, 180);
        if (!text) continue;
        out.push({
          id: `tm:${r.id}`, at: r.ts, text: `${r.sender ?? p.sender ?? "Someone"}: ${text}`, actor: r.sender ?? p.sender ?? null,
          place: p.chatTopic ?? p.topic ?? (one ? "1:1" : "group chat"), group: `chat:${r.chatId}`, mine: toOwner,
          topic: `teams:${r.chatId}`, topicLabel: p.chatTopic ?? p.topic ?? r.sender ?? "a chat",
          level: r.action === "group-message" && !named ? "low" : "normal",
        });
      }
      return out;
    },
  };
}
