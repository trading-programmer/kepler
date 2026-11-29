// api/mailCalendar.js — Settings › Mail & Calendar: the provider switch and
// each provider's settings, checked before they are saved. The ICS feed URL is
// secret-like: it goes in, never out (only whether one is set).

import express from "express";
import path from "node:path";
import { getConfig, patchConfig } from "../core/config.js";
import { setSecret, deleteSecret } from "../core/secrets.js";
import { bgHealth } from "../background.js";
import { PROVIDERS, mailCalendarProvider } from "../assistant/mailCalendar.js";
import { mailConnected } from "../assistant/mail.js";
import { resolveDropDirs } from "../assistant/mailDrop.js";
import { getConnectionStatus } from "../integrations/google/oauth.js";
import { DEFAULT_QUERY } from "../integrations/google/gmail.js";
import { listCalendars } from "../integrations/google/calendar.js";

const FIELDS = ["provider", "dropDirs", "icsUrl", "gmailQuery", "googleCalendars"];

const invalid = (message) => Object.assign(new Error(message), { status: 400 });

function syncHealth(name) {
  const t = bgHealth[name];
  return t ? { lastSuccessAt: t.lastSuccessAt, lastErrorAt: t.lastErrorAt, lastError: t.lastError } : null;
}

export function mailCalendarStatus() {
  const cfg = getConfig();
  return {
    provider: mailCalendarProvider(),
    providers: PROVIDERS,
    microsoft: { dropDirs: cfg.mail?.dropDirs ?? [], foundDirs: resolveDropDirs(), icsUrlSet: !!process.env.OUTLOOK_ICS_URL?.trim() },
    google: { ...getConnectionStatus(), gmailQuery: cfg.mail?.gmailQuery ?? "", defaultQuery: DEFAULT_QUERY, calendars: cfg.calendar?.googleCalendars ?? ["primary"] },
    mailConnected: mailConnected(),
    sync: { mail: syncHealth("mail-sync"), calendar: syncHealth("calendar-sync") },
  };
}

/** The config patch for a settings change; throws (status 400) on anything off. */
export function mailCalendarPatch(body) {
  const unknown = Object.keys(body ?? {}).filter((k) => !FIELDS.includes(k));
  if (unknown.length) throw invalid(`unknown field(s): ${unknown.join(", ")}`);
  const cfg = getConfig();
  const patch = {};
  // A cleared value deletes its key — when there is one to delete.
  const set = (section, key, value) => {
    if (value === null && !Object.hasOwn(cfg[section] ?? {}, key)) return;
    (patch[section] ??= {})[key] = value;
  };
  if ("provider" in body) {
    if (!PROVIDERS.includes(body.provider)) throw invalid(`provider must be one of ${PROVIDERS.join(", ")}`);
    set("mailCalendar", "provider", body.provider);
  }
  if ("dropDirs" in body) {
    const dirs = body.dropDirs;
    if (!Array.isArray(dirs) || dirs.some((d) => typeof d !== "string" || !path.isAbsolute(d))) throw invalid("drop folders must be absolute paths");
    set("mail", "dropDirs", dirs.length ? dirs : null);
  }
  if ("icsUrl" in body) {
    const url = String(body.icsUrl ?? "").trim();
    if (url && !/^https:\/\/\S+$/i.test(url)) throw invalid("the ICS feed must be an https:// URL");
    // A secret (it carries the calendar's private key): stored in data/secrets.env, never in the config.
    if (url) setSecret("OUTLOOK_ICS_URL", url);
    else if (process.env.OUTLOOK_ICS_URL) deleteSecret("OUTLOOK_ICS_URL");
  }
  if ("gmailQuery" in body) {
    const q = String(body.gmailQuery ?? "").trim();
    if (q.length > 500) throw invalid("the Gmail filter is longer than 500 characters");
    set("mail", "gmailQuery", q || null);
  }
  if ("googleCalendars" in body) {
    const ids = body.googleCalendars;
    if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== "string" || !id.trim())) throw invalid("choose at least one calendar");
    set("calendar", "googleCalendars", ids);
  }
  return patch;
}

// `save` persists the patch; tests hand in their own so data/config.json stays untouched.
export default function createMailCalendarRouter({ save = patchConfig } = {}) {
  const router = express.Router();

  router.get("/mail-calendar", (req, res) => {
    try {
      res.json(mailCalendarStatus());
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  router.post("/mail-calendar", (req, res) => {
    try {
      save(mailCalendarPatch(req.body));
      res.json(mailCalendarStatus());
    } catch (e) {
      res.status(e.status ?? 500).json({ error: e.message });
    }
  });

  // The account's calendars, for the picker.
  router.get("/mail-calendar/google-calendars", async (req, res) => {
    try {
      res.json(await listCalendars());
    } catch (e) {
      res.status(502).json({ error: e.message });
    }
  });

  return router;
}
