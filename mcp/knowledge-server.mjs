// mcp/knowledge-server.mjs — stdio MCP server `kepler-knowledge`, exposing Kepler's knowledge net and atlas to
// interactive Claude Code sessions (registered user-scope: scripts/install-mcp.mjs; one per session, unlike mcp/hub's
// shared servers).
//
// Deliberately standalone: opens the SQLite READ-ONLY and duplicates the two
// small query paths instead of importing core/db.js — that module runs schema
// migrations and pruning at import time, which a side-car process must never
// do. The knowledge and atlas tools work whether or not the Kepler server is running; the deck and Holodeck
// tools post to it (KEPLER_URL, default http://127.0.0.1:8081). Its working directory is the session's, so every
// Kepler file is read by its absolute path.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import Database from "better-sqlite3";
import axios from "axios";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { config as dotenv } from "dotenv";
import { attachLiveAtlasGraph } from "../core/db/atlasGraph.js";
import { callerOf, atlasData, atlasLookup, changesWith, unitOfPath, excerptFor, factsOfUnit, factsByEntity, factLabel, knowledgeSearch, LISTED_FACT_CHARS, TICKET, ticketInCode, hologramText, aliasOf, KEPLER_URL } from "./knowledgeTools.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Secrets as core/secrets.js loads them: the real environment wins, then a .env at the repo root, then data/secrets.env.
dotenv({ path: path.join(ROOT, ".env"), quiet: true });
dotenv({ path: path.join(ROOT, "data", "secrets.env"), quiet: true });

// The owner's config, read once (no core/config.js: it reads data/config.json relative to the working directory).
const CONFIG_FILE = path.join(ROOT, "data", "config.json");
const CONFIG = fs.existsSync(CONFIG_FILE) ? JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")) : {};
// How the tools name the assistant, the owner and the language the owner reads, in their descriptions.
const NAME = CONFIG.identity?.assistantName?.trim() || "Kepler";
const OWNER = CONFIG.identity?.ownerName?.trim().split(/\s+/)[0] || "the user";
const OWNERS = `${OWNER}'s`;

// The repo of the session that runs this server (null outside one): its facts come first, others' stay out.
const CALLER = callerOf(process.cwd());

// The atlas's graph is a file of its own beside kepler.db (core/db/atlasGraph.js), attached as Kepler attaches it.
function openDb() {
  const db = new Database(path.join(ROOT, "data", "kepler.db"), { readonly: true, fileMustExist: true });
  attachLiveAtlasGraph(db);
  return db;
}

// Person keys carry full names (person:<Full Name>) and callers rarely know a
// key exactly: an exact key wins (any case), else a first name or part of a
// key or name, within the kind when one is given.
function resolveEntityKeys(db, input) {
  const exact = db.prepare("SELECT key FROM entities WHERE key = ? COLLATE NOCASE").all(input);
  if (exact.length) return exact.map(e => e.key);
  // A name made an alias of another (assistant/entityAliases.js): the one its facts carry now.
  const canonical = aliasOf(db, input);
  if (canonical) return [canonical];
  const m = /^([a-z]+):(.+)$/i.exec(input);
  const [kind, part] = m ? [m[1].toLowerCase(), m[2]] : [null, input];
  return db.prepare(`
    SELECT key FROM entities
    WHERE (? IS NULL OR kind = ?) AND (name LIKE '%' || ? || '%' OR key LIKE '%' || ? || '%')
    ORDER BY factCount DESC LIMIT 8
  `).all(kind, kind, part, part).map(e => e.key);
}

// The query's vector in the facts' space: the embeddings provider and model the owner configured. A failure is
// thrown, and knowledge_search says that its semantic part is unavailable.
async function embedQuery(query) {
  const { provider = "voyage", model } = CONFIG.embeddings ?? {};
  if (provider !== "voyage") throw new Error(`query embeddings with the "${provider}" provider are not supported by the knowledge MCP server yet`);
  const key = process.env.VOYAGE_API_KEY;
  if (!key) throw new Error("VOYAGE_API_KEY is not set");
  const res = await axios.post(
    "https://api.voyageai.com/v1/embeddings",
    { input: [query], model: model || "voyage-3-lite" },
    { headers: { Authorization: `Bearer ${key}` }, timeout: 15_000 },
  );
  return res.data.data[0].embedding;
}

// Each call of the four atlas and knowledge tools goes to Kepler (knowledge_calls, GET
// /api/knowledge/calls): what sessions ask and how much comes back. Kepler may be down; the answer
// never waits for the report.
async function answered(tool, input, work) {
  const t0 = Date.now();
  const report = (call) => axios.post(`${KEPLER_URL}/api/knowledge/calls`, { tool, cwd: process.cwd(), input, ms: Date.now() - t0, ...call }, { timeout: 3000 })
    .catch((e) => console.error(`[knowledge] ${tool}: call not reported (${e.message})`));
  // A call that throws is reported too, with why: a failing tool must show up in the knowledge station.
  let result;
  try { result = await work(); } catch (e) {
    report({ chars: 0, empty: true, error: e.message });
    throw e;
  }
  // hint: what atlas_changes_with said changes along — Kepler keeps it for the atlas's scoring (this database is read-only).
  const { text, empty = false, hint } = result;
  report({ chars: text.length, empty, ...(hint && { hint }) });
  return { content: [{ type: "text", text }] };
}

const server = new McpServer({ name: "kepler-knowledge", version: "1.0.0" });

server.registerTool("knowledge_search", {
  description: `Search ${NAME}'s knowledge net — facts mined from ${OWNERS} past coding sessions, chats and code changes, linked to entities (repos, tickets, people, services, pipelines). Use it before digging into a problem a past session may already have solved: root causes, gotchas, decisions, infra quirks. Facts about repos outside the session's workspace (its own repo and the repos beside it) are left out.`,
  inputSchema: { query: z.string().describe("Topic, ticket key, repo/service name, or free text") },
}, ({ query }) => answered("knowledge_search", { query }, async () => {
  const db = openDb();
  try {
    return await knowledgeSearch(db, query, { caller: CALLER, embed: embedQuery, post: (url, body, opts) => axios.post(url, body, opts) });
  } finally {
    db.close();
  }
}));

server.registerTool("knowledge_entity", {
  description: `List an entity's facts from ${NAME}'s knowledge net by key (e.g. 'repo:billing-service', 'ticket:PROJ-123', 'person:<Full Name>', a code unit 'code:<repo>/<path>'; a first name or part of a key resolves too), or browse the strongest entities when called with an empty key.`,
  inputSchema: { key: z.string().describe("Entity key, first name or part of a key, or '' to list the top entities") },
}, ({ key }) => answered("knowledge_entity", { key }, async () => {
  const db = openDb();
  try {
    if (!key.trim()) {
      const top = db.prepare("SELECT key, factCount FROM entities ORDER BY factCount DESC LIMIT 30").all();
      return { text: top.map(e => `${e.key}: ${e.factCount}`).join("\n") };
    }
    // A code unit (as atlas_lookup and the net name it) is no entity: its facts are the ones the atlas links to it.
    if (/^code:/i.test(key.trim())) {
      const unit = key.trim();
      const facts = factsOfUnit(db, unit).map(f => excerptFor(f, unit.split("/").pop(), LISTED_FACT_CHARS));
      return facts.length ? { text: `## ${unit}\n${facts.map(f => `- ${f}`).join("\n")}` } : { text: `No facts linked to ${unit}.`, empty: true };
    }
    const keys = resolveEntityKeys(db, key.trim());
    if (!keys.length) {
      // A ticket no fact names may still be known to the atlas and the commits.
      const ticket = key.trim().replace(/^ticket:/i, "").toUpperCase();
      const inCode = TICKET.test(ticket) ? ticketInCode(db, ticket) : null;
      if (inCode) return { text: `No fact names ${ticket}; the atlas and the commits do:\n${inCode}` };
      return { text: `No entity matches ${key}.`, empty: true };
    }
    if (keys.length > 1) return { text: `Several entities match ${key} — call again with one key:\n${keys.map(k => `- ${k}`).join("\n")}` };
    const facts = factsByEntity(db, keys[0], 15).map(f => `${factLabel(f)} ${excerptFor(f.content, keys[0].replace(/^[a-z]+:/, ""), LISTED_FACT_CHARS)}`);
    // A ticket or a colleague: the code their commits changed (the atlas).
    const code = /^(ticket|person):/.test(keys[0])
      ? db.prepare("SELECT node, commits, lastAt FROM atlas_changed WHERE entity = ? ORDER BY weight DESC LIMIT 8").all(keys[0]) : [];
    const codeLine = code.length ? `code ${keys[0].startsWith("person:") ? "they worked on" : "it changed"}: ${code.map(c => `${c.node.slice(5)} (${c.commits} commits, last ${c.lastAt})`).join("; ")}\n` : "";
    return facts.length || code.length ? { text: `## ${keys[0]}\n${codeLine}${facts.map(f => `- ${f}`).join("\n")}` } : { text: `No facts for ${keys[0]}.`, empty: true };
  } finally {
    db.close();
  }
}));

server.registerTool("atlas_lookup", {
  description: `Where things live in ${OWNERS} repos and what belongs together: the atlas ${NAME} learns from the code's history and wiring — units (projects, packages, Terraform directories, pipeline files) with repo path, the files in them the query names, what they are, the part of the system they belong to, what usually changes with them, what they reference, the tickets and people that changed them, and what the knowledge net recorded. Use it to orient before searching a repo you don't know by heart; confirm details in the code.`,
  inputSchema: {
    query: z.string().describe("Unit, feature or concept, e.g. 'invoice export' or 'login retry'"),
    repo: z.string().optional().describe("The repo to prefer, e.g. 'web-app' (default: the session's own); units elsewhere still show"),
  },
}, ({ query, repo }) => answered("atlas_lookup", { query, repo }, async () => {
  const db = openDb();
  try {
    return atlasLookup(db, query, { repo, caller: CALLER });
  } finally {
    db.close();
  }
}));

server.registerTool("atlas_changes_with", {
  description: `Which other parts of ${OWNERS} repos usually change together with the given files — learned from how the code changed (tickets, commits) in the atlas. Call it when a change is planned or done, before opening a PR: name the likely missing places with their evidence. Paths absolute, repo-relative ('api/…' in the session's repo, or 'billing-service/src/…') or relative to the session's folder.`,
  inputSchema: { paths: z.array(z.string()).describe("Files or folders being changed") },
}, ({ paths }) => answered("atlas_changes_with", { paths }, async () => {
  const db = openDb();
  try {
    const { units, live } = atlasData(db);
    const keys = [...new Set(paths.map(p => unitOfPath(db, p, process.cwd(), CALLER)).filter(Boolean))];
    if (!keys.length) return { text: "None of these paths is in the atlas.", empty: true };
    const name = (k) => units.get(k)?.name ?? k.slice(5);
    const predicted = changesWith(db, keys, 10, live);
    const along = predicted.map(x => `- ${name(x.key)} [${x.key.slice(5)}] — changed together ${x.together}×`);
    return {
      text: `Touched: ${keys.map(k => k.slice(5)).join(", ")}\nUsually changes too, strongest first:\n${along.join("\n") || "- nothing the history ties to it"}`,
      hint: { query: keys, predicted: predicted.map(x => x.key) },
    };
  } finally {
    db.close();
  }
}));

server.registerTool("handoff_card", {
  description: `Hand a step over to ${OWNER} as one card in ${NAME}'s Session Deck instead of a long chat reply: the result in one line, at most 3 things done, the ONE question you need answered, 2-4 short answer options. Call it as the last action of a turn that needs their decision, then end the turn with one short line. The answer wakes this session as a hook message; if they type in the chat instead, the card is dropped. Needs ${NAME} running at ${KEPLER_URL}.`,
  inputSchema: {
    result: z.string().describe("What came out of this step, one line"),
    done: z.array(z.string()).max(3).describe("At most 3 short items that were done"),
    question: z.string().describe(`The one question ${OWNER} has to answer`),
    options: z.array(z.string()).max(4).describe("2-4 short answer options; a free answer can be typed too"),
    urgent: z.boolean().optional().describe(`Rare. Only when the question blocks your work AND cannot wait (production down, a deadline today): ${NAME} reaches ${OWNER} as urgently as it can. Default false: a push and the deck card.`),
  },
}, async ({ result, done, question, options, urgent }) => {
  try {
    const res = await axios.post(`${KEPLER_URL}/api/deck/cards`, { cwd: process.cwd(), result, done, question, options, urgent: urgent === true }, { timeout: 5000 });
    return { content: [{ type: "text", text: `Session Deck card ${res.data.id} shown to ${OWNER}. End the turn now with one short line; the answer arrives as a hook message.` }] };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: `Session Deck not reachable (${e.message}) — ask the question in the chat instead.` }] };
  }
});

// ---- the Holodeck (assistant/holodeck/, plugin "holodeck") ------------------------------------
// A session draws on the orbit's Holodeck and passes what it knows from the code as the brief; the designer takes it
// as given. The orbit opens its station for every build and change.

const HOLODECK = `${KEPLER_URL}/api/holodeck`;
const holoFailed = (e) => ({
  isError: true,
  content: [{ type: "text", text: e.response ? `The Holodeck refused: ${e.response.data?.error ?? e.message}` : `${NAME} is not reachable at ${KEPLER_URL} (${e.message}).` }],
});

server.registerTool("holodeck_build", {
  description: `Draw something on the Holodeck, the orbit's 3D station in ${NAME}: a new hologram, streamed part by part — a system (software, services: its components and the flows between them) or an object (a physical thing, a figure). Use it when ${OWNER} asks to draw, show or build something on the Holodeck. Pass what you know from the code or this conversation as brief — the components with their real names, what each does, how they are wired, the entry points — and the hologram is drawn from that instead of general knowledge. Returns at once with the hologram's id; it assembles in the orbit over the next 10-40 s. To add to it or connect its parts later: holodeck_change with that id. Needs ${NAME} running at ${KEPLER_URL} with the Holodeck plugin on.`,
  inputSchema: {
    subject: z.string().max(160).describe(`What to draw, short: '${NAME} as a figure', 'the Holodeck's architecture', 'Kafka'`),
    brief: z.string().max(8000).optional().describe("What the drawing should show that you know: its components by their real names, what each does, how they are wired, entry points. Facts, not instructions about looks."),
    lens: z.enum(["auto", "system", "object"]).optional().describe("system: components and flows; object: a physical thing or a figure; auto (default) decides"),
  },
}, async ({ subject, brief, lens }) => {
  try {
    const { id } = (await axios.post(HOLODECK, { subject, brief, lens: lens ?? "auto" }, { timeout: 10_000 })).data;
    return { content: [{ type: "text", text: `Hologram ${id} is being built in the orbit's Holodeck; it assembles there over the next seconds. Keep this id for holodeck_change and holodeck_look.` }] };
  } catch (e) {
    return holoFailed(e);
  }
});

server.registerTool("holodeck_change", {
  description: `Change a hologram on the Holodeck: add components to it, connect its parts or take some away — 'draw the Holodeck's architecture in as a closed system', 'connect the two through the API's entry points', 'add an oxygen atom', 'remove the oxygen'. The Holodeck's designer sees the hologram as it stands and adds only what the change asks; nothing is built again. Pass the id holodeck_build gave you to stay on your hologram (left out: the one the Holodeck shows), and as brief what you know that the new parts or links should show (real names, entry points, wiring). Returns at once; the new parts appear over the next seconds. holodeck_look shows what is on it.`,
  inputSchema: {
    change: z.string().max(400).describe("What to add, connect or take away, in plain words"),
    id: z.string().optional().describe("The hologram's id from holodeck_build; left out: the one the Holodeck shows"),
    brief: z.string().max(8000).optional().describe("What you know that the change should show: components, real names, entry points, wiring"),
  },
}, async ({ change, id, brief }) => {
  try {
    const url = id ? `${HOLODECK}/${encodeURIComponent(id)}/changes` : `${HOLODECK}/changes`;
    const r = (await axios.post(url, { change, brief }, { timeout: 10_000 })).data;
    return { content: [{ type: "text", text: `The change goes into "${r.title}" (id ${r.id}); its parts appear in the Holodeck over the next seconds. holodeck_look shows what came of it.` }] };
  } catch (e) {
    return holoFailed(e);
  }
});

server.registerTool("holodeck_look", {
  description: "What a hologram on the Holodeck shows: its groups and parts by id and name, the links between them, the changes made so far and what came of each. Use it before connecting parts, or to see whether a change came through. Left without an id: the one the Holodeck shows.",
  inputSchema: { id: z.string().optional().describe("The hologram's id; left out: the one the Holodeck shows") },
}, async ({ id }) => {
  try {
    const h = (await axios.get(id ? `${HOLODECK}/${encodeURIComponent(id)}` : `${HOLODECK}/shown`, { timeout: 10_000 })).data;
    return { content: [{ type: "text", text: hologramText(h) }] };
  } catch (e) {
    return holoFailed(e);
  }
});

await server.connect(new StdioServerTransport());
