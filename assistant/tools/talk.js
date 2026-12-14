// assistant/tools/talk.js — the owner's voice conversations: talk mode on and off (assistant/talkMode.js), and the
// sketches drawn while talking (assistant/sketch.js), shown in the conversation like any picture.

import { z } from "zod";
import { ownerFirstName } from "../../core/identity.js";
import { setTalking, TALK_IDLE_MS } from "../talkMode.js";
import { showSketch } from "../sketch.js";

const SKETCH_SVG = "One self-contained SVG document with a viewBox, landscape, about 1200 wide";

export default [
  {
    name: 'talkMode',
    description: `Turns talk mode on or off. In talk mode the owner talks a topic through with you by voice, away from the screen: every word of your answers is read aloud, nothing is left for a screen, and you answer as fully as the point needs. on=true when the owner wants to discuss something, talk it through or understand it by talking ("let's talk this through", "conversation mode", "explain it to me properly"); on=false when they are done or want short answers again. It ends by itself after ${TALK_IDLE_MS / 60_000} minutes without a spoken message.`,
    schema: {
      on: z.boolean().describe('true = talk mode on, false = off'),
    },
    jsonSchema: {
      on: { type: 'boolean', description: 'true = talk mode on, false = off' },
    },
    required: ['on'],
    handler: async ({ on }) => {
      setTalking(on);
      // Imported here: chatAgent imports the tool registry this module is part of. Not awaited — a warm process only saves
      // the next turn its spawn; when it fails, that turn starts cold.
      if (on) import("../chatAgent.js").then((m) => m.prewarmTalk())
        .catch((e) => console.warn(`[talk] the talk's warm process did not start: ${e.message}`));
      return on
        ? "Talk mode is on: from now on every word of your answers is spoken. Answer this message accordingly."
        : "Talk mode is off: spoken answers are short again.";
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'drawSketch',
    description: "Draws a sketch and shows it in the owner's conversation with you (on their phone and in the chat), below this answer: how parts connect, a data flow, an architecture, a sequence of steps — whenever seeing it beats hearing it. Write one self-contained SVG: a viewBox about 1200 wide and landscape, drawn on a white background, labels of 16 px and more, boxes for the parts, labelled arrows with the real names (functions, queues, storage, protocols). No scripts, event handlers, links, external images or fonts. In your answer say in one sentence what it shows.",
    schema: {
      svg: z.string().describe(SKETCH_SVG),
      caption: z.string().optional().describe('A short caption shown with it'),
    },
    jsonSchema: {
      svg: { type: 'string', description: SKETCH_SVG },
      caption: { type: 'string', description: 'A short caption shown with it' },
    },
    required: ['svg'],
    handler: async ({ svg, caption }) => {
      const shown = await showSketch({ svg, caption });
      return `Shown to ${ownerFirstName()}: ${shown.url}`;
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
];
