// Jira & Confluence: the owner's sprint, the stories of the teams on the board (their facts for the knowledge net, their
// pages in the morning edition), Jira and Confluence as research sources, and the connection test.

import { atlassianSettings } from "./connection.js";

export default async function activate(ctx) {
  const { getConfig } = await import("../../core/config.js");
  const jira = () => import("../../work/jira.js");
  const confluence = () => import("../../work/confluence.js");
  const net = atlassianSettings().requiresWorkNetwork === true;

  ctx.task({
    name: "jira-sync",
    every: () => getConfig().jiraSync?.intervalSeconds ?? 43200,
    delay: getConfig().jiraSync?.initialDelaySeconds ?? 60,
    requiresWorkNetwork: net,
    run: async () => { if ((await jira()).isConfigured()) await (await import("../../jira/jiraSync.js")).syncJiraSprint(); },
  });
  ctx.task({
    name: "team-stories",
    every: 3600,
    delay: 150,
    requiresWorkNetwork: net,
    run: async () => { if ((await jira()).isConfigured()) await (await import("../../jira/teamStories.js")).syncTeamStories(); },
  });
  ctx.task({
    name: "jira-knowledge",
    every: 120,
    delay: 240,
    requiresClaude: true,
    run: async () => (await import("../../assistant/jiraKnowledge.js")).keepJiraKnowledge(),
  });

  // Research: the projects' issues and the default space's pages (all spaces when none is set) naming the terms. A
  // product not set up says so (research shows the source as unavailable).
  const quoted = (terms) => terms.join(" ").replace(/["\\]/g, "");
  const unavailable = (why) => Object.assign(new Error(why), { unavailable: true });
  ctx.researchSource({
    key: "jira",
    label: "Jira",
    search: async (q, terms) => {
      const j = await jira();
      if (!j.isConfigured()) throw unavailable("Jira is not set up");
      const scope = j.projects().length ? `project in (${j.projects().map((p) => `"${p}"`).join(", ")}) AND ` : "";
      const { issues } = await j.searchIssues(`${scope}text ~ "${quoted(terms)}" ORDER BY updated DESC`, { maxResults: 8 });
      return issues.map((i) => ({ title: `${i.key} ${i.summary}`, meta: [i.status, i.assignee, i.updated?.slice(0, 10)].filter(Boolean).join(" · "), url: i.url, status: i.status }));
    },
  });
  ctx.researchSource({
    key: "confluence",
    label: "Confluence",
    search: async (q, terms) => {
      const c = await confluence();
      if (!c.isConfigured()) throw unavailable("Confluence is not set up");
      const text = quoted(terms);
      const pages = await c.searchPages(`type = page AND (title ~ "${text}" OR text ~ "${text}") ORDER BY lastmodified DESC`, { limit: 8 });
      return pages.map((p) => ({ title: p.title, meta: [p.spaceKey, p.lastModified?.slice(0, 10)].filter(Boolean).join(" · "), url: p.url }));
    },
  });

  // The front page's sprint topics: per epic, how many tickets and which are in progress or review.
  ctx.briefingSource({
    key: "sprint",
    title: "Sprint topics (info only)",
    read: async () => {
      const { readJiraTickets } = await import("../../core/db.js");
      const byEpic = new Map();
      for (const t of readJiraTickets({ inSprintOnly: true })) {
        const epic = t.epicName ?? t.epicKey ?? "(no epic)";
        if (!byEpic.has(epic)) byEpic.set(epic, []);
        byEpic.get(epic).push(t);
      }
      return [...byEpic].map(([epic, list]) => {
        const moving = list.filter((t) => /progress|review/i.test(t.status ?? ""));
        return [`### ${epic} (${list.length} tickets, ${moving.length} in progress)`,
          ...moving.slice(0, 6).map((t) => `- [${t.key}] ${t.title} — ${t.status}${t.assignee ? ` (${t.assignee})` : ""}`)].join("\n");
      }).join("\n") || null;
    },
  });

  // The live feed (the wire plugin): the followed projects' issue changes and the followed spaces' page changes.
  // The spaces it follows are the Wire plugin's setting (Confluence spaces), else this plugin's default space.
  const { jiraFeed, confluenceFeed, followedSpaces } = await import("./feed.js");
  const { pluginConfig } = await import("../../core/plugins.js");
  const ticketKeys = async () => (await import("../../assistant/memoryStore.js")).ticketKeysIn;
  ctx.feed(jiraFeed({ jira, isOwner: ctx.identity.isOwner, settings: atlassianSettings, network: () => atlassianSettings().requiresWorkNetwork === true }));
  ctx.feed(confluenceFeed({
    confluence, ticketKeys, network: () => atlassianSettings().requiresWorkNetwork === true,
    spaces: () => followedSpaces(pluginConfig("wire").confluenceSpaces, atlassianSettings().confluenceSpace),
  }));

  ctx.testConnection(async () => {
    const j = await jira(), c = await confluence();
    if (!j.isConfigured()) return { ok: false, detail: "Set the Jira address, JIRA_TOKEN and, on Jira Cloud, the account e-mail." };
    const me = await j.myself();
    const parts = [`Jira: signed in as ${me.displayName ?? me.name ?? me.emailAddress ?? "?"}`];
    if (c.isConfigured()) {
      const u = await c.currentUser();
      parts.push(`Confluence: signed in as ${u.displayName ?? u.username ?? u.publicName ?? "?"}`);
    } else {
      parts.push("Confluence: not set up");
    }
    return { ok: true, detail: parts.join(" · ") };
  });
}
