// assistant/tools/holodeck.js — the orbit's Holodeck from a voice or chat turn ("build me the billing service").

import { z } from "zod";
import { startHologram, changeHologram } from "../holodeck/index.js";

export default [
  {
    name: 'holodeck',
    description: "Build a hologram in the orbit's Holodeck: a 3D model streamed part by part in front of the owner — a system (software, a service, infrastructure, a protocol, a concept: its components and the flows between them) or an object (a physical thing in real proportions). For the owner's own systems the hologram is drawn from the atlas and the knowledge net, not from general knowledge. Use it for 'show me …', 'build me …', 'visualize …', 'what does … look like'. To add to the one the owner sees or connect parts in it: holodeckAdd. Returns at once; the orbit opens its Holodeck and the hologram assembles there over the next seconds, so answer in one short sentence (that it is coming up in the Holodeck) instead of describing it.",
    schema: {
      subject: z.string().describe("What to build, unambiguous: the owner's systems as they are spelled ('Billing Service', 'Payment Gateway'), general things in English ('jet engine', 'Kafka', 'V8 engine'), plus a short wish if one was given ('Billing Service, only the persistence')"),
      lens: z.enum(['auto', 'system', 'object']).optional().describe("Only when the owner says how: 'system' for how it works inside, 'object' for the physical thing. Default auto."),
    },
    jsonSchema: { subject: { type: 'string' }, lens: { type: 'string', enum: ['auto', 'system', 'object'] } },
    required: ['subject'],
    handler: async ({ subject, lens }) => {
      startHologram(subject, { lens: lens ?? 'auto' });
      return `"${subject}" is being built in the orbit's Holodeck; it assembles there over the next seconds.`;
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'holodeckAdd',
    description: "Change the hologram the orbit's Holodeck shows (else the last one built): add components to it ('add a Redis cache', 'one more oxygen atom'), connect parts in it ('connect A with B', 'connect the two') or take parts away ('remove the cache'). Pass the owner's words as the change: the Holodeck's designer sees the hologram and finds what they name. Returns at once; the new parts and lines appear in it over the next seconds, so answer in one short sentence. For a new subject use holodeck.",
    schema: {
      change: z.string().describe("What to add, connect or take away, in the owner's words ('an oxygen atom', 'connect hydrogen and oxygen', 'remove the oxygen')"),
    },
    jsonSchema: { change: { type: 'string' } },
    required: ['change'],
    handler: async ({ change }) => {
      const r = changeHologram(null, change);
      return `The change goes into "${r.title}" in the orbit's Holodeck; it appears there over the next seconds.`;
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
];
