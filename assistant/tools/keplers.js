// assistant/tools/keplers.js — the owner's other Keplers (assistant/keplers/): a question to one, a message for the owner
// there, a piece of work there. Which there are and what each knows comes with every turn (keplersBlock).

import { z } from "zod";
import { keplers } from "../keplers/current.js";

const WAIT_MS = 75_000; // who asked by voice waits no longer: what takes more follows in the chat

// The one meant, by its name or a piece of it; none named: the only one there is.
export function pickKepler(name, all = keplers().all()) {
  if (!all.length) throw new Error("no other Kepler is paired: Settings › Phone & remote › Other Keplers");
  const want = String(name ?? "").trim().toLowerCase(), names = all.map((k) => `"${k.name}"`).join(", ");
  const hits = !want ? all : all.some((k) => k.name.toLowerCase() === want) ? all.filter((k) => k.name.toLowerCase() === want) : all.filter((k) => k.name.toLowerCase().includes(want) || want.includes(k.name.toLowerCase()));
  if (hits.length !== 1) throw new Error(hits.length ? `which one: ${names}?` : `no Kepler is called "${name}"; there are: ${names}`);
  if (!hits[0].connected) throw new Error(`"${hits[0].name}" cannot be reached right now${hits[0].why ? ` (${hits[0].why})` : ""}: tell the owner, do not answer in its place`);
  return hits[0];
}
const send = async (does, kepler, text) => {
  const k = pickKepler(kepler), r = await keplers().call(k.id, does, { text, waitMs: WAIT_MS }, { firstMs: WAIT_MS + 15_000 });
  return { k, r };
};
const answered = ({ k, r }) => (r.running ? `"${k.name}" is still working on it. What comes of it is noted here and in your context then, not told by itself: say that they can ask you for it later, and do not ask there again.` : `"${k.name}" answers:\n${r.text}`);

const which = z.string().optional().describe("the other Kepler's name; may be left out when there is only one");
const common = { ownerOnly: true, dashboardOnly: false, fastLane: true, required: ["text"], condition: () => !!keplers() };
const whichJson = { type: "string", description: "the other Kepler's name; may be left out when there is only one" };

export default [
  {
    ...common,
    name: "keplerAsk",
    description: "Asks another Kepler of the owner's (listed in your context) what only it can know: its repositories, its tickets, its chats, its calendar. It thinks for itself, reads and answers; nothing changes there. Say in one short sentence that you ask it, then call this. Also for a follow-up to what it answered.",
    schema: { kepler: which, text: z.string().min(1).describe("the question, complete in itself: it does not see this conversation") },
    jsonSchema: { kepler: whichJson, text: { type: "string", description: "the question, complete in itself: it does not see this conversation" } },
    handler: async ({ kepler, text }) => answered(await send("ask", kepler, text)),
  },
  {
    ...common,
    name: "keplerTell",
    description: "Leaves the owner a message on another Kepler of theirs, word for word (\"tell the work laptop …\"): it shows up in the chat there, without a sound. Nobody thinks about it and nothing is done with it. Only when the owner asks for it.",
    schema: { kepler: which, text: z.string().min(1).describe("the message, as the owner will read it there") },
    jsonSchema: { kepler: whichJson, text: { type: "string", description: "the message, as the owner will read it there" } },
    handler: async ({ kepler, text }) => { const { k } = await send("tell", kepler, text); return `"${k.name}" has the message.`; },
  },
  {
    ...common,
    name: "keplerDo",
    description: "Has another Kepler of the owner's do something there: start a build, change a file, send something. It works as if the owner had asked it on that computer. Only when the owner clearly asks for it, and only where your context says it takes work from here.",
    schema: { kepler: which, text: z.string().min(1).describe("what it is to do, complete in itself: it does not see this conversation") },
    jsonSchema: { kepler: whichJson, text: { type: "string", description: "what it is to do, complete in itself: it does not see this conversation" } },
    handler: async ({ kepler, text }) => answered(await send("act", kepler, text)),
  },
];
