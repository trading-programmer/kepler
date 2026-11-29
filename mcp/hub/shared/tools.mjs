// A hub server's tools, each one reading or writing. A read-only build (/mcp/read: other people's chat turns, evals) has
// no writing tool at all — the line runs in the server, not in a list of names someone keeps. A writing tool acts only
// with its confirmation phrase, which the model sets after the user's explicit yes; until then it says what it would do.
import { z } from "zod";
import { safe, textResult } from "./result.mjs";

export function toolbox(server, { readOnly = false } = {}) {
  return {
    read(name, { description, inputSchema }, handler) {
      server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint: true } }, safe(async (args) => textResult(await handler(args))));
    },
    // what(args): the action in a few words, for the answer without the phrase.
    write(name, { description, inputSchema, confirm, what }, handler) {
      if (readOnly) return;
      server.registerTool(name, {
        description: `${description} WRITE: describe it to the user and wait for their explicit yes; only then call with confirmation "${confirm}". Never set it on your own.`,
        inputSchema: { ...inputSchema, confirmation: z.string().optional().describe(`Exactly "${confirm}" — only after the user's explicit yes`) },
        annotations: { readOnlyHint: false, destructiveHint: true },
      }, safe(async (args) => {
        if (args.confirmation !== confirm) {
          return textResult(`BLOCKED, nothing was done: ${what(args)}. Describe it to the user; call again with confirmation "${confirm}" only after their explicit yes.`);
        }
        return textResult(await handler(args));
      }));
    },
  };
}
