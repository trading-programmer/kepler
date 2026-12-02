// assistant/agents/copilotModels.js — Copilot's own models for the settings that offer them beside Claude's (saved as
// "copilot:<id>", core/providers.js modelChoice): its live list (acp.js agentModels, kept for the process once read),
// while someone is signed in to Copilot here. The first read starts Copilot, a few seconds: a caller waits for it at
// most WAIT_MS, and a read that failed is tried again after RETRY_MS.
import os from "node:os";
import { agent } from "./index.js";
import { agentModels, cachedAgentModels } from "./acp.js";
import { copilotUser } from "../../core/setup.js";

const WAIT_MS = 8000, RETRY_MS = 10 * 60_000;
let reading = null, failedAt = 0;

// What is known now, without starting Copilot: [{ id, label, usage }], empty before the first read.
export const copilotModelsNow = () => cachedAgentModels("copilot") ?? [];

export async function copilotModelsHere({ signedIn = copilotUser, now = Date.now(), waitMs = WAIT_MS } = {}) {
  try { if (!signedIn()) return []; } catch { return []; } // its config unreadable: no one to run Copilot as
  const cached = cachedAgentModels("copilot");
  if (cached) return cached;
  if (now - failedAt < RETRY_MS) return [];
  reading ??= agentModels(agent("copilot"), os.homedir())
    .catch((e) => { failedAt = Date.now(); console.warn(`[copilot] its models not read: ${String(e.message).split("\n")[0]}`); return []; })
    .finally(() => { reading = null; });
  return Promise.race([reading, new Promise((r) => setTimeout(() => r([]), waitMs).unref())]);
}
