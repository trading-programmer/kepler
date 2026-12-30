// core/db/work.js — git events, GitHub runs, Jenkins analyses, Jira tickets, calendar, mail.

import db from "./connection.js";
import "./schema.js";
import { pipelineOf, pipelineSql } from "../pipelines.js";

// Backfill rule: ON CONFLICT upserts the email when the existing row has none.
// Lets a re-scan populate emails on rows captured before %ae was tracked,
// without overwriting other fields or counting them as new inserts.
const insertGitEventStmt = db.prepare(`
  INSERT INTO git_events
    (ts, repo, hash, author, author_email, subject, refs, files, insertions, deletions, collectedAt)
  VALUES (@ts, @repo, @hash, @author, @author_email, @subject, @refs, @files, @insertions, @deletions, @collectedAt)
  ON CONFLICT(repo, hash) DO UPDATE SET
    author_email = COALESCE(NULLIF(git_events.author_email, ''), excluded.author_email)
  WHERE COALESCE(git_events.author_email, '') = '' AND COALESCE(excluded.author_email, '') != ''
`);

// Every write to git_events goes through here and bumps its version: a reader keeping figures from them (the People
// plugin) reads its window again only then.
let gitEventsWrites = 0;
export const gitEventsVersion = () => gitEventsWrites;

export const insertGitEventsTx = db.transaction((events) => {
  let inserted = 0;
  for (const e of events) {
    const info = insertGitEventStmt.run({
      ts: e.ts,
      repo: e.repo,
      hash: e.hash,
      author: e.author ?? null,
      author_email: e.authorEmail ?? null,
      subject: e.subject ?? null,
      refs: e.refs ?? null,
      files: e.files ?? 0,
      insertions: e.insertions ?? 0,
      deletions: e.deletions ?? 0,
      collectedAt: e.collectedAt ?? null,
    });
    if (info.changes) inserted++;
  }
  if (inserted) gitEventsWrites++;
  return inserted;
});

const selectGitEventsSinceStmt = db.prepare(`
  SELECT ts, repo, hash, author, author_email, subject, refs, files, insertions, deletions, collectedAt
  FROM git_events
  WHERE ts >= ?
  ORDER BY ts DESC
  LIMIT ?
`);

export function readGitEventsSince(sinceIso, limit = 500) {
  return selectGitEventsSinceStmt.all(sinceIso, limit).map(r => ({
    type: "git-commit",
    ...r,
  }));
}

const selectGitEventsForRangeStmt = db.prepare(`
  SELECT ts, repo, hash, author, subject, files, insertions, deletions
  FROM git_events
  WHERE ts >= ? AND ts < ?
  ORDER BY ts DESC
  LIMIT ?
`);

export function readGitEventsForRange(sinceIso, untilIso, limit = 30) {
  return selectGitEventsForRangeStmt.all(sinceIso, untilIso, limit).map(r => ({
    type: 'git-commit',
    ts: r.ts,
    repo: r.repo,
    hash: r.hash,
    author: r.author,
    subject: r.subject,
    files: r.files,
    insertions: r.insertions,
    deletions: r.deletions,
  }));
}

const hasGitHashStmt = db.prepare(`SELECT 1 FROM git_events WHERE repo = ? AND hash = ? LIMIT 1`);
export function hasGitHash(repo, hash) {
  return !!hasGitHashStmt.get(repo, hash);
}

const upsertCalendarEventStmt = db.prepare(`
  INSERT OR REPLACE INTO calendar_events (id, subject, startAt, endAt, isAllDay, location, organizer, attendees, responseStatus, webLink, remind, ask, seriesId, syncedAt)
  VALUES (@id, @subject, @startAt, @endAt, @isAllDay, @location, @organizer, @attendees, @responseStatus, @webLink, @remind, @ask, @seriesId, @syncedAt)
`);
const clearCalendarWindowStmt = db.prepare(`DELETE FROM calendar_events WHERE startAt >= ? AND startAt < ?`);

// Full-window refresh in one transaction: events cancelled or moved out of
// the window disappear instead of lingering.
export function replaceCalendarWindow({ fromIso, toIso, events }) {
  const tx = db.transaction(() => {
    clearCalendarWindowStmt.run(fromIso, toIso);
    const syncedAt = new Date().toISOString();
    for (const e of events) {
      upsertCalendarEventStmt.run({
        id: e.id, subject: e.subject ?? null, startAt: e.startAt, endAt: e.endAt,
        isAllDay: e.isAllDay ? 1 : 0, location: e.location ?? null, organizer: e.organizer ?? null,
        attendees: JSON.stringify(e.attendees ?? []), responseStatus: e.responseStatus ?? null,
        webLink: e.webLink ?? null, remind: e.remind ?? null, ask: e.ask ?? null, seriesId: e.seriesId ?? null, syncedAt,
      });
    }
  });
  tx();
  return events.length;
}

const readCalendarEventsStmt = db.prepare(`
  SELECT * FROM calendar_events WHERE startAt < ? AND endAt > ? ORDER BY startAt
`);
export function readCalendarEvents({ fromIso, toIso }) {
  return readCalendarEventsStmt.all(toIso, fromIso).map(r => ({
    ...r, attendees: r.attendees ? JSON.parse(r.attendees) : [], isAllDay: !!r.isAllDay,
  }));
}

// ── Kepler's reminders of events (assistant/calendarReminders.js) ──
export const readReminderEvents = ({ fromIso, toIso }) => readCalendarEvents({ fromIso, toIso }).filter((e) => e.remind);

/** eventId → Set of what happened to its reminders. */
export function readReminderLog(eventIds) {
  const log = new Map();
  if (!eventIds.length) return log;
  const rows = db.prepare(`SELECT eventId, what FROM calendar_reminder_log WHERE eventId IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(eventIds));
  for (const r of rows) {
    if (!log.has(r.eventId)) log.set(r.eventId, new Set());
    log.get(r.eventId).add(r.what);
  }
  return log;
}
const logReminderStmt = db.prepare(`INSERT OR REPLACE INTO calendar_reminder_log (eventId, what, at) VALUES (?, ?, ?)`);
export const logReminder = (eventId, what, at = new Date()) => logReminderStmt.run(eventId, what, at.toISOString());
const pruneReminderLogStmt = db.prepare(`DELETE FROM calendar_reminder_log WHERE at < ?`);
export const pruneReminderLog = (beforeIso) => pruneReminderLogStmt.run(beforeIso).changes;

// A mail delivered twice (flow re-run) keeps its first ingest and triage.
const insertMailStmt = db.prepare(`
  INSERT OR IGNORE INTO mail_messages (id, account, fromAddr, toAddrs, subject, receivedAt, importance, hasAttachments, conversationId, preview, bodyText, fullText, files, ingestedAt)
  VALUES (@id, @account, @fromAddr, @toAddrs, @subject, @receivedAt, @importance, @hasAttachments, @conversationId, @preview, @bodyText, @fullText, @files, @ingestedAt)
`);
export function upsertMail(m) {
  insertMailStmt.run({ bodyText: null, fullText: null, ...m, files: m.files?.length ? JSON.stringify(m.files) : null, hasAttachments: m.hasAttachments ? 1 : 0, ingestedAt: new Date().toISOString() });
}
// A mail the owner dropped as a file (assistant/mailFiles.js): in, or — dropped again — back on his list, its text and
// files as now. files: [{ name, bytes, type }], the attachments kept on disk.
const upsertDroppedMailStmt = db.prepare(`
  INSERT INTO mail_messages (id, account, fromAddr, toAddrs, subject, receivedAt, importance, hasAttachments, preview, bodyText, ingestedAt, droppedAt, files)
  VALUES (@id, @account, @fromAddr, @toAddrs, @subject, @receivedAt, @importance, @hasAttachments, @preview, @bodyText, @droppedAt, @droppedAt, @files)
  ON CONFLICT(id) DO UPDATE SET droppedAt = excluded.droppedAt, dismissedAt = NULL, bodyText = excluded.bodyText, files = excluded.files,
    hasAttachments = excluded.hasAttachments
`);
export function upsertDroppedMail(m) {
  upsertDroppedMailStmt.run({ ...m, hasAttachments: m.files.length ? 1 : 0, droppedAt: new Date().toISOString(), files: JSON.stringify(m.files) });
}
const mailRow = (r) => r && { ...r, hasAttachments: !!r.hasAttachments, files: r.files ? JSON.parse(r.files) : [] };
const readMailByIdStmt = db.prepare(`SELECT * FROM mail_messages WHERE id = ?`);
export const readMailById = (id) => mailRow(readMailByIdStmt.get(id)) ?? null;
// The dropped mails still on his list, the newest drop first.
const readDroppedMailStmt = db.prepare(`SELECT * FROM mail_messages WHERE droppedAt IS NOT NULL AND dismissedAt IS NULL ORDER BY droppedAt DESC LIMIT ?`);
export const readDroppedMail = (limit = 20) => readDroppedMailStmt.all(limit).map(mailRow);
// The ids of mails with files kept as long as their text would be (handed over, or delivered with attachments) — their
// files' folders stay, the others' go. By the text's own rule (pruneMailBodies' cutoff), not by a text being there: a
// mail with files and no text (a scanner's PDF) lost its files at the next minute's prune (2026-12-10).
const keptFileMailIdsStmt = db.prepare(`SELECT id FROM mail_messages WHERE files IS NOT NULL
  AND (bodyText IS NOT NULL OR fullText IS NOT NULL OR receivedAt >= @before OR droppedAt >= @before)`);
export function keptFileMailIds(beforeIso) {
  if (!beforeIso) throw new Error("keptFileMailIds needs the text's cutoff (mailTextCutoff)");
  return new Set(keptFileMailIdsStmt.all({ before: beforeIso }).map((r) => r.id));
}
const knownMailIdsStmt = db.prepare(`SELECT id FROM mail_messages WHERE id IN (SELECT value FROM json_each(?))`);
/** The ids among `ids` already in the inbox. */
export function knownMailIds(ids) {
  return new Set(knownMailIdsStmt.all(JSON.stringify(ids)).map(r => r.id));
}
const readUntriagedMailStmt = db.prepare(`SELECT * FROM mail_messages WHERE triagedAt IS NULL ORDER BY receivedAt ASC LIMIT ?`);
export function readUntriagedMail(limit = 6) {
  return readUntriagedMailStmt.all(limit);
}
const setMailTriageStmt = db.prepare(`
  UPDATE mail_messages SET relevance = @relevance, summary = @summary, action = @action, due = @due,
    notify = @notify, triagedAt = @triagedAt WHERE id = @id
`);
export function setMailTriage(id, { relevance, summary = null, action = null, due = null, notify = false }) {
  setMailTriageStmt.run({ id, relevance, summary, action, due, notify: notify ? 1 : 0, triagedAt: new Date().toISOString() });
}
const bumpTriageAttemptStmt = db.prepare(`UPDATE mail_messages SET triageAttempts = triageAttempts + 1 WHERE id = ? RETURNING triageAttempts`);
export function bumpTriageAttempt(id) {
  return bumpTriageAttemptStmt.get(id)?.triageAttempts ?? 0;
}
const markMailNotifiedStmt = db.prepare(`UPDATE mail_messages SET notifiedAt = ? WHERE id = ?`);
export function markMailNotified(id) {
  markMailNotifiedStmt.run(new Date().toISOString(), id);
}
const readNeedsYouMailStmt = db.prepare(`
  SELECT * FROM mail_messages WHERE relevance = 'needs_you' AND receivedAt >= ? ORDER BY receivedAt DESC LIMIT ?
`);
export function readNeedsYouMail(sinceIso, limit = 8) {
  return readNeedsYouMailStmt.all(sinceIso, limit).map(r => ({ ...r, hasAttachments: !!r.hasAttachments, notify: !!r.notify }));
}
// "Needs you" mail whose deadline is today or later and that the owner has not
// dismissed — the cockpit keeps these past its 24h window.
const readOpenMailTasksStmt = db.prepare(`
  SELECT * FROM mail_messages WHERE relevance = 'needs_you' AND due >= ? AND dismissedAt IS NULL ORDER BY due ASC LIMIT ?
`);
export function readOpenMailTasks(todayIso, limit = 6) {
  return readOpenMailTasksStmt.all(todayIso, limit).map(r => ({ ...r, hasAttachments: !!r.hasAttachments }));
}
const dismissMailStmt = db.prepare(`UPDATE mail_messages SET dismissedAt = ? WHERE id = ? AND dismissedAt IS NULL`);
export function dismissMail(id) {
  return dismissMailStmt.run(new Date().toISOString(), id).changes > 0;
}
// A dropped mail counts from its drop: one from last year dropped today keeps its text as long as any new one.
const pruneMailBodiesStmt = db.prepare(`UPDATE mail_messages SET bodyText = NULL, fullText = NULL WHERE (bodyText IS NOT NULL OR fullText IS NOT NULL) AND receivedAt < @before AND (droppedAt IS NULL OR droppedAt < @before)`);
export function pruneMailBodies(beforeIso) {
  return pruneMailBodiesStmt.run({ before: beforeIso }).changes;
}
const readMailSinceStmt = db.prepare(`SELECT * FROM mail_messages WHERE receivedAt >= ? ORDER BY receivedAt DESC LIMIT ?`);
export function readMailSince(sinceIso, limit = 50) {
  return readMailSinceStmt.all(sinceIso, limit).map(r => ({ ...r, hasAttachments: !!r.hasAttachments }));
}
const pruneMailStmt = db.prepare(`DELETE FROM mail_messages WHERE receivedAt < @before AND (droppedAt IS NULL OR droppedAt < @before)`);
export function pruneMail(beforeIso) {
  return pruneMailStmt.run({ before: beforeIso }).changes;
}

// Raw rows in window — the ranking endpoint groups them in JS using the
// identityResolver so emails + alias map can collapse "(ext.)" duplicates and
// multi-email people into one row.
export function readGitEventsInRange(sinceIso, untilIso, allowedRepos = null) {
  if (Array.isArray(allowedRepos) && allowedRepos.length === 0) return [];
  const repoFilter = Array.isArray(allowedRepos)
    ? ` AND repo IN (${allowedRepos.map(() => "?").join(",")})`
    : "";
  const params = Array.isArray(allowedRepos)
    ? [sinceIso, untilIso, ...allowedRepos]
    : [sinceIso, untilIso];
  return db.prepare(`
    SELECT ts, repo, hash, author, author_email AS authorEmail, subject, insertions, deletions, files
    FROM git_events
    WHERE ts >= ? AND ts < ? AND author IS NOT NULL AND author != ''${repoFilter}
  `).all(...params);
}

// ######################## JENKINS ANALYSES ########################

export function insertJenkinsAnalysis({ folder, jobName, buildNumber, jobUrl, rootCause, summary, severity, logSnippet }) {
  const stmt = db.prepare(`INSERT OR IGNORE INTO jenkins_analyses (ts, folder, jobName, buildNumber, jobUrl, rootCause, summary, severity, logSnippet) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  return stmt.run(new Date().toISOString(), folder, jobName, buildNumber, jobUrl ?? null, rootCause ?? null, summary, severity ?? null, logSnippet ?? null);
}

export function getJenkinsAnalysis(folder, jobName, buildNumber) {
  return db.prepare('SELECT * FROM jenkins_analyses WHERE folder = ? AND jobName = ? AND buildNumber = ?').get(folder, jobName, buildNumber);
}

export function readRecentJenkinsAnalyses(hours) {
  const cutoff = new Date(Date.now() - hours * 3600_000).toISOString();
  return db.prepare('SELECT * FROM jenkins_analyses WHERE ts >= ? ORDER BY ts DESC').all(cutoff);
}

export function pruneJenkinsAnalyses(keep = 50) {
  const count = db.prepare('SELECT COUNT(*) as c FROM jenkins_analyses').get().c;
  if (count > keep) {
    db.prepare('DELETE FROM jenkins_analyses WHERE id NOT IN (SELECT id FROM jenkins_analyses ORDER BY ts DESC LIMIT ?)').run(keep);
  }
}

// The conclusion of a run GitHub had no machine for: to GitHub it failed, here nobody reads it as red.
const NO_MACHINE = "no machine";
const upsertGithubRunStmt = db.prepare(`
  INSERT INTO github_runs (repo, run_id, name, status, conclusion, branch, event, actor, url, attempt, relevant, created_at, updated_at)
  VALUES (@repo, @id, @name, @status, @conclusion, @branch, @event, @actor, @url, @attempt, @relevant, @createdAt, @updatedAt)
  ON CONFLICT(repo, run_id) DO UPDATE SET
    status = excluded.status, attempt = excluded.attempt,
    -- what the sync found out about a run (noteGithubRunNoMachine) stands until it is run again: GitHub goes on saying "failure"
    conclusion = CASE WHEN github_runs.conclusion = '${NO_MACHINE}' AND excluded.attempt = github_runs.attempt THEN github_runs.conclusion ELSE excluded.conclusion END,
    relevant = excluded.relevant, updated_at = excluded.updated_at,
    -- a rerun that turned red again must be able to notify again, and be seen, whatever was done with the one before
    notified_at = CASE WHEN excluded.attempt > github_runs.attempt THEN NULL ELSE github_runs.notified_at END,
    failure_summary = CASE WHEN excluded.attempt > github_runs.attempt THEN NULL ELSE github_runs.failure_summary END,
    acknowledged_at = CASE WHEN excluded.attempt > github_runs.attempt THEN NULL ELSE github_runs.acknowledged_at END
  -- a run as it was is not written again: most of a sync's rows are finished runs read once more
  WHERE github_runs.status IS NOT excluded.status
    OR (github_runs.conclusion IS NOT excluded.conclusion AND github_runs.conclusion IS NOT '${NO_MACHINE}')
    OR github_runs.attempt IS NOT excluded.attempt OR github_runs.relevant IS NOT excluded.relevant
    OR github_runs.updated_at IS NOT excluded.updated_at
`);
export function upsertGithubRun(run) {
  return upsertGithubRunStmt.run({ ...run, relevant: run.relevant ? 1 : 0 });
}
// A repo's runs of one sync in one transaction (work/githubSync.js): ~800 rows every 5 min, a commit each, took
// 1.2–1.7 s per row while the PC paged (2026-12-01). The rows it wrote.
export const upsertGithubRuns = db.transaction((runs) => {
  let written = 0;
  for (const run of runs) written += upsertGithubRun(run).changes;
  return written;
});
const selectUnnotifiedFailuresStmt = db.prepare(`
  SELECT * FROM github_runs WHERE conclusion = 'failure' AND relevant = 1 AND notified_at IS NULL
    -- still red = no LATER successful run of the same workflow on the same
    -- branch (a failed run followed by a green one is resolved, not news)
    AND NOT EXISTS (
      SELECT 1 FROM github_runs g2
      WHERE g2.repo = github_runs.repo AND g2.name = github_runs.name
        AND g2.branch = github_runs.branch AND g2.conclusion = 'success'
        AND g2.created_at > github_runs.created_at
    )
    AND NOT EXISTS (SELECT 1 FROM github_mute m WHERE m.repo = github_runs.repo AND m.workflow = ${pipelineSql("github_runs.name")})
    AND updated_at >= ? ORDER BY updated_at DESC LIMIT 10
`);
export function readUnnotifiedGithubFailures(sinceIso) {
  return selectUnnotifiedFailuresStmt.all(sinceIso);
}
const markGithubNotifiedStmt = db.prepare(`
  UPDATE github_runs SET notified_at = ?, failure_summary = COALESCE(?, failure_summary) WHERE repo = ? AND run_id = ?
`);
export function markGithubRunNotified(repo, runId, summary) {
  return markGithubNotifiedStmt.run(new Date().toISOString(), summary ?? null, repo, runId).changes;
}
const noteNoMachineStmt = db.prepare(`UPDATE github_runs SET conclusion = '${NO_MACHINE}', notified_at = ? WHERE repo = ? AND run_id = ?`);
export function noteGithubRunNoMachine(repo, runId) {
  return noteNoMachineStmt.run(new Date().toISOString(), repo, runId).changes;
}
const selectRecentGithubFailuresStmt = db.prepare(`
  SELECT * FROM github_runs WHERE conclusion = 'failure' AND relevant = 1 AND acknowledged_at IS NULL
    -- still red = no LATER successful run of the same workflow on the same
    -- branch (a failed run followed by a green one is resolved, not news)
    AND NOT EXISTS (
      SELECT 1 FROM github_runs g2
      WHERE g2.repo = github_runs.repo AND g2.name = github_runs.name
        AND g2.branch = github_runs.branch AND g2.conclusion = 'success'
        AND g2.created_at > github_runs.created_at
    )
    AND NOT EXISTS (SELECT 1 FROM github_mute m WHERE m.repo = github_runs.repo AND m.workflow = ${pipelineSql("github_runs.name")})
    AND updated_at >= ? ORDER BY updated_at DESC LIMIT ?
`);
export function readRecentGithubFailures(sinceIso, limit = 10) {
  return selectRecentGithubFailuresStmt.all(sinceIso, limit);
}
// Every run updated from `since` on, newest first, a muted pipeline's left out: the morning edition's desks
// (assistant/edition.js).
const selectGithubRunsSinceStmt = db.prepare(`SELECT repo, name, branch, event, actor, conclusion, status, failure_summary, updated_at FROM github_runs
  WHERE updated_at >= ? AND NOT EXISTS (SELECT 1 FROM github_mute m WHERE m.repo = github_runs.repo AND m.workflow = ${pipelineSql("github_runs.name")})
  ORDER BY updated_at DESC LIMIT ?`);
export const readGithubRunsSince = (sinceIso, limit = 2000) => selectGithubRunsSinceStmt.all(sinceIso, limit);
const ackGithubRunStmt = db.prepare(`UPDATE github_runs SET acknowledged_at = ? WHERE repo = ? AND run_id = ?`);
export function acknowledgeGithubRun(repo, runId) {
  return ackGithubRunStmt.run(new Date().toISOString(), repo, runId).changes;
}
// Muted pipelines (repo + the pipeline, core/pipelines.js: a workflow's name, Dependabot's by what it updates): never red for the owner again — not in the cockpit, the proactive check, the
// assistant's or the briefing's red runs — until heard again. Their runs stay as they are.
const muteGithubStmt = db.prepare(`INSERT INTO github_mute (repo, workflow, mutedAt) VALUES (?, ?, ?) ON CONFLICT(repo, workflow) DO NOTHING`);
const unmuteGithubStmt = db.prepare(`DELETE FROM github_mute WHERE repo = ? AND workflow = ?`);
export function setPipelineMuted(repo, workflow, muted) {
  if (muted) muteGithubStmt.run(repo, pipelineOf(workflow), new Date().toISOString());
  else unmuteGithubStmt.run(repo, pipelineOf(workflow));
}
const selectMutedPipelinesStmt = db.prepare(`SELECT repo, workflow, mutedAt FROM github_mute ORDER BY repo, workflow`);
export const mutedPipelines = () => selectMutedPipelinesStmt.all();

const upsertJiraTicketStmt = db.prepare(`
  INSERT INTO jira_tickets (key, title, status, type, priority, assignee, epicKey, epicName, sprintName, storyPoints, inSprint, updatedAt)
  VALUES (@key, @title, @status, @type, @priority, @assignee, @epicKey, @epicName, @sprintName, @storyPoints, 1, @now)
  ON CONFLICT(key) DO UPDATE SET
    title=@title, status=@status, type=@type, priority=@priority, assignee=@assignee,
    epicKey=@epicKey, epicName=@epicName, sprintName=@sprintName, storyPoints=@storyPoints,
    inSprint=1, updatedAt=@now
`);
export function upsertJiraTicket(t) {
  upsertJiraTicketStmt.run({
    key: t.key, title: t.title, status: t.status ?? null, type: t.type ?? null,
    priority: t.priority ?? null, assignee: t.assignee ?? null,
    epicKey: t.epicKey ?? null, epicName: t.epicName ?? null,
    sprintName: t.sprintName ?? null, storyPoints: t.storyPoints ?? null,
    now: new Date().toISOString(),
  });
}

const dropOutOfSprintStmt = db.prepare(`
  UPDATE jira_tickets SET inSprint = 0, updatedAt = @now
  WHERE inSprint = 1 AND key NOT IN (SELECT value FROM json_each(@keysJson))
`);
export function markTicketsOutOfSprint(currentKeys) {
  return dropOutOfSprintStmt.run({
    keysJson: JSON.stringify([...currentKeys]),
    now: new Date().toISOString(),
  }).changes;
}

const readJiraTicketsStmt = db.prepare(`
  SELECT * FROM jira_tickets WHERE (@inSprintOnly = 0 OR inSprint = 1) ORDER BY epicKey, key
`);
// ── The teams' Jira stories (jira/teamStories.js) ──
// Planned: in an active sprint, past New and In Specification, not closed — a story only filed is not being worked on.
const NOT_YET = /^(new|in specification)$/i;
export const isPlanned = (s) => !!s.sprint && !s.resolved && !NOT_YET.test(s.status ?? "");
// A story as Jira says it now. It owes its "planned" fact the first time it is planned, its "closed" fact for a
// resolution from `since` on (the sync's window; the backfill's "" takes all) not seen before — an old story commented on
// today owes none. heal: a stored story read again for fields it lacked — it owes nothing new. True when it was new here.
const getJiraStoryStmt = db.prepare(`SELECT resolved, plannedSeen FROM jira_stories WHERE key = ?`);
const upsertJiraStoryStmt = db.prepare(`INSERT INTO jira_stories
  (key, team, components, type, status, title, description, acceptance, assignee, epicKey, created, updated, resolved, resolution, sprint, plannedSeen, owesNew, owesDone, syncedAt)
  VALUES (@key, @team, @components, @type, @status, @title, @description, @acceptance, @assignee, @epicKey, @created, @updated, @resolved, @resolution, @sprint, @plannedSeen, @owesNew, @owesDone, @syncedAt)
  ON CONFLICT(key) DO UPDATE SET team = excluded.team, components = excluded.components, type = excluded.type, status = excluded.status,
    title = excluded.title, description = excluded.description, acceptance = excluded.acceptance, assignee = excluded.assignee,
    epicKey = excluded.epicKey, updated = excluded.updated, resolved = excluded.resolved, resolution = excluded.resolution, sprint = excluded.sprint,
    plannedSeen = MAX(jira_stories.plannedSeen, excluded.plannedSeen), owesNew = MAX(jira_stories.owesNew, excluded.owesNew),
    owesDone = MAX(jira_stories.owesDone, excluded.owesDone), syncedAt = excluded.syncedAt`);
export function upsertJiraStory(s, { since, heal = false }) {
  const before = getJiraStoryStmt.get(s.key);
  const planned = isPlanned(s);
  const owesNew = !heal && planned && !before?.plannedSeen;
  const owesDone = !heal && !!s.resolved && s.resolved >= since && (!before || !before.resolved);
  upsertJiraStoryStmt.run({ resolution: null, sprint: null, ...s, components: JSON.stringify(s.components ?? []), plannedSeen: planned ? 1 : 0,
    owesNew: owesNew ? 1 : 0, owesDone: owesDone ? 1 : 0, syncedAt: new Date().toISOString() });
  return !before;
}
// After a heal: a "planned" fact owed by a story that is not planned (only made, or New in the sprint) is owed no more; a
// story closed without delivery whose "closed" fact went out as done owes it again (the dropped one supersedes it).
export function settleHealedJiraStories() {
  const unplanned = db.prepare(`UPDATE jira_stories SET owesNew = 0 WHERE owesNew = 1 AND plannedSeen = 0`).run().changes;
  const dropped = db.prepare(`UPDATE jira_stories SET owesDone = 1 WHERE resolved IS NOT NULL AND resolution IS NOT NULL AND resolution NOT IN ('Done', 'Fixed')`).run().changes;
  return { unplanned, dropped };
}
export const readJiraStoryKeys = () => db.prepare(`SELECT key FROM jira_stories ORDER BY key`).all().map((r) => r.key);
const insertJiraStoryEventStmt = db.prepare(`INSERT OR IGNORE INTO jira_story_events (key, at, kind, fromStatus, toStatus, author) VALUES (@key, @at, @kind, @fromStatus, @toStatus, @author)`);
export const insertJiraStoryEvent = (e) => insertJiraStoryEventStmt.run({ fromStatus: null, toStatus: null, author: null, ...e }).changes > 0;
const parseStory = (r) => r && { ...r, components: JSON.parse(r.components ?? "[]") };
// What happened to the stories from `since` on, with each story: the edition's team pages.
export const readJiraStoryEventsSince = (since) => db.prepare(`SELECT e.*, s.team, s.title, s.type, s.status, s.resolution, s.sprint, s.components, s.assignee, s.description
  FROM jira_story_events e JOIN jira_stories s ON s.key = e.key WHERE e.at >= ? ORDER BY e.at`).all(since).map(parseStory);
// A team's stories in a status (the owner's team's in progress for the desks).
export const readJiraStoriesOf = (team, statusRe = null) => db.prepare(`SELECT * FROM jira_stories WHERE team = ? ORDER BY updated DESC`).all(team)
  .map(parseStory).filter((s) => !statusRe || statusRe.test(s.status ?? ""));
// The stories whose fact is still owed, oldest change first.
export const readOwedJiraStories = (limit) => db.prepare(`SELECT * FROM jira_stories WHERE owesNew = 1 OR owesDone = 1 ORDER BY updated, key LIMIT ?`).all(limit).map(parseStory);
export const settleJiraStory = (key, { owesNew, owesDone }) => db.prepare(`UPDATE jira_stories SET owesNew = ?, owesDone = ? WHERE key = ?`).run(owesNew ? 1 : 0, owesDone ? 1 : 0, key);
export const countJiraStories = () => db.prepare(`SELECT COUNT(*) AS n FROM jira_stories`).get().n;
// The stories someone has and nobody closed yet (the Teams station's person: their open tickets).
export const readOpenJiraStories = () => db.prepare(`SELECT key, title, status, assignee FROM jira_stories WHERE resolved IS NULL AND assignee IS NOT NULL AND assignee != ''`).all();
// Issues the syncs keep (the sprint's tickets, the teams' stories) by key, as they were last read: { key, title, status,
// assignee, syncedAt }. The sprint's row wins where both have one.
export function readKnownJiraIssues(keys) {
  if (!keys.length) return [];
  const json = JSON.stringify(keys);
  const sprint = db.prepare(`SELECT key, title, status, assignee, updatedAt AS syncedAt FROM jira_tickets WHERE key IN (SELECT value FROM json_each(?))`).all(json);
  const have = new Set(sprint.map((r) => r.key));
  const stories = db.prepare(`SELECT key, title, status, assignee, syncedAt FROM jira_stories WHERE key IN (SELECT value FROM json_each(?))`).all(json);
  return [...sprint, ...stories.filter((r) => !have.has(r.key))];
}
// The project keys those issues carry (PROJ of PROJ-123): what a key in a message must start with to be one of them.
export const readKnownJiraProjects = () => db.prepare(`SELECT DISTINCT substr(key, 1, instr(key, '-') - 1) AS p FROM (SELECT key FROM jira_tickets UNION SELECT key FROM jira_stories)`).all().map((r) => r.p).filter(Boolean);
// The teams of the stories changed since (UTC ISO), busiest first: [{ name, stories }].
export const readJiraTeams = (sinceIso) => db.prepare(`SELECT team AS name, COUNT(*) AS stories FROM jira_stories WHERE team IS NOT NULL AND team != '' AND updated >= ? GROUP BY team ORDER BY stories DESC, team`).all(sinceIso);

export function readJiraTickets({ inSprintOnly = true } = {}) {
  return readJiraTicketsStmt.all({ inSprintOnly: inSprintOnly ? 1 : 0 });
}
