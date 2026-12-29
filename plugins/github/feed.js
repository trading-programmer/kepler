// The live feed's sources from GitHub (the wire plugin reads them, ctx.feed). Pull requests — opened, ready, merged,
// closed, approved, changes requested — and releases of the watched repositories, from each one's events asked with the
// last ETag (unchanged: a 304 that costs nothing against the rate limit). Pushes are left to the git source (Kepler's
// own sync). And the Actions runs the github-sync task already keeps (no request): a failure, or a run that concerns the
// owner; a muted workflow never.
import { pipelineSql } from "../../core/pipelines.js";

const VERBS = { opened: "opened", reopened: "reopened", ready_for_review: "ready for review" };
// At most this many repositories asked at once.
const AT_ONCE = 4;
async function eachLimited(list, n, fn) {
  const queue = [...list];
  await Promise.all(Array.from({ length: Math.min(n, queue.length) }, async () => { while (queue.length) await fn(queue.shift()); }));
}

// One event as a feed item, or null. login: the owner's GitHub login; keys(text) → ticket keys.
export function eventItem(repo, e, login, keys) {
  const p = e.payload ?? {}, pr = p.pull_request, actor = e.actor?.login ?? null;
  const prRefs = (x) => [`pr:${repo}#${x.number}`, ...new Set(keys(`${x.title} ${x.head?.ref ?? ""}`))];
  if (e.type === "PullRequestEvent" && pr) {
    const verb = p.action === "closed" ? (pr.merged ? "merged" : "closed") : VERBS[p.action];
    if (!verb) return null;
    const mine = pr.user?.login === login || (pr.requested_reviewers ?? []).some((r) => r.login === login);
    return {
      id: `gh:${e.id}`, at: e.created_at, text: `${repo}#${pr.number} ${verb}: ${pr.title}`, actor, place: repo, url: pr.html_url,
      refs: prRefs(pr), mine, level: "normal",
    };
  }
  if (e.type === "PullRequestReviewEvent" && pr && ["approved", "changes_requested"].includes(p.review?.state)) {
    const changes = p.review.state === "changes_requested", mine = pr.user?.login === login;
    return {
      id: `gh:${e.id}`, at: e.created_at, text: `${repo}#${pr.number} ${changes ? "changes requested" : "approved"} by ${actor}: ${pr.title}`,
      actor, place: repo, url: p.review.html_url ?? pr.html_url, refs: prRefs(pr),
      mine, level: changes && mine ? "high" : "normal",
    };
  }
  if (e.type === "ReleaseEvent" && p.action === "published" && p.release) {
    return { id: `gh:${e.id}`, at: e.created_at, text: `${repo} released ${p.release.tag_name}${p.release.name && p.release.name !== p.release.tag_name ? `: ${p.release.name}` : ""}`, actor, place: repo, url: p.release.html_url, refs: [], level: "normal" };
  }
  return null;
}

// github() → work/github.js; ticketKeys() → async, the ticket-key reader; network() → whether it needs the work network.
export function githubFeed({ github, ticketKeys, network = () => false, log = console }) {
  return {
    key: "github", label: "GitHub", how: "pull requests, reviews, releases · events with ETag", network,
    read: async (ctx) => {
      const g = await github();
      if (!g.isConfigured()) return [];
      const [repos, login, keys] = await Promise.all([g.watchedRepos(), g.getMyLogin().catch(() => null), ticketKeys()]);
      ctx.state.etags ??= {};
      // GitHub lists an event 30 s to hours after it happened: an event of the last six hours still comes after the last
      // read (the wire skips the ids it has, and keeps them at least a day)
      const from = (ctx.since ? Date.parse(ctx.since) : Date.now()) - 6 * 3_600_000;
      const items = [];
      let limited = null;
      await eachLimited(repos, AT_ONCE, async (repo) => {
        if (limited) return;
        try {
          const r = await g.repoEvents(repo, ctx.state.etags[repo] ?? null);
          if (r.notModified) { ctx.free(); return; }
          ctx.call();
          ctx.state.etags[repo] = r.etag;
          for (const e of r.events) if (Date.parse(e.created_at) >= from) { const it = eventItem(repo, e, login, keys); if (it) items.push(it); }
        } catch (e) {
          if (e.status === 429) { limited = e; return; }
          ctx.call();
          log.warn(`[wire] github ${repo}: ${e.message}`); // one repository gone or refused: the others go on
        }
      });
      if (limited) throw limited;
      return items;
    },
  };
}

// db: Kepler's database (github_runs, github_mute). Runs completed since the last read: a failure, or one that concerns
// the owner (their own, or on a shared branch: the github-sync's relevant). syncMinutes() → the sync's interval: a run
// is dated by GitHub but written up to one interval later, so the read looks back that far (the wire skips known ids).
export function actionsFeed({ db, ticketKeys, syncMinutes }) {
  const runs = db.prepare(`SELECT * FROM github_runs r WHERE r.status = 'completed' AND r.updated_at > ?
    AND (r.conclusion = 'failure' OR r.relevant = 1)
    AND NOT EXISTS (SELECT 1 FROM github_mute m WHERE m.repo = r.repo AND m.workflow = ${pipelineSql("r.name")}) ORDER BY r.updated_at LIMIT 300`);
  return {
    key: "actions", label: "GitHub Actions", how: "the github plugin's own sync · no extra call",
    read: async (ctx) => {
      const keys = await ticketKeys();
      const from = ctx.since ? new Date(Date.parse(ctx.since) - (Math.max(1, syncMinutes()) + 1) * 60_000) : new Date(Date.now() - 6 * 3_600_000);
      return runs.all(from.toISOString()).map((r) => {
        const failed = r.conclusion === "failure";
        return {
          id: `run:${r.repo}:${r.run_id}:${r.attempt ?? 1}`, at: r.updated_at, text: `${r.repo} · ${r.name} ${failed ? "failed" : r.conclusion === "success" ? "passed" : r.conclusion} on ${r.branch}`,
          actor: r.actor ?? null, place: r.repo, url: r.url ?? null, refs: keys(r.branch ?? ""), mine: r.relevant === 1,
          topic: `actions:${r.repo}:${r.name}`, topicLabel: `${r.repo} · ${r.name}`, ok: r.conclusion === "success",
          level: failed ? (r.relevant === 1 ? "high" : "normal") : "low",
        };
      });
    },
  };
}
