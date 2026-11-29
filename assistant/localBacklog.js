// assistant/localBacklog.js — Kepler's own backlog. Epics and their stories per board (core/db/backlog.js). The owner
// keeps the board in the orbit's Backlog station, offered only where cfg.backlog.enabled is true.

import { getConfig } from "../core/config.js";
import {
  readBacklogBoard, getBacklogEpic, insertBacklogEpic, updateBacklogEpic,
  backlogEpicItemCount, deleteBacklogEpic, getBacklogItem, insertBacklogItem, updateBacklogItem, deleteBacklogItem,
} from "../core/db.js";

export const DEFAULT_BOARD = "default";
const BOARD_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const EPIC_RE = /^[A-Z][A-Z0-9]{1,9}$/;
const HORIZONS = ["now", "next", "later"];
const TICKET_RE = /^[A-Z][A-Z0-9]{1,9}-\d+$/;

const STATUSES = ["open", "done"];

const bad = (message, status = 400) => Object.assign(new Error(message), { status });

export const backlogEnabled = () => getConfig().backlog?.enabled === true;

export function checkBoard(board) {
  if (!BOARD_RE.test(String(board ?? ""))) throw bad("board: lowercase letters, digits and dashes");
  return board;
}

const text = (v, field, max, { required = false } = {}) => {
  const s = String(v ?? "").trim();
  if (required && !s) throw bad(`${field} required`);
  if (s.length > max) throw bad(`${field}: ${max} characters at most`);
  return s;
};
const optional = (v, field, max) => (v == null || String(v).trim() === "" ? null : text(v, field, max));

function checkFields(b, { partial }) {
  const out = {};
  const has = (k) => Object.hasOwn(b, k);
  if (!partial || has("title")) out.title = text(b.title, "title", 200, { required: true });
  if (!partial || has("desc")) out.desc = text(b.desc, "desc", 20_000);
  if (!partial || has("horizon")) {
    const h = b.horizon ?? (partial ? undefined : "later");
    if (!HORIZONS.includes(h)) throw bad(`horizon: one of ${HORIZONS.join(", ")}`);
    out.horizon = h;
  }
  if (!partial || has("kind")) {
    const k = b.kind ?? null;
    // "analysis": a finding nobody has confirmed — find out first, build nothing (a fact check sends it, the owner assigns it).
    if (k !== null && k !== "content" && k !== "analysis") throw bad('kind: null (code), "content" (no code) or "analysis" (find out first)');
    out.kind = k;
  }
  if (!partial || has("size")) out.size = optional(b.size, "size", 20);
  if (!partial || has("assignee")) out.assignee = optional(b.assignee, "assignee", 64);
  if (!partial || has("repo")) out.repo = optional(b.repo, "repo", 100);
  if (!partial || has("link")) {
    const l = optional(b.link, "link", 40)?.toUpperCase() ?? null;
    if (l && !TICKET_RE.test(l)) throw bad("link: a Jira story's key, e.g. PROJ-123");
    out.link = l;
  }
  if (partial && has("status")) {
    if (!STATUSES.includes(b.status)) throw bad(`status: one of ${STATUSES.join(", ")}`);
    out.status = b.status;
  }
  if (partial && has("order")) {
    if (!Number.isFinite(Number(b.order))) throw bad("order: a number");
    out.order = Number(b.order);
  }
  return out;
}

// ---- the contract (assistant/backlog.js) and the owner's view share these ----------------------

export function board(name) {
  return readBacklogBoard(checkBoard(name));
}

// the owner's chat sees the open stories of the default board, so talk about the curtains finds the story
// that says they arrive tomorrow: now before next before later, each with its epic and its text's first
// line (a longer text says how many lines follow). The block also tells the chat to keep what the owner has
// it write up for later (a packing list answered only in the chat is lost).
const CHAT_ITEMS = 30;
export function backlogChatBlock() {
  if (!backlogEnabled()) return "";
  const { epics, items } = board(DEFAULT_BOARD);
  const open = items.filter((i) => i.status === "open")
    .sort((a, b) => HORIZONS.indexOf(a.horizon) - HORIZONS.indexOf(b.horizon));
  const epicName = new Map(epics.map((e) => [e.key, e.name]));
  const lines = open.slice(0, CHAT_ITEMS).map((i) => {
    const text = (i.desc ?? "").trim().split("\n");
    const first = text[0].trim().slice(0, 160);
    const more = text.length > 1 ? ` (+${text.length - 1} lines)` : "";
    return `- [${i.horizon}] ${i.id} ${i.title} (${epicName.get(i.epic) ?? i.epic})${first ? ` — ${first}${more}` : ""}`;
  });
  if (open.length > CHAT_ITEMS) lines.push(`- … ${open.length - CHAT_ITEMS} more`);
  if (!lines.length) lines.push("- none open");
  return `\n\n=== BACKLOG ===\nThe owner's open stories on their own backlog (now = in progress, next = soon, later = someday). Bring one up when the talk touches it; a date in it counts from today. When the owner says one is done or asks to note something, use updateBacklogItem / addBacklogItem; readBacklogItem gives a story's whole text. Whatever you are asked to write up for later (a packing list, a checklist, a plan) goes into a story as well, the whole text in desc: the chat alone loses it. Say which story holds it.\n${lines.join("\n")}`;
}

export function addEpic(name, { key, name: epicName } = {}) {
  checkBoard(name);
  const k = String(key ?? "").trim().toUpperCase();
  if (!EPIC_RE.test(k)) throw bad("key: 2-10 capital letters and digits, starting with a letter");
  if (getBacklogEpic(name, k)) throw bad(`epic ${k} exists`, 409);
  const n = text(epicName, "name", 120, { required: true });
  insertBacklogEpic(name, k, n);
  return { key: k, name: n };
}

// A story in an epic; its id is the epic's next number. One Kepler files for another (`from`: the rest of a build)
// takes that story's Jira link along — it belongs to the same Jira story.
export function addItem(name, body = {}) {
  checkBoard(name);
  const epic = String(body.epic ?? "").trim().toUpperCase();
  if (!getBacklogEpic(name, epic)) throw bad(`epic: no epic "${epic}" on board ${name}`);
  const fields = checkFields(body, { partial: false });
  if (!fields.link && body.from) fields.link = getBacklogItem(name, String(body.from).trim().toUpperCase())?.link ?? null;
  const src = Array.isArray(body.src) ? body.src.map(String).slice(0, 10) : null;
  const id = insertBacklogItem(name, { epic, ...fields, src });
  return getBacklogItem(name, id);
}

// ---- the owner's view only ---------------------------------------------------------------------

export function editItem(name, id, patch = {}) {
  checkBoard(name);
  if (!getBacklogItem(name, id)) throw bad(`no item ${id}`, 404);
  // Its id carries the epic: a story stays in its epic (a new one goes elsewhere).
  if (Object.hasOwn(patch, "epic")) throw bad("epic: a story stays in its epic");
  updateBacklogItem(name, id, checkFields(patch, { partial: true }));
  return getBacklogItem(name, id);
}

export function removeItem(name, id) {
  checkBoard(name);
  if (!deleteBacklogItem(name, id)) throw bad(`no item ${id}`, 404);
  return { removed: id };
}

export function editEpic(name, key, { name: epicName, order } = {}) {
  checkBoard(name);
  if (!getBacklogEpic(name, key)) throw bad(`no epic ${key}`, 404);
  const patch = {};
  if (epicName !== undefined) patch.name = text(epicName, "name", 120, { required: true });
  if (order !== undefined) {
    if (!Number.isFinite(Number(order))) throw bad("order: a number");
    patch.ord = Number(order);
  }
  updateBacklogEpic(name, key, patch);
  return getBacklogEpic(name, key);
}

export function removeEpic(name, key) {
  checkBoard(name);
  if (!getBacklogEpic(name, key)) throw bad(`no epic ${key}`, 404);
  if (backlogEpicItemCount(name, key)) throw bad(`epic ${key} still has stories`, 409);
  deleteBacklogEpic(name, key);
  return { removed: key };
}
