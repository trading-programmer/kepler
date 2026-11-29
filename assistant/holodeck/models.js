// assistant/holodeck/models.js — which model designs a hologram and how much it thinks first. Picked in the Holodeck
// station, kept in config (holodeck.model, holodeck.thinking; Settings shows them too), so a voice or chat build takes
// the same.
//
// Measured through the CLI with the Holodeck's own prompt (time to the first part): Sonnet off ~2.4 s, low ~2 s,
// medium ~9 s, high ~28 s. Opus 5.5 and Fable 5.1 always think (the CLI drops a "disabled"), so Low is their least.
// Haiku 4.5 given an effort thinks and writes nothing in time: Off only.

export const THINKING = ["off", "low", "medium", "high"];
export const THINKING_LABELS = { off: "Off", low: "Low", medium: "Medium", high: "High" };

export const MODELS = [
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinking: ["off", "low", "medium", "high"] },
  { id: "claude-sonnet-5", label: "Sonnet 5", thinking: ["off", "low", "medium", "high"] },
  { id: "claude-opus-5-5", label: "Opus 5.5", thinking: ["low", "medium", "high"] },
  { id: "claude-haiku-4-5-20251001", label: "Haiku 4.5", thinking: ["off"] },
  { id: "claude-fable-5-1", label: "Fable 5.1", thinking: ["low", "medium", "high"] },
];

export const DEFAULT_MODEL = "claude-sonnet-5-5";
export const DEFAULT_THINKING = "off";

// Why this pair does not go, or null.
export function settingsError(model, thinking) {
  const m = MODELS.find((x) => x.id === model);
  if (!m) return `no model "${model}" for the Holodeck (${MODELS.map((x) => x.id).join(", ")})`;
  if (!THINKING.includes(thinking)) return `thinking is one of ${THINKING.join(", ")}, not "${thinking}"`;
  if (!m.thinking.includes(thinking)) {
    return m.thinking.includes("off") && m.thinking.length === 1 ? `${m.label} does not think: Off only`
      : !m.thinking.includes("off") && thinking === "off" ? `${m.label} always thinks: Low at the least`
      : `${m.label} thinks ${m.thinking.join(", ")}`;
  }
  return null;
}

// The designer's call for this pair: off turns thinking off, a level is the effort adaptive thinking goes to.
export function designContext(model, thinking) {
  return { model, ...(thinking === "off" ? { disableThinking: true } : { effort: thinking }) };
}
