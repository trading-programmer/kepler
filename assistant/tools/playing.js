// assistant/tools/playing.js — "pause" and "go on" with nothing named, where more than one plugin has a player.

import { z } from "zod";
import { pausePlaying, resumePaused, playersOf } from "../playing.js";

export default [
  {
    name: 'pausePlaying',
    fastLane: true,
    description: `Pauses what plays right now, or lets it go on, when the owner says only "pause", "stop it" or "go on" and names neither the music nor the TV: it looks which one runs. Named ("pause the music", "pause the film"), use that one's own tool. It fails when both run: then ask which one they mean, and use that one's tool.`,
    schema: { action: z.enum(["pause", "resume"]) },
    jsonSchema: { action: { type: "string", enum: ["pause", "resume"] } },
    required: ["action"],
    // Thrown, not returned: the owner has to hear it (seen).
    handler: async ({ action }) => {
      if (action === "resume") {
        const r = await resumePaused();
        if (r.none) throw new Error("Nothing was paused here lately: ask what shall go on.");
        return `${r.resumed} goes on.`;
      }
      const r = await pausePlaying();
      if (r.ask) throw new Error(`Nothing was paused, it may be ${r.ask.join(" or ")}: ask which one.`);
      if (r.none) throw new Error("Nothing plays right now.");
      return `${r.paused} paused.`;
    },
    seen: () => true,
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => playersOf().length > 1,
  },
];
