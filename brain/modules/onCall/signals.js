// brain/modules/onCall/signals.js — what a signal is and how the watcher reads one. A signal is a read-only call
// the watcher repeats without an LLM, plus what to take from its answer; a round writes it (rounds.js), Kepler
// proves it by running it once.
//
//   source   { type: "mcp", server, tool, args }            a reading MCP tool of the owner's Claude setup (mcp.js)
//            { type: "plugin", tool, args }                 a reading tool of an active Kepler plugin (mcp.js)
//            { type: "feed", feed: "github_runs", match }     Kepler's own record of the watched repos' workflow runs
//                                                             (the GitHub plugin); match: { name, repo, event } —
//                                                             substrings, any if left out
//            { type: "http", url, headers }                   GET only; a header's value only as "env:<VARIABLE>"
//   measure  health: { count: "<path>" }    the length of the list at the path of the answer ("" = the answer)
//                    { value: "<path>" }    the number at the path
//                    { matches: "<regex>" } how often the regex matches the answer's text (case-insensitive)
//                    { failed: true }       http: 1 when the answer is no 2xx/3xx or none comes, else 0
//                    { latencyMs: true }    http: how long the answer took
//            change: { list: "<path>", id: "<field>", at: "<field>", title: "<field>" }  the events in the answer

import db from "../../../core/db/connection.js";

const HTTP_TIMEOUT_MS = 20_000;
const FEEDS = new Set(["github_runs"]);
const SOURCES = ["mcp", "plugin", "feed", "http"];
const HEALTH_MEASURES = ["count", "value", "matches", "failed", "latencyMs"];

export const at = (obj, p) => (p ? String(p).split(".").reduce((o, k) => (o == null ? o : o[k]), obj) : obj);

// Where a source reads from, as one key: what the watcher counts unreachable sources by and the station shows.
export function sourceKey(src) {
  if (src.type === "mcp") return src.server;
  if (src.type === "plugin") return `kepler:${src.tool}`;
  if (src.type === "feed") return src.feed;
  return new URL(src.url).host;
}

const regexProblem = (r) => {
  try { new RegExp(String(r), "gi"); return null; } catch (e) { return `matches is no regular expression: ${e.message}`; }
};

// What is wrong with a proposed signal, or null.
export function specProblem(s) {
  if (!s || typeof s !== "object") return "no signal";
  if (!String(s.name ?? "").trim()) return "no name";
  if (!["health", "change"].includes(s.kind)) return "kind is health or change";
  const src = s.source ?? {}, m = s.measure ?? {};
  if (!SOURCES.includes(src.type)) return `source type is ${SOURCES.join(", ")}`;
  if (src.type === "mcp" && !(src.server && src.tool)) return "an mcp source needs server and tool";
  if (src.type === "plugin" && !src.tool) return "a plugin source needs tool";
  if (src.type === "feed" && !FEEDS.has(src.feed)) return `feeds: ${[...FEEDS].join(", ")}`;
  if (src.type === "http") {
    if (!/^https?:\/\//.test(src.url ?? "")) return "an http source needs a url";
    if (Object.values(src.headers ?? {}).some((v) => !/^env:[A-Za-z_][A-Za-z0-9_]*$/.test(String(v)))) return 'a header value only as "env:<VARIABLE>"';
  }
  if (s.kind === "health") {
    const ways = HEALTH_MEASURES.filter((k) => k in m);
    if (ways.length !== 1) return `a health measure is one of ${HEALTH_MEASURES.join(", ")}`;
    if ((m.failed || m.latencyMs) && src.type !== "http") return "failed and latencyMs are for http sources";
    if ("matches" in m) return regexProblem(m.matches);
  } else if (!(src.type === "feed" || ("list" in m && m.id))) return "a change measure needs list and id";
  return null;
}

// The watched repos' finished workflow runs of the last week (the GitHub plugin keeps them), as change events.
function githubRuns(match = {}) {
  const like = (v) => (v ? `%${String(v).toLowerCase()}%` : "%");
  return db.prepare(`SELECT repo, run_id, name, conclusion, event, updated_at FROM github_runs WHERE status = 'completed'
    AND lower(name) LIKE ? AND lower(repo) LIKE ? AND lower(COALESCE(event, '')) LIKE ? AND updated_at >= ? ORDER BY updated_at`)
    .all(like(match.name), like(match.repo), like(match.event), new Date(Date.now() - 7 * 86_400_000).toISOString())
    .map((r) => ({ id: `${r.repo}#${r.run_id}`, at: r.updated_at, title: `${r.repo}: ${r.name} (${r.conclusion}${r.event ? `, ${r.event}` : ""})` }));
}

async function httpGet(src) {
  const headers = Object.fromEntries(Object.entries(src.headers ?? {}).map(([k, v]) => [k, process.env[String(v).slice(4)] ?? ""]));
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
  try {
    const res = await fetch(src.url, { method: "GET", headers, signal: controller.signal });
    return { ok: res.status < 400, ms: Date.now() - started };
  } catch {
    return { ok: false, ms: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

// One reading: { value } for health, { events: [{ id, at, title }] } for change. Throws when the source fails.
export async function readSignal(signal, { session }) {
  const { source: src, measure: m } = signal.spec;
  if (src.type === "feed") return { events: githubRuns(src.match) };
  if (src.type === "http") {
    const r = await httpGet(src);
    return { value: m.failed ? (r.ok ? 0 : 1) : r.ms };
  }
  const answer = src.type === "plugin" ? await session.plugin(src.tool, src.args ?? {}) : await session.call(src.server, src.tool, src.args ?? {});
  if (signal.kind === "change") {
    const list = at(answer, m.list);
    if (!Array.isArray(list)) throw new Error(`no list at "${m.list}"`);
    return { events: list.map((e) => ({ id: at(e, m.id), at: m.at ? at(e, m.at) : null, title: m.title ? String(at(e, m.title) ?? "") : null })).filter((e) => e.id != null) };
  }
  if ("matches" in m) {
    const text = typeof answer === "string" ? answer : JSON.stringify(answer);
    return { value: (text.match(new RegExp(String(m.matches), "gi")) ?? []).length };
  }
  if ("count" in m) {
    const list = at(answer, m.count);
    if (!Array.isArray(list)) throw new Error(`no list at "${m.count}"`);
    return { value: list.length };
  }
  const v = Number(at(answer, m.value));
  if (!Number.isFinite(v)) throw new Error(`no number at "${m.value}"`);
  return { value: v };
}
