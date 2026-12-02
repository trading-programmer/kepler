// The live feed's sources from Jira and Confluence (the wire plugin reads them, ctx.feed): what changed since the last
// read, one request each. Jira: the followed projects' issues updated in the window (the plugin's extra JQL applied),
// their changelog expanded — every status, assignee, sprint, resolution and priority change, and new issues.
// Confluence: the pages and blog posts changed in the followed spaces — never all spaces.

// Minutes from the last read to now, a minute over (the windows overlap; the wire drops what it has); the first read
// the last six hours, never more than a week.
export const windowMinutes = (since, now) => Math.min(7 * 1440, since ? Math.ceil((now - Date.parse(since)) / 60_000) + 1 : 360);
// Jira's search with each issue's changelog takes long on a busy project (measured 2026-12-02 on one with ~75 changes a
// day: 10 minutes 0.4 s, an hour 26 s, six hours 39 s): its window is 15 minutes at first and never more than 30 —
// what lies before is the morning edition's.
export const JIRA_FIRST_MINUTES = 15, JIRA_MAX_MINUTES = 30;
const jiraMinutes = (since, now) => (since ? Math.min(JIRA_MAX_MINUTES, windowMinutes(since, now)) : JIRA_FIRST_MINUTES);
const quote = (s) => `"${String(s).replace(/["\\]/g, "")}"`;
const list = (v) => (Array.isArray(v) ? v : String(v ?? "").split(",")).map((s) => String(s).trim()).filter(Boolean);

// The changes worth a line, by the changelog's field name: (key, change, summary) → text, or null.
const CHANGES = {
  status: (k, c, s) => `${k} → ${c.toString}: ${s}`,
  assignee: (k, c, s) => (c.toString ? `${k} assigned to ${c.toString}: ${s}` : `${k} unassigned: ${s}`),
  resolution: (k, c, s) => (c.toString ? `${k} resolved as ${c.toString}: ${s}` : null),
  sprint: (k, c, s) => `${k} ${c.toString ? `moved to ${c.toString}` : "back in the backlog"}: ${s}`,
  priority: (k, c, s) => `${k} priority ${c.toString}: ${s}`,
};
const urgent = (name) => /blocker|highest|critical/i.test(String(name ?? ""));

// jira() → work/jira.js; isOwner(name); settings() → the atlassian plugin's settings; network() → whether it needs the
// work network.
export function jiraFeed({ jira, isOwner, settings, network = () => false, now = () => Date.now() }) {
  return {
    key: "jira", label: "Jira", how: "the followed projects' changes · one request a read", network,
    read: async (ctx) => {
      const j = await jira();
      if (!j.isConfigured() || !j.projects().length) return [];
      const t = now(), mins = jiraMinutes(ctx.since, t), from = t - mins * 60_000;
      const extra = String(settings().jql ?? "").trim();
      const jql = `project in (${j.projects().map(quote).join(", ")})${extra ? ` AND (${extra})` : ""} AND updated >= "-${mins}m" ORDER BY updated DESC`;
      ctx.call();
      const { issues } = await j.searchPage(jql, { fields: ["summary", "status", "assignee", "reporter", "priority", "created", "updated", "issuetype"], expand: ["changelog"], maxResults: 50, timeoutMs: 60_000 });
      const items = [];
      for (const is of issues) {
        const f = is.fields ?? {}, key = is.key, summary = f.summary ?? "", url = `${j.baseUrl()}/browse/${key}`;
        const assignee = f.assignee?.displayName ?? null, mine = !!assignee && isOwner(assignee);
        const level = urgent(f.priority?.name) ? "high" : "normal";
        const topic = { topic: `jira:${key}`, topicLabel: `${key} ${summary}`.slice(0, 120) };
        if (f.created && Date.parse(f.created) >= from) {
          items.push({ id: `jira:${key}:created`, at: f.created, text: `${key} created: ${summary}`, actor: f.reporter?.displayName ?? null, place: f.issuetype?.name ?? null, url, refs: [key], mine, level, ...topic });
        }
        for (const h of is.changelog?.histories ?? []) {
          if (Date.parse(h.created) < from) continue;
          for (const c of h.items ?? []) {
            const text = CHANGES[String(c.field ?? "").toLowerCase()]?.(key, c, summary);
            if (!text) continue;
            items.push({
              id: `jira:${key}:${h.id}:${c.field}`, at: h.created, text, actor: h.author?.displayName ?? null, place: f.issuetype?.name ?? null, url, refs: [key], ...topic,
              mine: mine || (c.field?.toLowerCase() === "assignee" && !!c.toString && isOwner(c.toString)),
              level: /block/i.test(c.toString ?? "") || (c.field?.toLowerCase() === "priority" && urgent(c.toString)) ? "high" : String(c.field).toLowerCase() === "sprint" ? "low" : level,
            });
          }
        }
      }
      return items;
    },
  };
}

// The spaces the feed follows: the Wire plugin's own list (its setting Confluence spaces), else this plugin's default
// space, else none.
export const followedSpaces = (wireSpaces, defaultSpace) => (list(wireSpaces).length ? list(wireSpaces) : list(defaultSpace));

// confluence() → work/confluence.js; spaces() → the spaces to follow; ticketKeys() → async, the ticket-key reader
// (assistant/memoryStore.js).
export function confluenceFeed({ confluence, spaces: spacesOf, ticketKeys, network = () => false, now = () => Date.now() }) {
  return {
    key: "confluence", label: "Confluence", how: "the followed spaces' changed pages · one request a read", network,
    read: async (ctx) => {
      const c = await confluence();
      const spaces = spacesOf();
      if (!c.isConfigured() || !spaces.length) return [];
      // CQL's relative dates go by the hour here: a window rounded up (the wire drops what it has already).
      const hours = Math.ceil(windowMinutes(ctx.since, now()) / 60);
      ctx.call();
      const pages = await c.searchPages(`type in (page, blogpost) AND space in (${spaces.map(quote).join(", ")}) AND lastmodified >= now("-${hours}h") ORDER BY lastmodified DESC`, { limit: 30, space: null });
      const keys = await ticketKeys();
      return pages.filter((p) => p.lastModified).map((p) => ({
        id: `cf:${p.id}:${p.version ?? p.lastModified}`, at: p.lastModified, text: `${p.title} ${p.version === 1 ? "created" : "updated"}`,
        actor: p.by ?? null, place: p.spaceKey ?? null, url: p.url, refs: keys(p.title ?? ""), level: "low", topic: `confluence:${p.id}`, topicLabel: p.title,
      }));
    },
  };
}
