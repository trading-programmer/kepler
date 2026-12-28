// assistant/tools/orbit.js — the orbit by word: a place opened ("show me the backlog"), a widget put somewhere ("music to
// the right, small"). The open pages do it (media/orbit.js places, widgets) and answer what became of it
// (assistant/orbitPlugins.js askPages).

import { z } from "zod";
import { askPages } from "../orbitPlugins.js";

const NOWHERE = "No orbit is open on a computer now: nothing changed.";

export default [
  {
    name: "orbitOpen",
    description: "Open a place of the owner's orbit on their screen, when they ask to see or go to it ('open the backlog', 'show me Teams', 'where are the settings', 'show me the web-app session'): Teams, Mail, Meeting notes, Backlog, Repositories, On-call, Knowledge, Research, News, Wire, Music, Flights, Holodeck, Marketplace, Settings, any other station a plugin brings, or one of their sessions by its name.",
    schema: { place: z.string().describe("Its name, in English as listed, or a piece of a session's name") },
    jsonSchema: { place: { type: "string" } },
    required: ["place"],
    handler: async ({ place }) => {
      const r = await askPages({ type: "orbit:go", place: String(place).slice(0, 120) });
      if (!r) return NOWHERE;
      return r.ok ? `${r.name} is open on the orbit${r.note ? `, but ${r.note}` : ""}.` : `There is no "${place}" on the orbit. There are: ${r.names.join(", ")}.`;
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: "orbitWidget",
    description: "Put a widget onto the owner's orbit, move it, change its size or take it off, when they ask for it ('music to the right, small', 'put my calendar at the top left', 'take the news away'): Music, News, Calendar, Mail, On-call, Knowledge, Research, Holodeck, System, Wire, Flights and what the plugins bring. Only what they said: leave out the rest, it stays as it is.",
    schema: {
      widget: z.string().describe("Its name, in English as listed"),
      size: z.enum(["small", "medium", "large"]).optional(),
      side: z.enum(["left", "middle", "right"]).optional(),
      height: z.enum(["top", "middle", "bottom"]).optional(),
      remove: z.boolean().optional().describe("Take it off the orbit"),
    },
    jsonSchema: {
      widget: { type: "string" }, size: { type: "string", enum: ["small", "medium", "large"] }, side: { type: "string", enum: ["left", "middle", "right"] },
      height: { type: "string", enum: ["top", "middle", "bottom"] }, remove: { type: "boolean" },
    },
    required: ["widget"],
    handler: async ({ widget, size, side, height, remove }) => {
      const r = await askPages({ type: "orbit:widget", widget: String(widget).slice(0, 80), size: size?.[0] ?? null, x: side ? { left: "l", middle: "c", right: "r" }[side] : null, y: height?.[0] ?? null, away: remove === true });
      if (!r) return NOWHERE;
      return r.ok ? `${r.name} is ${remove ? "off the orbit" : "where it was asked for"}${r.note ? `, but ${r.note}` : ""}.` : `There is no widget "${widget}" here. There are: ${r.names.join(", ")}.`;
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
];
