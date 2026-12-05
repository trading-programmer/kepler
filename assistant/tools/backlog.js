// assistant/tools/backlog.js — the owner's own backlog (assistant/localBacklog.js, board "default") from the chat:
// add a story, read, move or tick one off. The open stories ride in every turn's context
// (backlogChatBlock) with their text's first line; readBacklogItem gives the whole text, e.g. a
// packing list to tick items off. Only where cfg.backlog.enabled at startup (the tool set is built once).

import { z } from "zod";
import { DEFAULT_BOARD, backlogEnabled, board, addEpic, addItem, editItem } from "../localBacklog.js";

const epicList = () => board(DEFAULT_BOARD).epics.map((e) => `${e.key} (${e.name})`).join(", ") || "none yet";

export default [
  {
    name: "addBacklogItem",
    fastLane: true,
    description: "Put a story on the owner's own backlog (the BACKLOG block lists what is open). Use when the owner says to note, track or plan something ('write that down', 'put it on the backlog', 'I still need to …'), and for anything you are asked to write up for later (a packing list, a checklist, a plan: the whole text in desc). A date or deadline belongs in the title ('— arrives 2026-09-29', '— October 2026'). epic is an existing epic's key; for a new epic also pass epicName.",
    schema: {
      epic: z.string().describe("Epic key, e.g. RENO; a new one needs epicName"),
      epicName: z.string().optional().describe("Name for a new epic (only when the key does not exist yet)"),
      title: z.string().describe("Short title, a date in it if there is one"),
      desc: z.string().optional().describe("Details, one fact per line"),
      horizon: z.enum(["now", "next", "later"]).optional().describe("now = in progress, next = soon (default), later = someday"),
    },
    jsonSchema: {
      epic: { type: "string", description: "Epic key, e.g. RENO; a new one needs epicName" },
      epicName: { type: "string", description: "Name for a new epic (only when the key does not exist yet)" },
      title: { type: "string", description: "Short title, a date in it if there is one" },
      desc: { type: "string", description: "Details, one fact per line" },
      horizon: { type: "string", enum: ["now", "next", "later"], description: "now = in progress, next = soon (default), later = someday" },
    },
    required: ["epic", "title"],
    handler: async ({ epic, epicName, title, desc, horizon }) => {
      const key = String(epic ?? "").trim().toUpperCase();
      const epics = board(DEFAULT_BOARD).epics;
      if (!epics.some((e) => e.key === key)) {
        if (!epicName?.trim()) return `No epic ${key}. Existing: ${epicList()}. Pass epicName to create it.`;
        addEpic(DEFAULT_BOARD, { key, name: epicName });
      }
      const item = addItem(DEFAULT_BOARD, { epic: key, title, desc: desc ?? "", horizon: horizon ?? "next" });
      return `Added ${item.id} [${item.horizon}] ${item.title}`;
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: backlogEnabled,
  },
  {
    name: "readBacklogItem",
    fastLane: true,
    description: "The whole story on the owner's own backlog by its id (the BACKLOG block shows only its text's first line): read it before you answer from a list in it or rewrite its desc, so nothing in it gets lost.",
    schema: { id: z.string().describe("Story id, e.g. TRIP-01") },
    jsonSchema: { id: { type: "string", description: "Story id, e.g. TRIP-01" } },
    required: ["id"],
    handler: async ({ id }) => {
      const key = String(id).trim().toUpperCase();
      const { epics, items } = board(DEFAULT_BOARD);
      const item = items.find((i) => i.id === key);
      if (!item) return `No story ${key}.`;
      const epic = epics.find((e) => e.key === item.epic)?.name ?? item.epic;
      return `${item.id} [${item.status === "done" ? "done" : item.horizon}] ${item.title} (${epic})\n${item.desc || "(no text)"}`;
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: backlogEnabled,
  },
  {
    name: "updateBacklogItem",
    fastLane: true,
    description: "Change a story on the owner's own backlog by its id (from the BACKLOG block): done=true ticks it off ('the curtains arrived', 'done'), done=false opens it again; horizon moves it; title/desc rewrite it (e.g. a new date).",
    schema: {
      id: z.string().describe("Story id, e.g. RENO-01"),
      done: z.boolean().optional().describe("true = done, false = open again"),
      horizon: z.enum(["now", "next", "later"]).optional(),
      title: z.string().optional(),
      desc: z.string().optional(),
    },
    jsonSchema: {
      id: { type: "string", description: "Story id, e.g. RENO-01" },
      done: { type: "boolean", description: "true = done, false = open again" },
      horizon: { type: "string", enum: ["now", "next", "later"] },
      title: { type: "string" },
      desc: { type: "string" },
    },
    required: ["id"],
    handler: async ({ id, done, horizon, title, desc }) => {
      const patch = {};
      if (done !== undefined) patch.status = done ? "done" : "open";
      if (horizon !== undefined) patch.horizon = horizon;
      if (title !== undefined) patch.title = title;
      if (desc !== undefined) patch.desc = desc;
      if (!Object.keys(patch).length) return "Nothing to change — pass done, horizon, title or desc.";
      const item = editItem(DEFAULT_BOARD, String(id).trim().toUpperCase(), patch);
      return `${item.id} is ${item.status === "done" ? "done" : `open [${item.horizon}]`}: ${item.title}`;
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: backlogEnabled,
  },
];
