// assistant/tools/assistant.js — the colleague mode's offers (the mail and calendar tools are the mail-calendar
// plugin's).

import { z } from "zod";

export default [
  {
    name: 'respondToOffer',
    description: "The owner answered an offer you made on your own initiative (see the OPEN OFFER block in your instructions). accept=true executes the offered action, accept=false drops it and you will not offer it again for a week. Only call this when an OPEN OFFER block exists and the owner's message is clearly an answer to it.",
    schema: {
      accept: z.boolean().describe('true = do it, false = drop it'),
      note: z.string().optional().describe("The owner's reason if they gave one"),
    },
    jsonSchema: {
      accept: { type: 'boolean', description: 'true = do it, false = drop it' },
      note: { type: 'string', description: "The owner's reason if they gave one" },
    },
    required: ['accept'],
    handler: async ({ accept, note }) => {
      const { respondToOffer } = await import('../colleague.js');
      return respondToOffer({ accept, note });
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
];