// The owner's sprint, read only: the board's active sprint (work/jira.js boardId: the setting, else the first Scrum board
// of the first project followed), every issue in it upserted into `jira_tickets` — which stories and epics exist, their
// status and who works on them, for the briefing and the chat. Tickets leaving the sprint stay, with inSprint = 0.

import { upsertJiraTicket, markTicketsOutOfSprint } from "../core/db.js";
import { isConfigured, jiraJson, boardId, fieldIds } from "../work/jira.js";

async function fetchActiveSprint(board) {
  const data = await jiraJson(`/rest/agile/1.0/board/${board}/sprint?state=active`);
  return (data.values ?? [])[0] ?? null;
}

// The whole sprint, paged. The agile API resolves `epic` to { key, name }; on Cloud an epic may only be the `parent`.
async function fetchSprintIssues(sprintId, pointsField) {
  const fields = ["summary", "status", "priority", "issuetype", "assignee", "epic", "parent", ...(pointsField ? [pointsField] : [])];
  const issues = [];
  let startAt = 0;
  for (;;) {
    const data = await jiraJson(`/rest/agile/1.0/sprint/${sprintId}/issue?startAt=${startAt}&maxResults=100&fields=${fields.join(",")}`);
    issues.push(...(data.issues ?? []));
    startAt += data.maxResults ?? 100;
    if (startAt >= (data.total ?? 0) || !data.issues?.length) break;
  }
  return issues;
}

const isEpic = (issue) => issue?.fields?.issuetype?.hierarchyLevel === 1 || /^epic$/i.test(issue?.fields?.issuetype?.name ?? "");

// { fetched, droppedFromSprint, sprint } — sprint null when the board has none running. Throws when Jira is not set up or
// does not answer.
export async function syncJiraSprint() {
  if (!isConfigured()) throw new Error("Jira is not configured (Settings › Plugins › Jira & Confluence)");
  const board = await boardId();
  const sprint = await fetchActiveSprint(board);
  if (!sprint) {
    console.log(`[jira-sync] no active sprint on board ${board}`);
    return { fetched: 0, droppedFromSprint: 0, sprint: null };
  }
  const { storyPoints } = await fieldIds();
  const issues = await fetchSprintIssues(sprint.id, storyPoints);
  for (const issue of issues) {
    const f = issue.fields ?? {};
    const epic = f.epic ?? (isEpic(f.parent) ? { key: f.parent.key, name: f.parent.fields?.summary } : null);
    upsertJiraTicket({
      key: issue.key,
      title: f.summary ?? "(no summary)",
      status: f.status?.name ?? null,
      type: f.issuetype?.name ?? null,
      priority: f.priority?.name ?? null,
      assignee: f.assignee?.displayName ?? null,
      epicKey: epic?.key ?? null,
      epicName: epic?.name ?? null,
      sprintName: sprint.name,
      storyPoints: storyPoints ? f[storyPoints] ?? null : null,
    });
  }
  const dropped = markTicketsOutOfSprint(new Set(issues.map((i) => i.key)));
  console.log(`[jira-sync] sprint "${sprint.name}": ${issues.length} tickets synced, ${dropped} dropped out of the sprint`);
  return { fetched: issues.length, droppedFromSprint: dropped, sprint: sprint.name };
}
