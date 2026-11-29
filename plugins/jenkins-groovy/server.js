// Jenkins Groovy: the script console (work/jenkins.js runGroovy) for other plugins (they check isPluginActive first) and,
// with its tools switched on, for Claude sessions (mcp/hub/groovy.mjs, run by assistant/mcpHub.js). Here only Settings'
// connection test: a one-line script, so a missing administrator right shows before anything needs it.

export default async function activate(ctx) {
  const jenkins = await import("../../work/jenkins.js");
  ctx.testConnection(async () => {
    if (!jenkins.isConfigured()) return { ok: false, detail: "Set up the Jenkins plugin first (its URL, user and API token)." };
    try {
      const out = await jenkins.runGroovy("println 'kepler-groovy-ok'");
      return out.includes("kepler-groovy-ok") ? { ok: true, detail: "The script console runs scripts for this user." } : { ok: false, detail: `Unexpected answer: ${out.trim().slice(0, 200)}` };
    } catch (e) {
      return { ok: false, detail: e.status === 401 || e.status === 403 ? `Jenkins refused the script console (HTTP ${e.status}): the user needs Overall/Administer` : e.message };
    }
  });
}
