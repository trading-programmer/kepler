// assistant/tools/work.js — GitHub Actions, registered by the github plugin. Jira, Confluence and Jenkins are the
// shared MCP servers' tools (mcp/hub/).

import { z } from "zod";
import { isConfigured as isGithubConfigured, listWorkflowRuns, getRunLogs, dispatchWorkflow, rerunRun, rerunFailedJobs } from "../../work/github.js";

const REPO = "a watched repository: its name (e.g. 'web-app') or owner/name";

export default [
  {
    name: 'getGithubWorkflows',
    description: "GitHub Actions runs of the watched repositories. With repo: its latest runs (status, conclusion, branch, actor, runId). Without repo: the recent failures that concern the owner across all watched repositories, with the cause already read from the log.",
    schema: {
      repo: z.string().optional().describe(`${REPO}; omit for the relevant failures across all of them`),
      status: z.string().optional().describe("filter, e.g. 'failure', 'in_progress', 'success'"),
    },
    jsonSchema: {
      repo: { type: 'string', description: REPO },
      status: { type: 'string', description: "failure | in_progress | success" },
    },
    required: [],
    handler: async ({ repo, status }) => {
      if (repo) {
        const runs = await listWorkflowRuns(repo, { perPage: 12, status });
        if (!runs.length) return `No runs for ${repo}${status ? ` with status ${status}` : ''}.`;
        return runs.map(r => `- ${r.createdAt.slice(5, 16).replace('T', ' ')} ${r.name} · ${r.conclusion ?? r.status} · ${r.branch} · ${r.actor ?? '?'} · runId ${r.id}${r.attempt > 1 ? ` (attempt ${r.attempt})` : ''}`).join('\n');
      }
      const { readRecentGithubFailures } = await import('../../core/db.js');
      const fails = readRecentGithubFailures(new Date(Date.now() - 48 * 3600_000).toISOString(), 12);
      if (!fails.length) return 'No relevant failed runs in the last 48h.';
      return fails.map(f => `- ${f.updated_at.slice(5, 16).replace('T', ' ')} ${f.repo} · ${f.name} · ${f.branch} · runId ${f.run_id}\n  cause: ${String(f.failure_summary ?? '(not read yet)').replace(/\n/g, ' / ').slice(0, 300)}`).join('\n');
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => isGithubConfigured(),
  },
  {
    name: 'getGithubRunLogs',
    description: "Read the logs of a GitHub Actions run: for each failed job the failing step, the ##[error] lines and the log tail. Use this to find out WHY a run failed before offering a re-run.",
    schema: {
      repo: z.string().describe(REPO),
      runId: z.number().describe('the runId from getGithubWorkflows'),
    },
    jsonSchema: { repo: { type: 'string', description: REPO }, runId: { type: 'number' } },
    required: ['repo', 'runId'],
    handler: async ({ repo, runId }) => {
      const jobs = await getRunLogs(repo, runId, { tailLines: 60 });
      return jobs.map(j => `## ${j.job} (${j.conclusion})${j.failedStep ? ` — failed step: ${j.failedStep}` : ''}\n${j.errors.length ? 'Errors:\n' + j.errors.map(e => '  ' + e).join('\n') + '\n' : ''}Tail:\n${j.tail.slice(-3500)}`).join('\n\n');
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => isGithubConfigured(),
  },
  {
    name: 'triggerGithubWorkflow',
    description: "Re-run a GitHub Actions run (mode 'rerun_failed' = only failed jobs, 'rerun' = the whole run) or dispatch a workflow (mode 'dispatch', needs the workflow file; ref defaults to the default branch). CONFIRMATION GATE: first call WITHOUT confirmed to get the exact action description, tell the owner what will happen, and only call again with confirmed=true after the owner explicitly said yes in this conversation. Deploy/release workflows deploy again — say so plainly when asking.",
    schema: {
      repo: z.string().describe(REPO),
      mode: z.enum(['rerun_failed', 'rerun', 'dispatch']).optional(),
      runId: z.number().optional(),
      workflow: z.string().optional().describe("workflow file for dispatch, e.g. 'build-test.yml'"),
      ref: z.string().optional().describe("branch or tag for dispatch; default: the repository's default branch"),
      confirmed: z.boolean().optional().describe('true ONLY after the owner explicitly confirmed'),
    },
    jsonSchema: {
      repo: { type: 'string', description: REPO }, mode: { type: 'string', enum: ['rerun_failed', 'rerun', 'dispatch'] },
      runId: { type: 'number' }, workflow: { type: 'string' }, ref: { type: 'string' }, confirmed: { type: 'boolean' },
    },
    required: ['repo'],
    handler: async ({ repo, mode = 'rerun_failed', runId, workflow, ref, confirmed }) => {
      const what = mode === 'dispatch'
        ? `dispatch workflow "${workflow}" on ${repo}@${ref || 'its default branch'}`
        : `${mode === 'rerun' ? 're-run the WHOLE run' : 're-run the failed jobs of run'} ${runId} on ${repo}`;
      if (mode === 'dispatch' && !workflow) return 'Dispatch needs a workflow file.';
      if (mode !== 'dispatch' && !runId) return 'A re-run needs a runId.';
      if (!confirmed) return `CONFIRMATION REQUIRED — this would ${what}. Ask the owner; call again with confirmed=true only after their explicit yes.`;
      if (mode === 'dispatch') await dispatchWorkflow(repo, workflow, ref);
      else if (mode === 'rerun') await rerunRun(repo, runId);
      else await rerunFailedJobs(repo, runId);
      return `Done: ${what}.`;
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => isGithubConfigured(),
  },
];
