// work/githubSync.js — polls the watched repositories' GitHub Actions runs into github_runs, flags the failures that
// concern the owner, reads their cause from the failed job's log, and wakes the proactive check, so the assistant can
// mention it — and offer the re-run — like a colleague would.

import { upsertGithubRuns, readUnnotifiedGithubFailures, markGithubRunNotified, noteGithubRunNoMachine } from "../core/db.js";
import { listWorkflowRuns, getMyLogin, isRelevantRun, neverRan, summarizeFailure, watchedRepos, isConfigured } from "./github.js";
import { settings } from "../plugins/github/settings.js";

export async function runGithubSync() {
  if (!isConfigured()) return { skipped: "not configured" };
  const me = await getMyLogin();
  let runs = 0;
  for (const repo of await watchedRepos()) {
    try {
      const list = await listWorkflowRuns(repo, { perPage: 25 });
      upsertGithubRuns(list.map((r) => ({ ...r, relevant: isRelevantRun(r, me) })));
      runs += list.length;
    } catch (e) {
      console.warn(`[github] ${repo}: ${e.response?.status ?? ""} ${e.message}`);
    }
  }

  // Relevant red runs not yet read, of the last 24 h (the machine may have been off overnight, and the morning edition
  // wants the cause of last night's failure too): the cause read for all of them, but only a fresh one (6 h) wakes the
  // proactive check — a colleague mentions what just broke, not yesterday's news.
  const pending = readUnnotifiedGithubFailures(new Date(Date.now() - 24 * 3600_000).toISOString());
  const freshCutoff = new Date(Date.now() - 6 * 3600_000).toISOString();
  let fresh = 0;
  for (const f of pending) {
    let summary = null;
    try {
      if (await neverRan(f.repo, f.run_id)) { noteGithubRunNoMachine(f.repo, f.run_id); continue; } // nothing is broken
      summary = await summarizeFailure(f.repo, f.run_id);
    } catch (e) { summary = `(cause unavailable: ${e.message})`; }
    markGithubRunNotified(f.repo, f.run_id, summary);
    if (f.updated_at >= freshCutoff) fresh++;
  }
  if (fresh && settings().wakeOnFailure !== false) {
    const { requestProactiveCheck } = await import("../assistant/proactiveTriggers.js");
    requestProactiveCheck({ source: "github" });
  }
  if (pending.length) console.log(`[github] ${pending.length} relevant failure(s) read, ${fresh} fresh: ${pending.map((f) => `${f.repo}#${f.run_id}`).join(", ")}`);
  return { runs, processed: pending.length, newFailures: fresh };
}
