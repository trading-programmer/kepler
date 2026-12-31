// api/cockpit.js — one aggregate for the orbit's horizon, comets and column: what needs the owner's attention right
// now, in a single cheap local call (no remote API — only what the background tasks already synced). A part whose
// plugin is off is null (mail-calendar: meetings and mail; github: red runs and the re-run offer).

import express from "express";
import {
  readCalendarEvents, readRecentGithubFailures, readPendingOffer,
  acknowledgeGithubRun, dismissMail, setPipelineMuted, mutedPipelines, readDroppedMail,
} from "../core/db.js";
import { awayNow } from "../core/away.js";
import { isPluginActive } from "../core/plugins.js";
import { getKeplerState } from "../core/keplerState.js";
import { updateState } from "../core/updates.js";
import { askForStar, answerStar, starDue, starShown } from "../core/star.js";
import { hourlyUsage } from "../core/usage.js";
import { respondToOffer } from "../assistant/colleague.js";
import { cockpitMail, mailConnected } from "../assistant/mail.js";

const REPO_RE = /^[A-Za-z0-9._-]+$/;

function upcomingMeetings(now) {
  // Window: now until the end of tomorrow (the server's local time).
  const horizon = new Date(now);
  horizon.setDate(horizon.getDate() + 1);
  horizon.setHours(23, 59, 59, 999);
  return readCalendarEvents({ fromIso: now.toISOString(), toIso: horizon.toISOString() })
    .filter(e => e.responseStatus !== "declined")
    .sort((a, b) => a.startAt.localeCompare(b.startAt))
    .slice(0, 8)
    .map(e => ({ subject: e.subject, startAt: e.startAt, endAt: e.endAt, isAllDay: e.isAllDay, location: e.location }));
}

// The whole of today, its past meetings too: the orbit's horizon draws the day (`meetings` starts at now, for what
// comes next).
function todaysMeetings(now) {
  const from = new Date(now);
  from.setHours(0, 0, 0, 0);
  const to = new Date(from);
  to.setHours(23, 59, 59, 999);
  return readCalendarEvents({ fromIso: from.toISOString(), toIso: to.toISOString() })
    .filter(e => e.responseStatus !== "declined")
    .sort((a, b) => a.startAt.localeCompare(b.startAt))
    .map(e => ({ subject: e.subject, startAt: e.startAt, endAt: e.endAt, isAllDay: e.isAllDay, location: e.location }));
}

// The red pipelines of the last day. waits: the owner is away from work (core/away.js): they are listed, but none is a thing
// that needs them now, so the orbit keeps them out of its middle.
export function redPipelines(now = new Date()) {
  const waits = awayNow(now) !== null;
  return readRecentGithubFailures(new Date(now.getTime() - 24 * 3600_000).toISOString(), 6).map(g => ({
    repo: g.repo, runId: g.run_id, name: g.name, branch: g.branch, url: g.url,
    cause: g.failure_summary ? String(g.failure_summary).split("\n")[0].slice(0, 200) : null,
    updatedAt: g.updated_at, waits,
  }));
}

export default function createCockpitRouter() {
  const router = express.Router();

  router.get("/cockpit", (req, res) => {
    const now = new Date();
    const state = getKeplerState();
    const usage = hourlyUsage(24), updates = updateState();
    const calendar = isPluginActive("mail-calendar"), github = isPluginActive("github");
    const pending = github ? readPendingOffer() : null;
    res.json({
      now: now.getTime(),
      newVersion: updates.newer,
      tellUpdates: updates.tell,
      askStar: starDue(),
      mode: state.mode,
      dnd: state.dnd,
      meetings: calendar ? upcomingMeetings(now) : null,
      today: calendar ? todaysMeetings(now) : null,
      github: github ? redPipelines(now) : null,
      // the pipelines muted from their card (Settings lists them to hear one again)
      githubMuted: github ? mutedPipelines() : null,
      offer: pending ? { id: pending.id, message: pending.message, action: pending.offer.action, expiresAt: pending.expiresAt } : null,
      // null = no mail provider connected (the view hides the section)
      // a mail handed over as a file counts without a provider
      mail: calendar && (mailConnected() || readDroppedMail(1).length > 0)
        ? cockpitMail().map(m => ({
            id: m.id, pinned: !!m.pinned, from: m.fromAddr, subject: m.subject, receivedAt: m.receivedAt,
            importance: m.importance, hasAttachments: m.hasAttachments, account: m.account,
            relevance: m.relevance, summary: m.summary, action: m.action, due: m.due,
          }))
        : null,
      usage: {
        hourly: usage.buckets.map(b => b.fresh),
        fresh: usage.buckets.reduce((s, b) => s + b.fresh, 0),
        cacheRead: usage.buckets.reduce((s, b) => s + b.cacheRead, 0),
        calls: usage.buckets.reduce((s, b) => s + b.calls, 0),
      },
    });
  });

  // The one question for a star on GitHub (core/star.js): whether the page may show it, that it is seen, and the answer.
  router.post("/cockpit/star/ask", async (req, res) => {
    try { res.json(await askForStar()); } catch (e) { res.status(500).json({ error: e.message }); }
  });
  router.post("/cockpit/star/shown", (req, res) => res.json(starShown(String(req.body?.ticket ?? ""))));
  router.post("/cockpit/star/answer", async (req, res) => {
    if (typeof req.body?.give !== "boolean") return res.status(400).json({ error: "give (boolean) required" });
    try { res.json(await answerStar(String(req.body.ticket ?? ""), req.body.give)); } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.post("/cockpit/offer", async (req, res) => {
    if (typeof req.body?.accept !== "boolean") return res.status(400).json({ error: "accept (boolean) required" });
    try { res.json({ message: await respondToOffer({ accept: req.body.accept }) }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  // "Seen it" for a red run: drops it from the cockpit and from proactive checks.
  router.post("/cockpit/github/ack", (req, res) => {
    const { repo, runId } = req.body ?? {};
    if (!REPO_RE.test(String(repo ?? "")) || !Number.isInteger(runId)) return res.status(400).json({ error: "repo and integer runId required" });
    res.json({ acknowledged: acknowledgeGithubRun(repo, runId) });
  });

  // A pipeline muted from its card, or heard again: repo and the run's name (workflow) as the cockpit gives them.
  router.post("/github/mute", (req, res) => {
    const { repo, workflow, muted } = req.body ?? {};
    if (!REPO_RE.test(String(repo ?? "")) || typeof workflow !== "string" || !workflow.trim() || workflow.length > 300 || typeof muted !== "boolean") {
      return res.status(400).json({ error: "repo, workflow (string) and muted (boolean) required" });
    }
    setPipelineMuted(repo, workflow, muted);
    res.json({ ok: true, repo, workflow, muted });
  });

  // "Done" for a mail card: drops it from the cockpit, including a pinned deadline.
  router.post("/cockpit/mail/dismiss", (req, res) => {
    const id = req.body?.id;
    if (typeof id !== "string" || !id) return res.status(400).json({ error: "id (string) required" });
    res.json({ dismissed: dismissMail(id) });
  });

  return router;
}
