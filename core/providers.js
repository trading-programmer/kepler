// core/providers.js — who answers Kepler's own model calls: Claude (the Agent SDK, core/llm.js) or GitHub Copilot (ACP,
// core/acpLlm.js). Two choices: llm.chatProvider for what the owner waits for (their chat, a button, the holodeck),
// llm.backgroundProvider for the work nobody waits for (digests, the brain, fact checks, watchdog rounds).
import { getConfig } from "./config.js";

export const PROVIDERS = ["claude", "copilot"];

function providerOf(key, cfg) {
  const v = cfg.llm?.[key] ?? "claude";
  if (!PROVIDERS.includes(v)) throw new Error(`llm.${key} must be one of ${PROVIDERS.join(", ")}, not ${JSON.stringify(v)}`);
  return v;
}
export const chatProvider = (cfg = getConfig()) => providerOf("chatProvider", cfg);
export const backgroundProvider = (cfg = getConfig()) => providerOf("backgroundProvider", cfg);

// Copilot's models are ids from its own live list (ACP availableModels, they differ per seat); null: the model Copilot
// picks itself.
export const copilotModel = (cfg = getConfig()) => cfg.copilot?.model || null;
export const copilotFastModel = (cfg = getConfig()) => cfg.copilot?.fastModel || null;

// A model setting that offers Copilot too (a plugin's model field with "copilot": true) holds "copilot:<id>" for one of
// Copilot's models; any other value is a Claude model, run on background work's provider as before.
export const COPILOT_MODEL = "copilot:";
export function modelChoice(value) {
  const v = String(value ?? "");
  return v.startsWith(COPILOT_MODEL) ? { provider: "copilot", model: v.slice(COPILOT_MODEL.length) || null } : { provider: "claude", model: v || null };
}
