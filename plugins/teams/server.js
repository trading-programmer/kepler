// Microsoft Teams: the 1:1 and group chat poll (auto-replies where the owner allows them), the Teams station's routes,
// the chat tools, the daily contact digests, the persona's adaptation from draft corrections, and the embeddings of
// what was said (searchTeamsHistory).

export default async function activate(ctx) {
  const { getConfig } = await import("../../core/config.js");
  const { insertAudit, mutedChatIds } = await import("../../core/db.js");

  // Audit actions that hint a 1:1 landed (the assistant replied, was beaten to it, or skipped): worth a proactive
  // check. The owner's own replies read back from the poll and fatal-error signals don't count.
  const PROACTIVE_TEAMS_ACTIONS = new Set(["sent", "empty", "skipped-owner-replied", "manual-reply", "dry-run"]);
  async function auditLog(entry) {
    console.log(`[audit] ${entry.action}${entry.reason ? ` (${entry.reason})` : ""}${entry.sender ? ` — ${entry.sender}` : ""}${entry.messageCount ? `, ${entry.messageCount} message(s)` : ""}`);
    insertAudit(entry);
    // A muted chat wakes nothing (the orbit's Teams station).
    if (PROACTIVE_TEAMS_ACTIONS.has(entry.action) && !entry.backfill && !mutedChatIds().has(entry.chatId)) {
      const { requestProactiveCheck } = await import("../../assistant/proactiveTriggers.js");
      requestProactiveCheck({ source: "teams" });
    }
  }
  const sendTeamsMessage = async (...a) => (await import("../../teams/teams.js")).sendTeamsMessage(...a);

  const { default: createTeamsTabRouter } = await import("../../api/teamsTab.js");
  ctx.apiRouter((router) => router.use(createTeamsTabRouter({ auditLog, sendTeamsMessage })));

  const { default: teamsTools } = await import("../../assistant/tools/teams.js");
  for (const t of teamsTools) ctx.tool({ ...t, outward: t.name === "sendTeamsMessage" });

  // The live feed (the wire plugin): the messages to the owner and, while its setting (Teams group chats) allows, the
  // watched group chats'.
  const { teamsFeed } = await import("./feed.js");
  const { pluginConfig } = await import("../../core/plugins.js");
  ctx.feed(teamsFeed({ db: await ctx.db(), muted: mutedChatIds, groups: () => pluginConfig("wire").teamsGroups !== false }));

  // How to answer questions about Teams on the owner's own channels (a colleague's turn has none of these tools).
  ctx.chatContext(({ owner }) => {
    if (!owner) return null;
    const name = ctx.identity.ownerFirstName();
    return `Teams questions:
- Status ("what's the latest on…?", "where are we with…?"): call searchTeamsHistory first with a targeted query (person name + topic keywords), reconstruct who said what and when, and answer with (1) a brief timeline of the key messages, (2) the last known status or decision, (3) open action items. Several searches are fine (by person, then by topic); if the results are sparse, say so — never invent history.
- A chat by name ("what's going on in the release chat?", "which group chats do I have?"): you read ${name}'s Teams chats live through their account — every group, 1:1 and meeting chat; never claim you have no access. readTeamsChat with the chat's name returns its latest messages; listTeamsChats lists the chats. Prefer these over searchTeamsHistory when a chat is named: the indexed history only holds what ${ctx.identity.assistantName()} has seen.
- A person ("last message from X", "what did X say about Y?"): use searchTeamsHistory's author parameter with the person's first name or part of the display name (a sender's own name is almost never in their text). "Last message from X": author only, no query; "what did X say about Y": author X and query Y.`;
  });

  // Signed in, and Graph answers. Never starts a sign-in: that is the poll's, and the orbit shows its code.
  ctx.testConnection(async () => {
    if (!ctx.secret("CLIENT_ID")) return { ok: false, detail: "CLIENT_ID is not set" };
    const { getToken, pendingLogin } = await import("../../core/auth.js");
    const login = pendingLogin();
    if (login) return { ok: false, detail: `waiting for the sign-in: enter ${login.code} at ${login.url}` };
    try {
      await getToken({ interactive: false });
      const { listRecentChats } = await import("../../teams/teams.js");
      const chats = await listRecentChats(1);
      return { ok: true, detail: `signed in; ${chats.length} recent chats readable` };
    } catch (e) {
      return { ok: false, detail: e.response?.data?.error?.message ?? e.message };
    }
  });

  const cfg = getConfig();
  ctx.task({
    name: "teams-poll",
    every: () => cfg.scanTeamsMessages?.intervalSeconds ?? 30,
    delay: cfg.scanTeamsMessages?.initialDelaySeconds ?? 0,
    requiresWorkNetwork: !!cfg.scanTeamsMessages?.requiresWorkNetwork,
    run: async () => (await import("../../teams/teams.js")).pollAllTeams({ cfg, auditLog, sendTeamsMessage }),
  });

  // The day before's digest per contact, once the configured hour has passed; three tries a day at most.
  ctx.task({
    name: "contact-digests",
    every: 60,
    delay: 120,
    requiresClaude: true,
    run: async () => {
      const c = getConfig().contactDigests;
      if (!c?.enabled) return;
      const now = new Date();
      if (now.getHours() < (c.runAfterHour ?? 9)) return;
      const { digestsExistForDate } = await import("../../core/db.js");
      const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
      if (digestsExistForDate(yesterday)) return;
      const { attemptDaily } = await import("../../background.js");
      await attemptDaily("contactDigests", async () => {
        const { generateAllDigests } = await import("../../assistant/contactDigest.js");
        const r = await generateAllDigests(yesterday);
        ctx.log.info(`contact digests for ${yesterday}: ${r.generated} generated, ${r.skipped} skipped`);
      });
    },
  });

  // The persona learns from how the owner corrected the drafts: once a day when due (core/daily.js). Its first run was
  // 24 h after each start, and no start lived that long (2026-12-01: the longest uptime 23.5 h, no change ever made).
  ctx.task({
    name: "persona-adapt",
    every: 600,
    delay: 600,
    requiresClaude: true,
    run: async () => {
      if (getConfig().personaAdapt?.enabled === false) return;
      const { runDaily } = await import("../../core/daily.js");
      await runDaily("personaAdapt", async () => { await (await import("../../assistant/personaAdapt.js")).runPersonaAdaptation(); });
    },
  });

  // What was said in Teams, embedded for searchTeamsHistory.
  ctx.task({
    name: "teams-embeddings",
    every: () => getConfig().maintenance?.embeddingsIntervalSeconds ?? 60,
    delay: 60,
    run: async () => {
      const { runTeamsEmbeddingsSync } = await import("../../assistant/teamsEmbeddingsSync.js");
      const r = await runTeamsEmbeddingsSync({ feedLimit: 500 });
      if (r.ok > 0 || r.failed > 0) ctx.log.info(`embeddings ok=${r.ok} dup=${r.dup} failed=${r.failed}`);
    },
  });
}
