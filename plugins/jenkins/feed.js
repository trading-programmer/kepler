// The live feed's source from Jenkins (the wire plugin reads it, ctx.feed): the builds finished since the last read,
// from the last completed build of every job under the plugin's folders — one request a folder.

// jenkins() → work/jenkins.js; folders() → the plugin's folders; ticketKeys() → async, the ticket-key reader.
export function jenkinsFeed({ jenkins, folders, ticketKeys, network = () => false }) {
  return {
    key: "jenkins", label: "Jenkins", how: "the last build of every job · one request a folder", network,
    read: async (ctx) => {
      const j = await jenkins();
      if (!j.isConfigured()) return [];
      const f = folders();
      ctx.call(Math.max(1, f.length));
      const [builds, keys] = await Promise.all([j.lastBuilds({ folders: f }), ticketKeys()]);
      const from = ctx.since ? Date.parse(ctx.since) - 60_000 : Date.now() - 6 * 3_600_000;
      return builds.filter((b) => Date.parse(b.at) >= from && b.result).map((b) => {
        const name = `${b.job}${b.branch ? ` (${b.branch})` : ""}`, result = String(b.result).toLowerCase();
        return {
          id: `jk:${b.job}:${b.branch ?? ""}:${b.number}`, at: b.at, text: `${name} #${b.number} ${result === "success" ? "passed" : result}`,
          place: b.job, url: b.url, refs: keys(b.branch ?? ""), topic: `jenkins:${b.job}${b.branch ? `/${b.branch}` : ""}`, topicLabel: name, ok: result === "success",
          level: result === "failure" ? "normal" : result === "unstable" ? "normal" : "low",
        };
      });
    },
  };
}
