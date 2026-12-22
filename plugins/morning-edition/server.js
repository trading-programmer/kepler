// The morning edition: on the configured weekdays, once the configured time has passed, the front page of the owner's
// day and one page per area of their work; the News station's routes.

const PHRASES = {
  en: { back: "Welcome back. What happened since {since} is on one page, in News." },
  de: { back: "Schön, dass du wieder da bist. Was seit dem {since} war, steht auf einer Seite in der Zeitung." },
};

// The pickers (plugin.json choices: "auto"). Desks: the repos the edition follows by folder — a page per repo, or a
// whole folder as one page. Your teams: the teams Jira knows on the board the Jira & Confluence plugin follows, or why
// there are none to pick yet.
export async function choices(key) {
  if (key === "desks") {
    const { followedRepos } = await import("../../assistant/edition.js");
    const folders = new Map();
    for (const r of followedRepos()) {
      if (!folders.has(r.folder)) folders.set(r.folder, []);
      folders.get(r.folder).push(r.name);
    }
    if (!folders.size) return { unavailable: "No repositories found yet: add your code folders in the Workspace step." };
    return [...folders].flatMap(([folder, names]) => [
      ...(names.length > 1 ? [{ value: `${folder}: ${[...names].sort().join(", ")}`, label: `All of ${folder} as one page (${names.length} repositories)`, group: folder, first: true }] : []),
      ...names.map((name) => ({ value: `${name}: ${name}`, label: name, group: folder })),
    ]);
  }
  if (key !== "deskTeams") throw new Error(`morning-edition offers no choices for ${key}`);
  const hint = (unavailable) => ({ unavailable, plugin: "atlassian" });
  const { pluginSummaries } = await import("../../core/plugins.js");
  if (!pluginSummaries().find((p) => p.id === "atlassian")?.enabled) return hint("The teams come from Jira: switch on the Jira & Confluence plugin and connect it.");
  const jira = await import("../../work/jira.js");
  const { atlassianSettings } = await import("../atlassian/connection.js");
  if (!jira.isConfigured()) return hint("The teams come from Jira: the Jira & Confluence plugin is not connected yet (its address and token).");
  if (!jira.projects().length && !String(atlassianSettings().jql ?? "").trim()) return hint("The teams come from Jira: tell the Jira & Confluence plugin which projects to follow.");
  const { listTeams } = await import("../../jira/teamStories.js");
  const teams = await listTeams();
  if (!teams) return hint("The teams come from Jira's team field: name it in the Jira & Confluence plugin (Team field, e.g. Team).");
  return teams.map((t) => ({ value: t.name, label: t.name }));
}

export default async function activate(ctx) {
  const { getConfig } = await import("../../core/config.js");
  ctx.task({
    name: "morning-briefing",
    every: 60,
    delay: 10,
    run: async () => {
      const c = getConfig().morningBriefing ?? {};
      const now = new Date();
      const { publishesOn, awaySince } = await import("../../assistant/edition.js");
      const { generateBriefing, todayBriefingExists, isFallbackBriefing } = await import("../../assistant/briefing.js");
      if (!publishesOn(now) || todayBriefingExists()) return; // a day without an edition flows into the next one's
      const hour = c.hour ?? 8, minute = c.minute ?? 30;
      if (now.getHours() < hour || (now.getHours() === hour && now.getMinutes() < minute)) return;
      if (c.requiresWorkNetwork && !(await (await import("../../background.js")).workNetworkNow())) return;
      const since = awaySince(now);
      const edition = await generateBriefing();
      // Every other edition waits in its station; the one about the whole time away says that it is there.
      if (since && !isFallbackBriefing(edition)) {
        const { phrase } = await import("../../core/i18n.js");
        const day = new Date(since).toLocaleDateString(ctx.identity.locale(), { day: "numeric", month: "long", timeZone: ctx.identity.timezone() });
        await ctx.notify({ text: phrase(PHRASES, "back", { since: day }), severity: "med" });
      }
    },
  });

  ctx.apiRouter((router) => {
    const parseSources = (val) => {
      if (typeof val !== "string") return val;
      try { return JSON.parse(val); } catch { return val; }
    };

    router.get("/briefing/latest", async (req, res) => {
      const { getLatestBriefing } = await import("../../core/db.js");
      const briefing = getLatestBriefing();
      if (!briefing) return res.json({ briefing: null });
      briefing.sources = parseSources(briefing.sources);
      res.json({ briefing });
    });

    // The News station: the newest edition, or a day's (?date=YYYY-MM-DD, local), with the days there are and the paper's
    // masthead; with the newest, whether today's is due but not out (editionPending: "network" | "press") and when the
    // next one comes out.
    router.get("/briefing/edition", async (req, res) => {
      const { readBriefingTimes, getBriefingAt } = await import("../../core/db.js");
      const { editionOf, editionDays, paperInfo, nextEditionAt } = await import("../../assistant/edition.js");
      const { editionPending } = await import("../../assistant/briefing.js");
      const { isWorkNetworkUp } = await import("../../background.js");
      const days = editionDays(readBriefingTimes());
      const day = req.query.date ? days.find((d) => d.date === req.query.date) : days[0];
      if (req.query.date && !day) return res.status(404).json({ error: `no edition on ${req.query.date}` });
      res.json({
        edition: day ? editionOf(getBriefingAt(day.at)) : null,
        days: days.map((d) => d.date),
        paper: paperInfo(),
        pending: req.query.date ? null : editionPending({ networkUp: isWorkNetworkUp }),
        next: req.query.date ? null : nextEditionAt()?.toISOString() ?? null, // when the next one comes out
      });
    });

    // Regenerate: the daily guard must not eat it.
    router.post("/briefing/generate", async (req, res) => {
      try {
        const { generateBriefing } = await import("../../assistant/briefing.js");
        const briefing = await generateBriefing({ force: true });
        briefing.sources = parseSources(briefing.sources);
        res.json({ briefing });
      } catch (e) {
        res.status(500).json({ error: e.message });
      }
    });
  });
}
