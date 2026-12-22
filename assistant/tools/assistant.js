// assistant/tools/assistant.js — the owner away from work and back (core/away.js), the colleague mode's offers (the mail and calendar tools are the mail-calendar
// plugin's), and the front desk's hand-over to the owner's assistant session (assistant/assistantConversation.js).

import { z } from "zod";

export default [
  {
    name: 'setAway',
    description: "The owner is away from work (a holiday, a leave) until a day, or back early. While they are away their work reaches them only when something is really down or somebody needs them personally, and the edition of their first day back covers the whole time. Call it when they say they are or will be away; when they did not say when they are back at work, ask for the day first. It ends by itself on that day.",
    schema: {
      back: z.string().nullable().describe('The first day they work again, YYYY-MM-DD; null ends the time away now'),
      from: z.string().optional().describe('The first day away, YYYY-MM-DD; today when left out'),
    },
    jsonSchema: {
      back: { type: ['string', 'null'], description: 'The first day they work again, YYYY-MM-DD; null ends the time away now' },
      from: { type: 'string', description: 'The first day away, YYYY-MM-DD; today when left out' },
    },
    required: ['back'],
    handler: async ({ back, from }) => {
      const { setAway } = await import('../../core/away.js');
      const a = setAway({ back, from });
      if (!back) return `Noted: the owner is not away any more.${a ? ' The next edition covers the whole time away.' : ''}`;
      return `Noted: away from ${a.from}, back at work on ${a.back}. Until then only what is really down or needs them personally gets through.`;
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'respondToOffer',
    fastLane: true,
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
  {
    // Only the front desk has it (frontDeskOnly): the fast model that answers first hands a message it should not
    // answer itself to the owner's assistant session. Its reply after the call is the bridge the owner hears meanwhile.
    name: 'handOver',
    description: "Hands this message to your deep session: the same you, on the strongest model, with every tool (files, shell, web, "
      + "sub-agents, the owner's repos) and the whole conversation of the last days. Call it whenever the message needs more than a "
      + "quick answer from your quick tools: several steps, research or the web, code, pictures, planning, a judgement, anything you "
      + "would have to guess at, or when the owner asks you to think properly. Then write only the bridge: one short natural sentence "
      + "the owner hears while the deep session works (\"Moment, I'll look at that.\") — no answer.",
    schema: {
      brief: z.string().describe("What the deep session needs beyond the owner's words: what you already know, what to watch out for. Empty when nothing."),
    },
    jsonSchema: {
      brief: { type: 'string', description: "What the deep session needs beyond the owner's words. Empty when nothing." },
    },
    required: ['brief'],
    handler: async () => 'Handed over: write the one bridge sentence now, nothing else.',
    ownerOnly: true,
    frontDeskOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
];