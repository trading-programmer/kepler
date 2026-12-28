// assistant/tools/one.js — "Kepler One, open": the big screen led by voice (assistant/one/).

import { z } from "zod";
import { keplerOne } from "../one/index.js";

export default [
  {
    name: "bigScreen",
    fastLane: true,
    description: `Opens or closes Kepler One, the owner's big screen led by voice alone (a television or a monitor they picked), when they say so: "open Kepler One", "Kepler One, please", "close Kepler One", "end Kepler One". Recognition often writes the name otherwise: Kepler 1, a Kepler one, Kepler ohne, Kepler on it, Kepler van, Capital One; with a word for opening, starting or closing it is meant all the same, do not ask back. Not for the orbit or Kepler itself. While it is open, a long answer on it is read on with down, back with up, from its beginning with top, its last part with end ("scroll down", "further up", "show me the beginning again").`,
    schema: { action: z.enum(["open", "close", "up", "down", "top", "end"]) },
    jsonSchema: { action: { type: "string", enum: ["open", "close", "up", "down", "top", "end"] } },
    required: ["action"],
    // Thrown, not returned: the owner has to hear what is missing (seen).
    handler: async ({ action }) => {
      const one = keplerOne();
      if (!["open", "close"].includes(action)) { if (one.view().state !== "on") throw new Error("Kepler One is not open."); return one.talk.scroll(action) ? "Done, they see it." : "There is no answer on it to read on."; }
      if (action === "close") { if (one.view().state === "off") return "Kepler One was not open."; one.close(); return "Kepler One goes out."; }
      const v = await one.open();
      return `Kepler One comes up on ${v.screen ?? "the chosen screen"}.`;
    },
    seen: ({ action }) => action !== "open", // coming up takes a television seconds: a word meanwhile
    condition: () => true,
    ownerOnly: true,
    dashboardOnly: false,
  },
];
