// assistant/tools/turn.js — the chat turn in flight (turns are serialized by chatAgent's mutex), for
// the tools that answer differently by who asks and what was asked.
//   question: associative recall judges relevance against it rather than against the model's
//             terse tool query ("KpiFailureRateCheck"), and one embedding of it serves every tool
//             call of the turn from the embed cache.
//   forOwner: the turn is on the owner's own channels (dashboard, voice) — the ownerOnly rule for what
//             a shared tool may hand out, not only for which tools exist.
//   scope, tools: which of Kepler's tool endpoints the turn uses ("owner", "ownerRead", "core") and the names it may
//             call — what a call over HTTP MCP (assistant/toolsMcp.js) is checked against; null between turns.
export const turn = { question: null, forOwner: false, scope: null, tools: null };
