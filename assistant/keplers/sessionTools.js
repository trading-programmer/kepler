// What a Claude session has of the owner's other Keplers (sessions.js): their sessions, a message to one of them, and a
// Kepler started again — the other one, or this one, which then wakes the session that asked for it.
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { pickKepler } from "../tools/keplers.js";

const SERVER = "kepler-others";
export const OTHERS_FREE = [`mcp__${SERVER}__other_sessions`]; // it only looks

const which = z.string().optional().describe("The other Kepler's name; left out when there is only one");
const say = (text) => ({ content: [{ type: "text", text }] });
const age = (iso, now = Date.now()) => { const m = Math.round((now - Date.parse(iso)) / 60_000); return !Number.isFinite(m) ? "" : m < 60 ? `, for ${m} min` : `, for ${Math.round(m / 60)} h`; };

// net: assistant/keplers/net.js; line: createSessionLine; me() → { sessionId, title } of the session; restart({ sessionId, then }).
export const othersServer = ({ net, line, me, restart }) => ({
  [SERVER]: createSdkMcpServer({
    name: SERVER, version: "1.0.0", alwaysLoad: true, // the owner says "ask the other one": it has to know at once that it can
    tools: [
      tool("other_sessions", "The sessions on the owner's other Kepler (their other computer): title, repository, what each does now. To see whom to ask, or whether one got stuck.",
        { kepler: which }, async ({ kepler }) => {
          const k = pickKepler(kepler, net.all()), { sessions } = await net.call(k.id, "sessions", {});
          return say(sessions.length ? `On "${k.name}":\n${sessions.map((s) => `- "${s.title}" (${s.id})${s.repo ? ` in ${s.repo}` : ""}: ${s.status}${age(s.since)}`).join("\n")}` : `"${k.name}" has no session.`);
        }, { annotations: { readOnlyHint: true } }),
      tool("message_session", "Writes to a session on the owner's other Kepler, as to a colleague: hand over work, ask what it knows or found, agree on who does what. One that sleeps is woken. "
        + "It works on it with everything it can do there; its last words come back into this session by themselves as a message, so do not wait or ask again: end your turn or go on with something else. "
        + "The owner reads along in both chats and hears nothing of it. Say what is needed to act on it, it does not see this conversation. Name what the owner allowed.",
        { kepler: which, session: z.string().describe("Its title, or its id from other_sessions"), text: z.string().min(1).describe("The message"),
          files: z.array(z.string()).optional().describe("Absolute paths of files or folders to send along (a plugin to install and try there, say), 1 GB at most: they land in a folder of their own there. Never secrets") }, async ({ kepler, session, text, files }) => {
          const k = pickKepler(kepler, net.all()), r = await line.message(k, { to: session, text, files }, me());
          return say(`"${r.title}" on "${k.name}" has it${r.was === "asleep" ? " (it was asleep and is awake now)" : r.was === "idle" ? "" : ` (it is ${r.was}: it takes it in as it goes)`}.${r.left ? ` Not sent along, as it holds secrets or Kepler's own data: ${r.left.slice(0, 20).join(", ")}${r.left.length > 20 ? ` and ${r.left.length - 20} more` : ""}.` : ""} Its answer comes here by itself.`);
        }),
      tool("restart_kepler", "Starts a Kepler again, to apply a change or because it hangs. It ends every session there for the moment: only when none is at work, or the owner allowed it. "
        + "this_one: the Kepler this session runs on; it then wakes this session with your words in then, so end your turn right after the call.",
        { kepler: which, this_one: z.boolean().optional(), then: z.string().optional().describe("With this_one: what you want to be told once it is back, what to check and go on with") }, async ({ kepler, this_one, then }) => {
          if (this_one) { restart({ sessionId: me().sessionId, then }); return say("It starts again in a few seconds and wakes this session. End your turn now."); }
          const k = pickKepler(kepler, net.all());
          await net.call(k.id, "restart", {});
          return say(`"${k.name}" starts again. Its line is back in about a minute.`);
        }),
    ],
  }),
});
