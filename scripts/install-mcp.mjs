#!/usr/bin/env node
// Registers Kepler's knowledge MCP server (mcp/knowledge-server.mjs) with Claude Code for every project of this user,
// through Claude Code's own CLI — Kepler never edits Claude Code's config files. Prints the command; runs it only with
// --apply.
//
//   node scripts/install-mcp.mjs                      print the command
//   node scripts/install-mcp.mjs --apply              run it
//   node scripts/install-mcp.mjs --url http://host:9000 [--apply]
//                                                     a Kepler server not at the default http://127.0.0.1:8081

import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stableNodePath } from "../core/setup.js";

const NAME = "kepler-knowledge";
const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "mcp", "knowledge-server.mjs");

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const urlAt = args.indexOf("--url");
const url = urlAt >= 0 ? args[urlAt + 1] : null;
if (urlAt >= 0 && !/^https?:\/\/\S+$/.test(url ?? "")) throw new Error("--url needs an http(s) URL, e.g. --url http://127.0.0.1:9000");
const unknown = args.filter((a, i) => !["--apply", "--url"].includes(a) && (urlAt < 0 || i !== urlAt + 1));
if (unknown.length) throw new Error(`unknown argument(s): ${unknown.join(" ")}`);

// `claude mcp add [options] <name> -- <command> [args…]`: the server runs with node, from any session's folder. Kepler's
// address as the server's own argument, not as env: ACP agents refuse a stdio server with env. The node as the setup
// names it (core/setup.js stableNodePath): one a Homebrew upgrade does not remove.
const claudeArgs = ["mcp", "add", "--scope", "user", NAME, "--", stableNodePath(), SERVER, ...(url ? ["--url", url] : [])];
const quote = (a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
const printed = `claude ${claudeArgs.map(quote).join(" ")}`;

if (!apply) {
  console.log(`Register the knowledge MCP server with Claude Code (user scope) by running:\n\n  ${printed}\n\nor run this script again with --apply. Check it afterwards with: claude mcp list`);
} else {
  console.log(`Running: ${printed}`);
  // On Windows the claude command is often a .cmd shim, which only a shell starts; each argument is quoted for it.
  if (process.platform === "win32") execFileSync("claude", claudeArgs.map(quote), { stdio: "inherit", shell: true });
  else execFileSync("claude", claudeArgs, { stdio: "inherit" });
  console.log(`Registered ${NAME}. New Claude Code sessions have its tools; check with: claude mcp list`);
}
