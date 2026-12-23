// The mascot's evolution: the look grows with the install's knowledge net, one change at a time (lib/evolution.js). The
// schedule looks every hour whether a change is due (the cadence), the owner can ask for one now, go back to any look
// kept, or to the base. The figure draws the current look's sprite (ctx.mascot → api/mascot.js); without an OpenAI key
// nothing changes and the core mascot stays.

import path from "node:path";
import { z } from "zod";
import { createEvolution } from "./lib/evolution.js";
import { knowledgeDigest } from "./lib/digest.js";

const PHRASES = {
  en: { newLook: "I have a new look: {reason}" },
  de: { newLook: "Ich habe einen neuen Look: {reason}" },
};

// deps: the tests' stand-ins (root, fetch, ask, keepPicture, mascot, now); Kepler passes none.
export default async function activate(ctx, deps = {}) {
  const root = deps.root ?? path.join((await ctx.import("core/firstRun.js")).DATA_DIR, "mascot-evolution");
  const mascot = deps.mascot ?? await ctx.import("core/mascot.js");
  const { phrase } = await ctx.import("core/i18n.js");
  const apiKey = () => ctx.secret("OPENAI_API_KEY");

  const evolution = createEvolution({
    root,
    apiKey,
    settings: ctx.settings,
    mascot,
    identity: ctx.identity,
    fetch: deps.fetch ?? globalThis.fetch,
    now: deps.now,
    digest: async () => knowledgeDigest(await ctx.db()),
    ask: deps.ask ?? (async ({ systemInstruction, question, interactive }) => {
      const { chatModel } = await ctx.import("core/llm.js");
      const r = await ctx.llm({
        caller: `plugin:${ctx.id}`, systemInstruction, question, ...(interactive && { interactive: true }),
        claudeContext: { model: chatModel(), maxTurns: 1, bare: true, disableThinking: true },
      });
      return r?.text ?? "";
    }),
    // The new look into the owner's conversation as a picture, with the reason.
    tell: async (entry, file) => {
      const keep = deps.keepPicture ?? (await ctx.import("assistant/chatPictures.js")).keepPicture;
      const picture = keep(file);
      await ctx.notify({ text: phrase(PHRASES, "newLook", { reason: entry.reason }), severity: "low", pictures: [{ url: picture.url, caption: entry.change }] });
    },
  });

  ctx.mascot(() => evolution.look());

  let saidNoKey = false;
  ctx.task({
    name: "evolve",
    every: 3600,
    delay: 600,
    requiresClaude: true,
    run: async () => {
      if (!apiKey()) {
        if (!saidNoKey) ctx.log.warn("no OpenAI key (OPENAI_API_KEY): the mascot keeps its look — add the key in Settings › Connections");
        saidNoKey = true;
        return;
      }
      saidNoKey = false;
      try {
        const entry = await evolution.tick();
        if (entry) ctx.log.info(`look #${entry.n}: ${entry.change}`);
      } catch (e) {
        ctx.log.warn(`the mascot's next look failed: ${e.message}`);
      }
    },
  });

  const describe = (h) => `#${h.n} (${h.at.slice(0, 10)}${h.from ? `, from #${h.from}` : ""}): ${h.change} — ${h.reason}`;

  ctx.tool({
    name: "mascotEvolve",
    description: "Gives your mascot (the figure you are drawn as) its next look now, instead of waiting for the schedule: the model picks one "
      + "change from what the knowledge net says, OpenAI's image model draws it (a few cents), and the owner gets the picture and the reason. "
      + "Only when the owner asks for it.",
    schema: {},
    outward: true,
    ownerOnly: true,
    handler: async () => {
      const entry = await evolution.evolve({ interactive: true });
      return `New look ${describe(entry)}. It shows in the orbit and the app within a few minutes.`;
    },
  });

  ctx.tool({
    name: "mascotLooks",
    description: "Lists your mascot's looks so far (each change and why) and which one it shows now.",
    schema: {},
    ownerOnly: true,
    handler: async () => {
      const s = evolution.state(), list = evolution.history();
      const why = evolution.notDue();
      return [
        `Showing: ${s.current ? `look #${s.current}` : "the base mascot"}.`,
        list.length ? list.map(describe).join("\n") : "No looks yet.",
        s.lastError ? `The last try failed (${s.lastAttemptAt}): ${s.lastError}` : null,
        `Next change: ${why ? `not now — ${why}` : "due at the next hourly check"}.`,
      ].filter(Boolean).join("\n");
    },
  });

  ctx.tool({
    name: "mascotUseLook",
    description: "Puts your mascot back to one of its kept looks (its number from mascotLooks), or to the base mascot with 0. The next "
      + "change builds on the look it shows.",
    schema: { n: z.number().int().min(0).describe("the look's number; 0: the base mascot") },
    outward: true,
    ownerOnly: true,
    handler: async ({ n }) => {
      const entry = evolution.use(n);
      return entry ? `Showing look ${describe(entry)}.` : "Showing the base mascot.";
    },
  });
}
