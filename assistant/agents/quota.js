// assistant/agents/quota.js — what an agent's account has left, in the orbit. Claude: the day's background budget
// (assistant/claudeReserve.js), spent from Kepler's own API key. Other agents report none: Kepler reads no other
// product's usage endpoint. Of the Copilot CLI's login it reads only the host and the user name (copilotLogin), to run
// the CLI under that login; the token stays in the system's credential store.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { agents } from "./index.js";
import { budgetQuota } from "../claudeReserve.js";
import { backgroundProvider, modelChoice } from "../../core/providers.js";

// The quota readers an agent's `quota` field may name.
const READERS = { budget: budgetQuota };

// The Copilot CLI's login (~/.copilot/config.json, lastLoggedInUser): the credential it keeps in the Windows Credential
// Manager and the API of its host (github.com, or a GHE.com tenant's api.<host>).
export function copilotLogin(home = os.homedir()) {
  const file = path.join(home, ".copilot", "config.json");
  if (!fs.existsSync(file)) throw new Error("Copilot CLI is not set up here (no ~/.copilot/config.json)");
  const cfg = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\s*\/\/.*$/gm, ""));
  const u = cfg.lastLoggedInUser ?? cfg.loggedInUsers?.[0];
  if (!u?.host || !u?.login) throw new Error("Copilot CLI is not logged in (copilot, then /login)");
  const host = new URL(u.host).hostname;
  return { target: `${u.host}:${u.login}.copilot-cli`, api: host === "github.com" ? "https://api.github.com" : `https://api.${host}`, login: u.login, host: u.host };
}

// The agent's quota now (null: an agent without one). `now`: a test's own.
export function agentQuota(key, { now = Date.now() } = {}) {
  const a = agents()[key];
  const read = READERS[a?.quota];
  if (!read) return null;
  return { agent: key, label: a.label, ...read(now) };
}

// Deprecated: nothing is read over the network any more. Kept until background.js drops its claude-reserve task.
export async function refreshQuota() {}

// A read's outcome as a cache keeps it: a failed read keeps the last good value and says why
// it is not newer; only a value never read shows the error.
export function afterRead(last, { value, error }, at = Date.now()) {
  if (!error) return { at, value };
  return last?.value ? { at, value: last.value, failed: error } : { at, error };
}

// Background runs that share the budget with other background work (the on-call's rounds, the fact checks) wait once
// it is nearly spent, so the rest of the day's background work keeps some room. null: room for one, or no quota.
export const PLAN_LIMITS = { session: 80, week: 90 };
// The agent background work runs on (llm.backgroundProvider): whose quota such runs wait on.
export const backgroundAgent = () => (backgroundProvider() === "copilot" ? "copilot" : "claude");
// The agent a background caller's model runs on: Copilot for one of Copilot's own models ("copilot:<id>"), else
// background work's.
export const agentFor = (model) => (modelChoice(model).provider === "copilot" ? "copilot" : backgroundAgent());
export function planFull(q) {
  if (!q || q.error) return null;
  if (q.session?.percentUsed >= PLAN_LIMITS.session) return { window: "5h", percentUsed: q.session.percentUsed, reset: q.session.reset ?? null };
  if (q.percentUsed >= PLAN_LIMITS.week) return { window: q.period ?? "week", percentUsed: q.percentUsed, reset: q.reset ?? null };
  return null;
}
