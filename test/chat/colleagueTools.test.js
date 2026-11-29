// What a colleague's turn may use (assistant/tools/index.js, assistant/chatAgent.js): nothing outward, nothing that
// reads across the owner's chats or past, and no word in its prompt that it could: a mention from any contact must not
// reach writing tools under the owner's tokens or a search over the owner's other chats.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import { coreTools, dashTools, OUTWARD_TOOLS } from "../../assistant/tools/index.js";
import { buildContext } from "../../assistant/chatAgent.js";

getConfig().identity = { ownerName: "Alex Morgan", assistantName: "Kepler", language: "en", timezone: "UTC" };

const names = (tools) => tools.map((t) => t.name);
const ACROSS = ["searchTeamsHistory", "recallPast", "readTeamsChat", "listTeamsChats"];

test("a colleague's turn has no outward tool and nothing that reads across the owner's chats; the owner's channels keep them", () => {
  const core = names(coreTools());
  for (const n of [...OUTWARD_TOOLS, ...ACROSS]) assert.ok(!core.includes(n), n);
  for (const n of ["sessionAssign", "recallPast", "readRepoFile"]) assert.ok(names(dashTools()).includes(n), n);
});

// Ticket trackers, wikis, CI and clouds are the hub servers' and the plugins' (mcp/hub, plugins/): the owner's channels
// reach them through the owner's MCP servers, a colleague only through /mcp/read.
test("no Jira, Confluence, Jenkins or Azure tool is the core's own", () => {
  for (const n of names(dashTools())) assert.doesNotMatch(n, /jira|confluence|jenkins|azure/i, n);
});

// The owner's channels have every tool, and the assistant uses one only when needed: a voice turn without the repo
// tools would reach for them anyway and make something up.
test("a voice turn has every tool the dashboard has, a question about work or not", async () => {
  const dash = await buildContext("Hi", { chatId: "dashboard:owner", senderName: "Alex", skipMemory: true });
  const voice = await buildContext("Any other ideas?", { chatId: "dashboard:owner", senderName: "Alex", voice: true, skipMemory: true });
  assert.deepEqual([...voice.toolNames].sort(), [...dash.toolNames].sort());
  for (const n of ["readRepoFile", "grepRepo", "findRepoFiles", "recallPast"]) assert.ok(voice.toolNames.includes(n), n);
});

test("a colleague's prompt does not say the assistant reads the owner's chats", async () => {
  const teams = await buildContext("Hi", { chatId: "19:abc@unq.gbl.spaces", senderName: "Sam Rivera", skipMemory: true });
  const dash = await buildContext("Hi", { chatId: "dashboard:owner", senderName: "Alex", skipMemory: true });
  for (const prompt of [teams.fullPrompt, teams.staticPrompt]) assert.doesNotMatch(prompt, /searchTeamsHistory|readTeamsChat|through their account/);
});

test("the owner's prompts carry the owner's name and language, never a fixed one", async () => {
  const dash = await buildContext("Hi", { chatId: "dashboard:owner", senderName: "Alex", skipMemory: true });
  const voice = await buildContext("Hi", { chatId: "dashboard:owner", senderName: "Alex", voice: true, skipMemory: true });
  assert.match(voice.staticPrompt, /Alex is speaking to you/);
  assert.match(voice.staticPrompt, /Speak English/);
  assert.match(dash.staticPrompt, /One moment, let me look into that\./);
  assert.doesNotMatch(dash.dynamicContext, /Current weather/); // no home location: no weather
  assert.match(dash.dynamicContext, /convert to UTC/);
});

test("the sender's own profile in their turn holds what tailors the reply, not the owner's notes or the tone read in them", async () => {
  const { profileLines } = await import("../../assistant/profiles.js");
  const p = { displayName: "Sam Rivera", role: "Developer", language: "en", tonality: "impatient", knowledge: ["billing-service"], pinnedNotes: ["avoid before 10"], messageCount: 30 };
  const theirs = profileLines(p, { forThem: true }).join("\n");
  assert.match(theirs, /Role: Developer[\s\S]*Already knows: billing-service/);
  assert.doesNotMatch(theirs, /impatient|avoid before 10|notes:/);
  assert.match(profileLines(p).join("\n"), /Tonality: impatient[\s\S]*Alex's notes:\n- avoid before 10/); // the owner asking: all of it
});
