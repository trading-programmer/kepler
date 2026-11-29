// The phone app's view of the deck, without a relay: the app polls GET /api/deck/snapshot and sends its taps as
// POST /api/deck/command (api/mobile.js). deckDetail (Settings) "full" sends the sessions, the backlog and the
// knowledge questions; "reduced" keeps repo, status, phase and open questions only.

import { workspaceSetting } from "../core/workspace.js";
import { readCalendarEvents, readNeedsYouMail } from "../core/db.js";
import { getKeplerState } from "../core/keplerState.js";
import { deckState, answerCard, helpCard } from "./deck.js";
import { DEFAULT_BOARD, backlogEnabled, board, addItem, editItem, removeItem, addEpic, editEpic, removeEpic } from "./localBacklog.js";

const BACKLOG_DONE_MS = 14 * 24 * 3600_000;
// A long story text goes to the phone cut, and the phone leaves it alone (descClipped): the PC edits it.
const PHONE_DESC = 2000;
// A card is read whole on the phone and the tablet (a question cut short cannot be answered); the cap only keeps a runaway text from filling the snapshot.
const CARD_TEXT = 4000;
// The Training tab's questions (assistant/factChecks.js trainingCards), as many as fit: the snapshot's room is the deck's.
const TRAINING_BYTES = 96 * 1024;

const clip = (s, n) => (s == null ? null : String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));

// The board as the phone's Backlog tab gets it: every open story, and those done in the last 14 days.
const phoneItem = (i) => ({
  id: i.id, epic: i.epic, horizon: i.horizon, kind: i.kind, size: i.size, status: i.status, title: i.title,
  desc: i.desc.length > PHONE_DESC ? i.desc.slice(0, PHONE_DESC) : i.desc, descClipped: i.desc.length > PHONE_DESC,
  assignee: i.assignee, repo: i.repo, link: i.link, order: i.order, doneAt: i.doneAt ?? null,
});
function phoneBacklog(b, now) {
  return {
    board: b.board, epics: b.epics.map((e) => ({ key: e.key, name: e.name })),
    items: b.items
      .filter((i) => i.status === "open" || now - Date.parse(i.doneAt ?? i.updatedAt) < BACKLOG_DONE_MS)
      .map(phoneItem),
  };
}

// The deck as the phone gets it. Pure: the tests use it.
// questions: the knowledge questions' counts (factChecks.js questionsOverview).
export function buildSnapshot({ sessions, backlog = null, questions = null, training = null, detail, at = new Date() }) {
  if (detail !== "full" && detail !== "reduced") throw new Error(`deckDetail must be "full" or "reduced", not "${detail}"`);
  const full = detail === "full";
  return {
    detail,
    at: at.toISOString(),
    sessions: sessions.map((s) => ({
      id: s.id,
      repo: s.repo,
      status: s.status,
      phase: s.phase ?? null,
      lastAt: s.lastAt,
      ...(full ? { prompt: /^\s*<(task-notification|system-reminder)|^\s*\[Kepler/.test(s.prompt ?? "") ? null : clip(s.prompt, 160) } : {}),
      card: s.card ? {
        id: s.card.id, question: s.card.question, options: s.card.options ?? [], urgent: s.card.urgent === true, status: s.card.status, answer: s.card.answer ?? null,
        ...(full ? { result: clip(s.card.result, CARD_TEXT), kind: s.card.kind ?? null, help: helpOf(s.card.help) } : {}),
      } : null,
    })),
    backlog: full && backlog ? phoneBacklog(backlog, at.getTime()) : null,
    questions: full ? questions : null,
    training: full && training ? trainingOf(training) : null,
  };
}

function trainingOf(cards) {
  const shown = [];
  let bytes = 0;
  for (const c of cards) {
    const card = { checkId: c.checkId, question: clip(c.question, CARD_TEXT), result: clip(c.result, CARD_TEXT), options: c.options, sample: c.sample, help: helpOf(c.help) };
    bytes += Buffer.byteLength(JSON.stringify(card));
    if (bytes > TRAINING_BYTES) break;
    shown.push(card);
  }
  return shown;
}

// A fact card's Help me as the phone shows it: idle (the button), running, done (its recommendation — verified, or a
// lean on what it could not check), failed.
const helpOf = (h) => (h ? {
  state: h.state, recommend: h.recommend ?? null, verified: h.verified === true, text: clip(h.text, CARD_TEXT), reason: clip(h.reason, CARD_TEXT), source: clip(h.source, CARD_TEXT), error: clip(h.error, CARD_TEXT),
} : null);

// Kepler's own board (the VS Code tab's /backlog-admin/<board>).
function currentBacklog() {
  if (!backlogEnabled()) return null;
  return { board: DEFAULT_BOARD, ...board(DEFAULT_BOARD) };
}

async function currentSnapshot() {
  const detail = workspaceSetting("deckDetail", "full");
  const backlog = detail === "full" ? currentBacklog() : null;
  const questions = detail === "full" ? (await import("./factChecks.js")).questionsOverview() : null;
  const training = detail === "full" ? await (await import("./factChecks.js")).trainingCards() : null;
  return buildSnapshot({ sessions: deckState(), backlog, questions, training, detail });
}

const ACTIONS = {
  // A question on the Training tab names its fact check, a deck card its card: its own answer and help.
  answer: async ({ cardId, checkId, text }) => (checkId != null ? (await import("./factChecks.js")).factAnswered(Number(checkId), text) : answerCard(String(cardId ?? ""), text)),
  // The phone's Backlog tab edits Kepler's own board as the VS Code tab does (assistant/localBacklog.js checks the fields).
  backlogAdd: ({ epic, title, desc, horizon, kind, size, assignee, repo, link }) => {
    onBacklog();
    addItem(DEFAULT_BOARD, { epic, title, desc, horizon, kind, size, assignee, repo, link });
  },
  backlogEdit: ({ id, patch }) => {
    onBacklog();
    editItem(DEFAULT_BOARD, String(id ?? ""), patch ?? {});
  },
  backlogRemove: ({ id }) => {
    onBacklog();
    removeItem(DEFAULT_BOARD, String(id ?? ""));
  },
  epicAdd: ({ key, name }) => {
    onBacklog();
    addEpic(DEFAULT_BOARD, { key, name });
  },
  epicEdit: ({ key, name }) => {
    onBacklog();
    editEpic(DEFAULT_BOARD, String(key ?? ""), { name });
  },
  epicRemove: ({ key }) => {
    onBacklog();
    removeEpic(DEFAULT_BOARD, String(key ?? ""));
  },
  help: async ({ cardId, checkId }) => (checkId != null ? (await import("./factChecks.js")).factHelp(Number(checkId)) : helpCard(String(cardId ?? ""))),
};

function onBacklog() {
  if (!backlogEnabled()) throw new Error("the backlog is off on this server");
}

// One command from the phone, without the network: the tests use it.
export async function executeDeckCommand(action, payload = {}) {
  const run = ACTIONS[action];
  if (!run) throw new Error(`unknown deck command "${action}"`);
  await run(payload);
}


// The small status the app's widget and ambient screen show: do-not-disturb, the next meeting, mails that need the owner.
function nextMeeting(now) {
  const horizon = new Date(now.getTime() + 36 * 3600_000);
  const next = readCalendarEvents({ fromIso: now.toISOString(), toIso: horizon.toISOString() })
    .filter((e) => !e.isAllDay && e.responseStatus !== "declined" && Date.parse(e.endAt) > now.getTime())
    .sort((a, b) => a.startAt.localeCompare(b.startAt))[0];
  return next ? { subject: next.subject || "(no subject)", startAt: next.startAt, endAt: next.endAt, location: next.location || null } : null;
}

export function mobileStatus(now = new Date()) {
  return {
    dnd: getKeplerState().dnd,
    nextMeeting: nextMeeting(now),
    needsYou: readNeedsYouMail(new Date(now.getTime() - 24 * 3600_000).toISOString(), 20).length,
    at: now.toISOString(),
  };
}

export { currentSnapshot as deckSnapshot };
