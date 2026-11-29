// The owner's workspace: where the code lives, which repos the atlas maps, how the assistant's prompts read. Set in the
// setup wizard and Settings, kept in data/config.json under `workspace`; prompts ship as templates in prompts/ and the
// owner can replace any of them with a copy of the same name in data/prompts/.

import fs from "fs";
import os from "os";
import path from "path";
import { getConfig } from "./config.js";
import { renderTemplate } from "./identity.js";

export function workspaceSetting(key, fallback) {
  const ws = getConfig().workspace ?? {};
  return Object.hasOwn(ws, key) ? ws[key] : fallback;
}

// The folders the owner's git repos live under (the Git station, the session miner's scopes, repo lookups).
export function repoRoots() {
  return workspaceSetting("repoRoots", []);
}

// The folder the atlas's repos live in (read at start: a change needs a restart).
export const REPO_ROOT = path.resolve(workspaceSetting("repoRoot", null) ?? repoRoots()[0] ?? os.homedir()).replace(/\\/g, "/");

const OWN_PROMPTS = path.resolve("data", "prompts");
const SHIPPED_PROMPTS = path.resolve("prompts");

// The prompt file in use: the owner's copy when there is one, else the shipped template.
export function promptPath(name) {
  const own = path.join(OWN_PROMPTS, name);
  return fs.existsSync(own) ? own : path.join(SHIPPED_PROMPTS, name);
}

// A prompt template read and filled with the owner's identity ({{assistantName}}, {{ownerName}}, …).
export function readPrompt(name) {
  return renderTemplate(fs.readFileSync(promptPath(name), "utf-8").trim());
}

// An optional block only the owner writes (data/prompts/<name>, e.g. work-repos.md), filled, or null.
export function promptOverride(name) {
  const own = path.join(OWN_PROMPTS, name);
  return fs.existsSync(own) ? renderTemplate(fs.readFileSync(own, "utf-8").trim()) : null;
}
