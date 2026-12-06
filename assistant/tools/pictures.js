// assistant/tools/pictures.js — the owner session puts a picture into the owner's conversation (assistant/chatPictures.js):
// one it rendered, a screenshot it took. Only the session has it (sessionOnly): its turns are the ones that listen.

import { z } from "zod";
import { ownerFirstName } from "../../core/identity.js";
import { presentPicture, MAX_PICTURE_MB } from "../chatPictures.js";

export default [
  {
    name: 'showPicture',
    description: `Shows a picture from this computer in the owner's conversation with you (the phone app's chat), below your answer of this turn — a PNG you rendered, a screenshot you took, a chart. PNG, JPEG, WebP or GIF, at most ${MAX_PICTURE_MB} MB, by its absolute path. Call it once per picture; your answer may refer to it.`,
    schema: {
      path: z.string().describe("The picture's absolute file path on this computer"),
      caption: z.string().optional().describe('A short caption shown with it'),
    },
    jsonSchema: {
      path: { type: 'string', description: "The picture's absolute file path on this computer" },
      caption: { type: 'string', description: 'A short caption shown with it' },
    },
    required: ['path'],
    handler: async ({ path, caption }) => {
      const shown = presentPicture({ path, caption });
      return `Shown to ${ownerFirstName()}: ${shown.url}`;
    },
    ownerOnly: true,
    sessionOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
];
