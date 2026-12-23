// assistant/tools/phone.js — a link straight onto the owner's phone: a notification whose tap opens it, for when they
// cannot go looking for it in the chat (driving). Only the session has it (sessionOnly), like showPicture.

import { z } from "zod";
import { ownerFirstName } from "../../core/identity.js";
import { sendLink } from "../proactiveDispatcher.js";

export default [
  {
    name: 'sendLinkToPhone',
    description: `Sends one link to the owner's phone as a notification: a tap on it opens the link itself (the browser, or the app it belongs to, such as maps or a shop), not Kepler. It is in the chat as well. Use it when they ask for a link on the phone, or need one while they cannot look into the chat. One link per call.`,
    schema: {
      url: z.string().describe('The full address, https:// or http://'),
      title: z.string().describe('What it is, in a few words: the notification shows it'),
    },
    jsonSchema: {
      url: { type: 'string', description: 'The full address, https:// or http://' },
      title: { type: 'string', description: 'What it is, in a few words: the notification shows it' },
    },
    required: ['url', 'title'],
    handler: async ({ url, title }) => {
      const sent = sendLink({ url, title });
      return `On its way to ${ownerFirstName()}'s phone: ${sent.url}. With "Messages at once" on in the app it is there in seconds, else within 15 minutes.`;
    },
    ownerOnly: true,
    sessionOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
];
