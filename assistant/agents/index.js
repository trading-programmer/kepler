// assistant/agents/index.js — the agents a session tab or a run can be on.
// - claude: Claude Code through the Agent SDK (assistant/sessionHost.js, assistant/runs.js).
// - every other agent speaks the Agent Client Protocol (assistant/agents/acp.js) and is data: the
//   command that starts it in ACP mode, its flags, the unit it bills in. cfg.agents.<key> adds one
//   or overrides fields of a built-in, so a new ACP agent needs no code.

import { getConfig } from "../../core/config.js";

const BUILT_IN = {
  // The day's background budget (assistant/agents/quota.js).
  claude: { label: "Claude", runner: "claude", unit: "tokens", quota: "budget" },
  copilot: {
    label: "GitHub Copilot", runner: "acp", command: "copilot", args: ["--acp"],
    modelFlag: "--model", effortFlag: "--reasoning-effort", mcpFlag: "--additional-mcp-config",
    efforts: ["low", "medium", "high", "xhigh", "max"],
    // Premium requests: one per prompt, whatever it calls, times the model's multiplier.
    unit: "requests",
  },
};

const RUNNERS = ["claude", "acp"];
const UNITS = ["tokens", "requests"];

function check(key, a) {
  if (!RUNNERS.includes(a.runner)) throw new Error(`agent "${key}": runner is one of ${RUNNERS.join(", ")}`);
  if (!UNITS.includes(a.unit)) throw new Error(`agent "${key}": unit is one of ${UNITS.join(", ")}`);
  if (a.runner === "acp") {
    if (!a.command) throw new Error(`agent "${key}": an ACP agent needs the command that starts it`);
    for (const arg of a.args ?? []) if (/[\s"'&|<>^]/.test(arg)) throw new Error(`agent "${key}": argument "${arg}" needs quoting — not supported`);
  }
  return { key, label: a.label ?? key, efforts: [], args: [], ...a };
}

export function agents(cfg = getConfig()) {
  const configured = cfg?.agents ?? {};
  return Object.fromEntries([...new Set([...Object.keys(BUILT_IN), ...Object.keys(configured)])]
    .map((key) => [key, check(key, { ...BUILT_IN[key], ...configured[key] })]));
}

export function agent(key, cfg = getConfig()) {
  const a = agents(cfg)[key];
  if (!a) throw new Error(`unknown agent "${key}" (agents: ${Object.keys(agents(cfg)).join(", ")})`);
  return a;
}

export const isAcp = (a) => a.runner === "acp";
