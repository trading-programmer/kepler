// The MCP servers built into Kepler, by the name assistant/mcpHub.js runs them under: each belongs to a plugin and runs
// only while that plugin is active and its tools for Claude sessions are on (plugins.<id>.claudeTools). Each module exports build(): a new
// McpServer with its tools (serve.mjs makes one per stdio process, or one per HTTP request). A new server is a module
// here and an entry below. Loaded only when served: their modules never enter Kepler's own process. run instead of load:
// a server that keeps something between calls speaks HTTP itself, on the same port with the same token.
//
// The names start with "kepler-", so the owner's other MCP servers in Claude Code (~/.claude.json) are told apart.
export const SERVERS = {
  "kepler-atlassian": { plugin: "atlassian", load: () => import("./atlassian.mjs") },
  "kepler-jenkins": { plugin: "jenkins", load: () => import("./jenkins.mjs") },
  "kepler-groovy": { plugin: "jenkins-groovy", load: () => import("./groovy.mjs"), readTools: false }, // writing only: never a read-only turn's
  "kepler-browser": { plugin: "browser", run: () => import("../../plugins/browser/serve.mjs"), readTools: false }, // it presses things, so no read-only turn's either
};
