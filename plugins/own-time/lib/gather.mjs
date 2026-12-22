// What lies around the assistant in its own time, laid out as files in a room of its own: the owner's conversations in
// their wording, a folder a day; what Kepler recorded; its own source. A copy with the secrets blacked out, so it can
// read freely and nothing it touches is the real thing. Runs as a process of its own (transcripts are hundreds of MB):
//   node gather.mjs <job.json>
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import { scrubSecrets } from "../../../core/scrub.js";

const LONGEST = 5000; // a message longer than this is cut: a pasted log is no conversation
const SKIP_CODE = new Set(["node_modules", "data", "logs", ".git", "vendor", "build", ".gradle", ".vscode", ".idea"]);
const CODE_FILE = /\.(js|mjs|cjs|json|md|html|css|kt|kts|ps1|cs|py|sh|yml|yaml|xml|svg)$/i;
const CODE_MAX = 400_000;

// Kepler's own secrets and connection strings go in scrubSecrets; here what people paste into a conversation: tokens by
// their shape, private keys, whatever is assigned to a password or a key.
const TOKENS = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|sk-[\w-]{20,}|xox[abprs]-[\w-]{10,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{30,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,})|[\w.~-]{3}\dQ~[\w.~-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
const clean = (t) => scrubSecrets(t).replace(TOKENS, "[REDACTED]")
  .replace(/((?:password|passwd|pwd|secret|token|api[_-]?key|accountkey|sharedaccesssignature|sig)["']?\s*[:=]\s*["']?)[^\s"'&;,]{12,}/gi, "$1[REDACTED]");
// What the harness put between the owner's words.
const own = (t) => t.replace(/<(system-reminder|task-notification|local-command-[\w-]+)>[\s\S]*?<\/\1>/g, "").replace(/\[Image: source: [^\]]+\]/g, "[picture]").trim();
const textOf = (c) => (typeof c === "string" ? c : (c ?? []).filter((b) => b.type === "text").map((b) => b.text).join("\n"));

export function localStamp(tz) {
  const f = new Intl.DateTimeFormat("sv-SE", { timeZone: tz, dateStyle: "short", timeStyle: "short" }); // 2026-12-21 17:05
  return (ts) => f.format(typeof ts === "number" ? ts : Date.parse(ts));
}

// One transcript's messages of the owner and Claude in the window; the sub-agents', the harness's and tool output left out.
export async function messagesOf(file, { from, to }) {
  const out = [];
  for await (const line of readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity })) {
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) continue;
    const at = /"timestamp":"([^"]+)"/.exec(line)?.[1];
    if (at && (at < from || at > to)) continue;
    let m;
    try { m = JSON.parse(line); } catch { continue; } // the last line of a session still being written
    if (!m.timestamp || m.timestamp < from || m.timestamp > to || m.isSidechain || m.isMeta || m.isCompactSummary || !["user", "assistant"].includes(m.type)) continue;
    const text = own(textOf(m.message?.content));
    if (text) out.push({ at: m.timestamp, mine: m.type === "user", text: text.length > LONGEST ? `${text.slice(0, LONGEST)} […]` : text });
  }
  return out;
}

function copyCode(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (SKIP_CODE.has(e.name) || e.name.startsWith(".env")) continue;
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyCode(a, b);
    else if (e.isFile() && CODE_FILE.test(e.name) && fs.statSync(a).size <= CODE_MAX) fs.copyFileSync(a, b);
  }
}

/**
 * job: { room, from, to (ISO), tz, owner, assistant, projectsDir, projects (folder names), dbFile, logsDir, codeRoot,
 * chat: [{ ts, question, reply }] }. Everything in the room but the notebook is made afresh. → what lies there, counted.
 */
export async function gather(job) {
  const { room, from, to, owner, assistant } = job, stamp = localStamp(job.tz);
  for (const d of ["conversations", "traces", "kepler"]) fs.rmSync(path.join(room, d), { recursive: true, force: true });
  const traces = path.join(room, "traces");
  fs.mkdirSync(path.join(traces, "logs"), { recursive: true });
  fs.mkdirSync(path.join(room, "conversations"), { recursive: true });
  fs.mkdirSync(path.join(room, "notebook"), { recursive: true });

  let conversations = 0;
  const alone = []; // a prompt nobody answered twice: mostly Kepler's own runs
  for (const project of job.projects) {
    const dir = path.join(job.projectsDir, project);
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".jsonl"))) {
      const file = path.join(dir, f);
      if (fs.statSync(file).mtime.toISOString() < from) continue;
      const ms = await messagesOf(file, job), asked = ms.filter((m) => m.mine);
      if (!asked.length) continue;
      const name = project.replace(/^[a-z]--/i, "").replace(/^Git-/, "");
      if (asked.length < 2) { alone.push(`${stamp(asked[0].at)} | ${name} | ${clean(asked[0].text).replace(/\s+/g, " ").slice(0, 160)}`); continue; }
      const days = new Map();
      for (const m of ms) { const at = stamp(m.at), day = at.slice(0, 10); if (!days.has(day)) days.set(day, []); days.get(day).push({ ...m, at: at.slice(11) }); }
      for (const [day, list] of days) {
        const folder = path.join(room, "conversations", day);
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(path.join(folder, `${list[0].at.replace(":", "")}-${name}-${f.slice(0, 6)}.md`), list.map((m) => `## ${m.at} ${m.mine ? owner : "Claude"}\n${clean(m.text)}`).join("\n\n"));
        conversations++;
      }
    }
  }
  const put = (name, text) => fs.writeFileSync(path.join(traces, name), text || "(nothing in these days)");
  put("runs-with-one-prompt.txt", alone.sort().join("\n"));
  put("chat-with-me.md", job.chat.filter((e) => e.ts >= from && e.ts <= to).map((e) => [`## ${stamp(e.ts)}`, e.question && `${owner}: ${clean(e.question)}`, `${assistant}: ${clean(e.reply ?? "")}`].filter(Boolean).join("\n")).join("\n\n"));

  const db = new Database(job.dbFile, { readonly: true, fileMustExist: true });
  try {
    const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
    const lines = (table, sql, line) => (has(table) ? db.prepare(sql).all(from, to).map((r) => clean(line(r)).replace(/\s*\n\s*/g, " ")).join("\n") : "");
    put("what-i-said-unasked.txt", lines("proactive_messages", "SELECT * FROM proactive_messages WHERE createdAt >= ? AND createdAt <= ? ORDER BY createdAt", (r) => `${stamp(r.createdAt)} | ${r.severity} | ${r.triggerSource ?? "me"} | ${r.message}`));
    put("facts-learned.txt", lines("memories", "SELECT * FROM memories WHERE created_at >= ? AND created_at <= ? AND invalid_at IS NULL AND superseded_by IS NULL ORDER BY created_at", (r) => `${stamp(r.created_at)} | ${r.type ?? ""} | ${r.content}`));
    put("meeting-notes.txt", lines("meeting_notes_meetings", "SELECT * FROM meeting_notes_meetings WHERE started_at >= ? AND started_at <= ? AND notes IS NOT NULL ORDER BY started_at", (r) => `${stamp(r.started_at)} | ${r.title} | ${r.notes}`));
    put("model-calls.txt", lines("usage_events", "SELECT * FROM usage_events WHERE ts >= ? AND ts <= ? ORDER BY ts", (r) => `${stamp(r.ts)} | ${r.caller} | ${r.model} | ${r.numTurns ?? 1} turns | ${Math.round((r.durationMs ?? 0) / 1000)} s`));
    put(`what-${owner.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-")}-pressed.txt`, lines("own_time_presses", "SELECT * FROM own_time_presses WHERE at >= ? AND at <= ? ORDER BY at", (r) => `${stamp(r.at)} | ${r.area ?? "orbit"} | ${r.label}`));
  } finally { db.close(); }
  for (const l of fs.existsSync(job.logsDir) ? fs.readdirSync(job.logsDir) : []) {
    const day = /^server-(\d{4}-\d\d-\d\d)\.log$/.exec(l)?.[1];
    if (day && day >= from.slice(0, 10) && day <= to.slice(0, 10)) fs.writeFileSync(path.join(traces, "logs", l), clean(fs.readFileSync(path.join(job.logsDir, l), "utf8")));
  }
  copyCode(job.codeRoot, path.join(room, "kepler"));
  return { conversations, days: fs.readdirSync(path.join(room, "conversations")).length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await gather(JSON.parse(fs.readFileSync(process.argv[2], "utf8")))));
}
