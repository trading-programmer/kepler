// GitHub: the Actions runs of the watched repositories (red builds that concern the owner, with their cause), the
// workflow tools, the offer to re-run a failed job, and Settings' connection test.

// Choices for Settings and the setup (plugin.json choices: true), read with the saved API URL and token.
export async function choices(key) {
  const github = await import("../../work/github.js");
  if (!github.isConfigured()) throw new Error("Save the access token first");
  if (key === "repos") return github.listAccessibleRepos();
  throw new Error(`no choices for ${key}`);
}

export default async function activate(ctx) {
  const github = await import("../../work/github.js");
  const { default: workTools } = await import("../../assistant/tools/work.js");
  for (const t of workTools) ctx.tool({ ...t, outward: t.name === "triggerGithubWorkflow" });
  ctx.testConnection(() => github.testConnection());

  ctx.task({
    name: "github-sync",
    every: () => Math.max(1, ctx.settings().syncIntervalMinutes) * 60,
    delay: 60,
    requiresWorkNetwork: ctx.settings().requiresWorkNetwork === true,
    run: async () => (await import("../../work/githubSync.js")).runGithubSync(),
  });
  // The live feed (the wire plugin): pull requests, reviews and releases of the watched repositories, and the runs the
  // sync above keeps.
  const { githubFeed, actionsFeed } = await import("./feed.js");
  const ticketKeys = async () => (await import("../../assistant/memoryStore.js")).ticketKeysIn;
  ctx.feed(githubFeed({ github: async () => github, ticketKeys, network: () => ctx.settings().requiresWorkNetwork === true, log: ctx.log }));
  ctx.feed(actionsFeed({ db: await ctx.db(), ticketKeys, syncMinutes: () => ctx.settings().syncIntervalMinutes }));

  // Offers expire unanswered (assistant/colleague.js).
  ctx.task({
    name: "colleague",
    every: 600,
    delay: 150,
    run: async () => {
      const { getConfig } = await import("../../core/config.js");
      if (getConfig().colleague?.enabled !== false) await (await import("../../assistant/colleague.js")).colleagueTick();
    },
  });

  const failuresSince = async (sinceIso, limit) => (await import("../../core/db.js")).readRecentGithubFailures(sinceIso, limit);
  const line = (f) => `${f.repo} · ${f.name} · ${f.branch}: ${String(f.failure_summary ?? "cause not read yet").split("\n")[0].slice(0, 180)}`;

  // The red runs that concern the owner since the last edition, with their cause.
  ctx.briefingSource({
    key: "github",
    title: "GitHub Actions",
    read: async ({ sinceIso }) => {
      const fails = await failuresSince(sinceIso, 10);
      return fails.length ? fails.map((f) => `- ${line(f)}`).join("\n") : null;
    },
  });
}
