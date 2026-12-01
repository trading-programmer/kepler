// Whether the knowledge tools answer the owner's questions: each question goes to the tool a session would use
// (atlas_lookup or knowledge_search, as mcp/knowledge-server.mjs answers them) on the live database, opened read-only,
// and its answer must hold what the repos say. No LLM: the search embeds its query with the configured provider,
// nothing else; no recall is counted, nothing is written, core/db.js is never imported (it migrates).
//
// The questions are the owner's own and name their systems: a JSON file under data/ (ignored by git), never committed.
// examples/eval/knowledge-questions.example.json shows the shape: { caller, questions: [{ tool, question, expect,
// flags }] } — caller: the folder a session would ask from (its repo and the repos beside it decide which facts it
// sees; null: none), expect: a pattern or a list of them that the answer must hold.
//
//   node scripts/eval-knowledge.mjs                    every question in data/eval/knowledge-questions.json
//   node scripts/eval-knowledge.mjs ISSUE-12           the ones whose question holds "ISSUE-12"
//   node scripts/eval-knowledge.mjs --questions <file> another set

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import axios from "axios";
import Database from "better-sqlite3";
import { config as dotenv } from "dotenv";
import { attachLiveAtlasGraph } from "../core/db/atlasGraph.js";
import { atlasLookup, callerOf, knowledgeSearch } from "../mcp/knowledgeTools.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const TOOLS = ["atlas", "search"];

// The question set, checked: a bad entry is named, not skipped.
export function readQuestions(file) {
  const set = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(set?.questions) || !set.questions.length) throw new Error(`${file}: { questions: [...] } with at least one question`);
  if (set.caller != null && typeof set.caller !== "string") throw new Error(`${file}: caller is a folder or null`);
  set.questions.forEach((q, i) => {
    const expect = [q?.expect].flat();
    if (!TOOLS.includes(q?.tool)) throw new Error(`${file}: question ${i + 1}: tool is one of ${TOOLS.join(", ")}`);
    if (typeof q.question !== "string" || !q.question.trim()) throw new Error(`${file}: question ${i + 1}: no question`);
    if (!expect.length || !expect.every((e) => typeof e === "string" && e)) throw new Error(`${file}: question ${i + 1}: expect is a pattern or a list of them`);
    for (const e of expect) new RegExp(e, q.flags ?? ""); // a broken pattern throws here, with its text
  });
  return { caller: set.caller ?? null, questions: set.questions };
}

// A question's score: the share of its patterns the answer holds (1: answered), and the ones it misses.
export function scoreAnswer(text, { expect, flags = "" }) {
  const patterns = [expect].flat();
  const missed = patterns.filter((p) => !new RegExp(p, flags).test(text));
  return { score: (patterns.length - missed.length) / patterns.length, missed };
}

// Each question asked as a session asks it. embed(query): its vector (a failure leaves the search without its
// semantic part, as in a session). [{ tool, question, score, missed, text }], in the set's order.
export async function evaluate(db, questions, { caller = null, embed }) {
  const out = [];
  for (const q of questions) {
    let text;
    try {
      text = q.tool === "atlas"
        ? atlasLookup(db, q.question, { caller }).text
        : (await knowledgeSearch(db, q.question, { caller, embed, post: async () => {} })).text;
    } catch (e) {
      text = `THREW: ${e.message}`;
    }
    out.push({ tool: q.tool, question: q.question, ...scoreAnswer(text, q), text });
  }
  return out;
}

// The query's vector in the facts' space, as the knowledge MCP server embeds it: the configured provider and model.
function embedder(config) {
  const { provider = "voyage", model } = config.embeddings ?? {};
  return async (query) => {
    if (provider !== "voyage") throw new Error(`query embeddings with the "${provider}" provider are not supported here yet`);
    const key = process.env.VOYAGE_API_KEY;
    if (!key) throw new Error("VOYAGE_API_KEY is not set");
    for (let i = 0; ; i++) {
      try {
        const res = await axios.post("https://api.voyageai.com/v1/embeddings", { input: [query], model: model || "voyage-3-lite" },
          { headers: { Authorization: `Bearer ${key}` }, timeout: 15_000 });
        return res.data.data[0].embedding;
      } catch (e) {
        if (e.response?.status !== 429 || i >= 3) throw e;
        await new Promise((r) => setTimeout(r, 21_000)); // a free tier's three a minute
      }
    }
  };
}

async function main(argv) {
  const at = argv.indexOf("--questions");
  const file = at >= 0 ? path.resolve(argv[at + 1] ?? "") : path.join(ROOT, "data", "eval", "knowledge-questions.json");
  const only = argv.filter((a, i) => a !== "--questions" && argv[i - 1] !== "--questions")[0];
  if (!fs.existsSync(file)) throw new Error(`no question set at ${file} — copy examples/eval/knowledge-questions.example.json there and write your own`);
  const set = readQuestions(file);
  // Secrets as the knowledge MCP server loads them: the environment, then .env, then data/secrets.env.
  dotenv({ path: path.join(ROOT, ".env"), quiet: true });
  dotenv({ path: path.join(ROOT, "data", "secrets.env"), quiet: true });
  const configFile = path.join(ROOT, "data", "config.json");
  const config = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, "utf8")) : {};

  const db = new Database(path.join(ROOT, "data", "kepler.db"), { readonly: true, fileMustExist: true });
  try {
    attachLiveAtlasGraph(db);
    const caller = set.caller ? callerOf(set.caller) : null;
    const results = await evaluate(db, set.questions.filter((q) => !only || q.question.includes(only)), { caller, embed: embedder(config) });
    for (const r of results) {
      const verdict = r.score === 1 ? "PASS" : r.score > 0 ? "PART" : "FAIL";
      console.log(`${verdict}  ${r.score.toFixed(2)}  ${r.tool.padEnd(6)} ${r.question}${r.score === 1 ? "" : `\n      missed ${r.missed.map((p) => `/${p}/`).join(", ")}; got: ${r.text.replace(/\s+/g, " ").slice(0, 220)}`}`);
    }
    const answered = results.filter((r) => r.score === 1).length, score = results.reduce((s, r) => s + r.score, 0);
    console.log(`\n${answered} of ${results.length} answered, score ${score.toFixed(2)} of ${results.length}`);
    return answered === results.length;
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).then((ok) => process.exit(ok ? 0 : 1), (e) => { console.error(e.message); process.exit(2); });
}
