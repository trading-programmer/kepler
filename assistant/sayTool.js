// A session's word to the owner while it works. What Claude writes before a tool call does not reach the chat as written:
// it comes as a thinking block, summarized, and nothing but its language told it from a thought (measured 2026-12). A
// tool's input comes word for word: sessionHost shows it as Claude's text, and the session's voice speaks it.

import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

const SERVER = "kepler-chat";
export const SAY_TOOL = `mcp__${SERVER}__say`;

export const sayRule = (owner) => `## Telling ${owner} something while you work\n`
  + `Text you write before a tool call may reach ${owner} only as a summary, or not at all. What is meant for them before your turn `
  + "ends — the answer to something they said meanwhile, what you found, what you do next — goes through say, in the same message as "
  + "your next tool calls, and is not written as text too. Your last words of the turn stay plain text, without say.";

export const sayServer = () => ({
  [SERVER]: createSdkMcpServer({
    name: SERVER, version: "1.0.0",
    tools: [tool(
      "say",
      "Tells the owner something while you go on working: they read it in the chat at once, word for word, and hear it when the session's voice is on. "
        + "Call it beside your next tool calls. Not for the end of your turn: that is plain text.",
      { text: z.string().min(1).describe("What they read and hear, in their language: spoken as it stands, so in plain, spoken sentences") },
      async () => ({ content: [{ type: "text", text: "Said." }] }),
      { annotations: { readOnlyHint: true }, alwaysLoad: true },
    )],
  }),
});
