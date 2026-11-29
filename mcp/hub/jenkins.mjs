// kepler-jenkins: the owner's Jenkins (the jenkins plugin's settings and token), over work/jenkins.js.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import * as jenkins from "../../work/jenkins.js";
import { toolbox } from "./shared/tools.mjs";

const FIRST = { failed: 0, unstable: 1, running: 2 };

function age(ts) {
  if (!ts) return "never built";
  const min = Math.round((Date.now() - ts) / 60_000);
  return min < 60 ? `${min} min ago` : min < 2880 ? `${Math.round(min / 60)} h ago` : `${Math.round(min / 1440)} d ago`;
}

// One line a pipeline, the failing ones first, each with the path jenkins_console takes — not ten fields of JSON a
// pipeline (90 of them: ~35k chars).
function pipelineLines(all) {
  const sorted = [...all].sort((a, b) => (FIRST[a.status] ?? 3) - (FIRST[b.status] ?? 3));
  const counts = {};
  for (const p of sorted) counts[p.status] = (counts[p.status] ?? 0) + 1;
  const line = (p) => [
    `[${p.status.toUpperCase()}] ${p.folder} / ${p.name}${p.branch ? ` @ ${decodeURIComponent(p.branch)}` : ""} #${p.buildNumber ?? "-"}`,
    age(p.timestamp),
    p.url ? jenkins.jobPathOfUrl(p.url) : "",
  ].join(" · ");
  return [`${all.length} pipelines: ${Object.entries(counts).map(([s, n]) => `${n} ${s}`).join(", ")}. The path at a line's end is its job for jenkins_console.`, ...sorted.map(line)].join("\n");
}

export function build({ readOnly = false } = {}) {
  const server = new McpServer({ name: "kepler-jenkins", version: "1.0.0" });
  const tools = toolbox(server, { readOnly });

  tools.read("jenkins_pipelines", {
    description: "Every pipeline of the watched Jenkins folders (all top-level jobs when none are set) with its last build, one line each, the failing ones first: status (success/failed/running/unstable/disabled), number, age, the job path; a multibranch pipeline as its most recently built branch.",
    inputSchema: {},
  }, async () => pipelineLines(await jenkins.fetchAllPipelines()));

  tools.read("jenkins_list_jobs", {
    description: "List Jenkins jobs, optionally inside a folder (e.g. 'Backend') or multibranch pipeline. Color encodes status (blue=ok, red=failing, disabled, notbuilt).",
    inputSchema: { folder: z.string().optional().describe("Folder / job path like 'Backend' or 'Backend/web-app'. Omit for root.") },
  }, ({ folder }) => jenkins.listJobs(folder));

  tools.read("jenkins_list_builds", {
    description: "List recent builds of a job (multibranch: pass 'pipeline/branch' as job).",
    inputSchema: {
      job: z.string().describe("Job path, e.g. 'Deploy' or 'web-app/main'"),
      limit: z.number().int().min(1).max(50).optional().describe("Default 10"),
    },
  }, ({ job, limit }) => jenkins.listBuilds(job, limit));

  tools.read("jenkins_get_build", {
    description: "Get one build with result, duration, parameters and causes. Build defaults to lastBuild.",
    inputSchema: {
      job: z.string(),
      build: z.string().optional().describe("Build number or 'lastBuild', 'lastCompletedBuild', 'lastFailedBuild' (default lastBuild)"),
    },
  }, ({ job, build }) => jenkins.getBuild(job, build));

  tools.read("jenkins_console", {
    description: "Read a build's console log WITHOUT dumping it: the tail, or grep matches with context. Never more than ~60KB. A multibranch pipeline named without its branch means its most recently built one.",
    inputSchema: {
      job: z.string(),
      build: z.string().optional().describe("Default lastBuild"),
      grep: z.string().optional().describe("Regex; returns matching lines with context instead of the tail"),
      contextLines: z.number().int().min(0).max(20).optional().describe("Context lines around grep matches (default 3)"),
      tailLines: z.number().int().min(1).max(2000).optional().describe("Lines from the end when not grepping (default 150)"),
    },
  }, ({ job, build, grep, contextLines, tailLines }) => jenkins.consoleExcerpt(job, { build, grep, contextLines, tailLines }));

  tools.read("jenkins_queue", {
    description: "Show the current Jenkins build queue.",
    inputSchema: {},
  }, () => jenkins.queue());

  tools.write("jenkins_trigger", {
    description: "Trigger a Jenkins build, optionally with parameters. Returns the queue location.",
    inputSchema: {
      job: z.string(),
      parameters: z.record(z.string(), z.string()).optional().describe("Build parameters as string map"),
    },
    confirm: "I confirm this Jenkins build",
    what: (a) => `build ${a.job}${a.parameters ? ` with ${JSON.stringify(a.parameters)}` : ""}`,
  }, ({ job, parameters }) => jenkins.trigger(job, parameters));

  return server;
}
