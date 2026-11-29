// kepler-groovy: Jenkins' script console for Claude sessions (work/jenkins.js runGroovy) — the jenkins-groovy plugin's,
// run only when its tools for Claude sessions are switched on. One tool, a writing one: every script waits for the
// owner's explicit yes; the read-only endpoint has none.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { runGroovy } from "../../work/jenkins.js";
import { toolbox } from "./shared/tools.mjs";

const MAX_CHARS = 30_000;

export function build({ readOnly = false } = {}) {
  const server = new McpServer({ name: "kepler-groovy", version: "1.0.0" });
  const tools = toolbox(server, { readOnly });
  tools.write("jenkins_groovy", {
    description: "Run a Groovy script in Jenkins' script console. It runs on the controller with full rights: it can read every credential and change anything. Print what you want back (println).",
    inputSchema: { script: z.string().min(1).describe("The Groovy script") },
    confirm: "I confirm this Groovy script",
    what: (a) => `run this Groovy script on Jenkins:\n${a.script}`,
  }, async ({ script }) => {
    const out = await runGroovy(script);
    return out.length > MAX_CHARS ? `${out.slice(0, MAX_CHARS)}\n\n… [cut, ${out.length} chars in all]` : out;
  });
  return server;
}
