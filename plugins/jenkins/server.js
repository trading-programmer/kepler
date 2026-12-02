// Jenkins: failed builds of the watched pipelines read for their cause (work/jenkinsAnalyzer.js), the morning edition's
// pipeline line, and Settings' connection test. The tools for Claude sessions are the shared MCP server's
// (mcp/hub/jenkins.mjs, run by assistant/mcpHub.js while this plugin is active and its MCP port is set).

// Choices for Settings and the setup (plugin.json choices: true), read with the saved URL, user and token.
export async function choices(key) {
  const jenkins = await import("../../work/jenkins.js");
  if (!jenkins.isConfigured()) throw new Error("Save the Jenkins URL, user and API token first");
  if (key === "folders") return jenkins.listFolders();
  if (key === "analysedPipelines") {
    const { names, branches } = await jenkins.listPipelinesAndBranches();
    return [
      ...branches.map((b) => ({ value: b, label: b, group: "Branches" })),
      ...names.map((n) => ({ value: n, label: n, group: "Pipelines" })),
    ];
  }
  throw new Error(`no choices for ${key}`);
}

export default async function activate(ctx) {
  const jenkins = await import("../../work/jenkins.js");
  ctx.testConnection(() => jenkins.testConnection());

  ctx.task({
    name: "jenkins-analysis",
    every: () => Math.max(5, ctx.settings().analysisIntervalMinutes) * 60,
    delay: 300,
    requiresWorkNetwork: ctx.settings().requiresWorkNetwork === true,
    requiresClaude: true,
    run: async () => {
      if (!ctx.settings().analysis || !jenkins.isConfigured()) return;
      await (await import("../../work/jenkinsAnalyzer.js")).analyzeJenkinsFailures();
    },
  });

  // The live feed (the wire plugin): the builds finished since its last read.
  const { jenkinsFeed } = await import("./feed.js");
  ctx.feed(jenkinsFeed({
    jenkins: async () => jenkins, folders: () => ctx.settings().folders ?? [],
    ticketKeys: async () => (await import("../../assistant/memoryStore.js")).ticketKeysIn,
    network: () => ctx.settings().requiresWorkNetwork === true,
  }));

  // The red pipelines with the cause the analysis found, for the morning edition.
  ctx.briefingSource({
    key: "jenkins",
    title: "Jenkins",
    read: async () => {
      if (!jenkins.isConfigured()) return null;
      const red = (await jenkins.fetchAllPipelines()).filter((p) => p.status === "failed" || p.status === "unstable");
      if (!red.length) return "Every watched pipeline is green.";
      const { getJenkinsAnalysis } = await import("../../core/db.js");
      return red.map((p) => {
        const a = p.buildNumber ? getJenkinsAnalysis(p.folder, p.name, p.buildNumber) : null;
        const name = `${p.folder ? `${p.folder} / ` : ""}${p.name}${p.branch ? ` @ ${decodeURIComponent(p.branch)}` : ""}`;
        return `- ${name} #${p.buildNumber ?? "-"} ${p.status}${a ? `: ${a.rootCause}` : ""}`;
      }).join("\n");
    },
  });
}
