// assistant/tools/turn.js — the chat turn in flight (turns are serialized by chatAgent's mutex), for
// the tools that answer differently by who asks and what was asked.
//   question: associative recall judges relevance against it rather than against the model's
//             terse tool query ("KpiFailureRateCheck"), and one embedding of it serves every tool
//             call of the turn from the embed cache.
//   forOwner: the turn is on the owner's own channels (dashboard, voice) — the ownerOnly rule for what
//             a shared tool may hand out, not only for which tools exist.
//   scope, tools: which of Kepler's tool endpoints the turn uses ("owner", "ownerRead", "core") and the names it may
//             call — what a call over HTTP MCP (assistant/toolsMcp.js) is checked against; null between turns.
//   origin: where the owner gave the turn, "pc" or "phone" (core/access.js requestOrigin) — work it sets going is reported
//             there (assistant/operator.js); "pc" for a turn nobody gave (a timer's).
// A call made outside askKepler's mutex — the owner's assistant session (assistant/ownerSession.js), whose tool calls
// come while a colleague's turn may run — runs inside withTurn(state, fn): its own turn for that call and whatever it
// awaits (AsyncLocalStorage), the shared one untouched.

import { AsyncLocalStorage } from "node:async_hooks";

const shared = { question: null, forOwner: false, scope: null, tools: null, origin: "pc" };
const own = new AsyncLocalStorage();

export const turn = new Proxy(shared, {
  get: (target, key) => (own.getStore() ?? target)[key],
  set: (target, key, value) => { (own.getStore() ?? target)[key] = value; return true; },
});

export const withTurn = (state, fn) => own.run({ ...shared, question: null, forOwner: false, scope: null, tools: null, origin: "pc", ...state }, fn);
