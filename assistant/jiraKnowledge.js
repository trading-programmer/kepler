// assistant/jiraKnowledge.js — what the teams' Jira stories say, as knowledge: a story taken into an active sprint and
// past New owes a "planned" fact, one closed a "done" fact, or a "dropped" one when its resolution is no delivery (Won't
// Do, Duplicate, Cannot Reproduce, Rejected); jira/teamStories.js sets the debt. A few at a time, one fast-model call for
// them; each fact stored with its ticket, team and repo tags (source "jira", half a year). Its ticket: tag links it to
// the code its commits changed (assistant/atlas/links.js). A closed fact supersedes the story's planned one. A store
// that throws leaves the debt (the next tick tries again); a story the writer had nothing to say about is settled
// without one, or it would be asked for again on every tick.

import { readOwedJiraStories, settleJiraStory } from "../core/db.js";

const BATCH = 4;
// Resolutions that delivered; any other closed the story without (Won't Do, Duplicate, Cannot Reproduce, Rejected).
const DELIVERED = /^(done|fixed)$/i;
const kindOf = (s) => (!s.owesDone ? "PLANNED" : !s.resolution || DELIVERED.test(s.resolution)
  ? `DONE (resolved ${String(s.resolved).slice(0, 10)})` : `DROPPED (${s.resolution}, ${String(s.resolved).slice(0, 10)})`);
const cut = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

function storyBlock(s) {
  return [`### ${s.key} — ${kindOf(s)}`,
    `${s.team ? `Team ${s.team} · ` : ""}${s.type ?? "Story"} · components: ${s.components.join(", ") || "none"} · status ${s.status ?? "?"}${s.assignee ? ` · ${s.assignee}` : ""}`,
    `Title: ${s.title}`,
    s.description ? `Description: ${cut(s.description, 1200)}` : null,
    s.acceptance ? `Acceptance criteria: ${cut(s.acceptance, 600)}` : null].filter(Boolean).join("\n");
}

export function knowledgePrompt(stories) {
  return `Below are Jira stories from the owner's Jira. For each, write ONE fact for a knowledge base engineers search later: concrete — which product, component, feature or behaviour, and why if the story says so — one or two sentences in English, starting with the ticket key and, in parentheses, the team (when the story has one) and the component, e.g. "PROJ-123 (Team Blue, Checkout): …". A PLANNED story (taken into the running sprint): what is planned. A DONE story: what changed, with its date. A DROPPED story: that it will not be done, with its resolution (Won't Do, Duplicate, …) and the reason if the story gives one — never as if it were delivered. Name a repository only if the story names it. Leave out a story that says nothing concrete (a placeholder, a recurring chore).
Answer only with JSON: [{"key": "PROJ-123", "fact": "…", "repos": []}]

${stories.map(storyBlock).join("\n\n")}`;
}

export const parseFacts = (text) => {
  const m = String(text ?? "").match(/\[[\s\S]*\]/);
  if (!m) throw new Error("the writer's answer has no JSON list");
  return JSON.parse(m[0]).filter((f) => f && typeof f.key === "string" && typeof f.fact === "string" && f.fact.trim());
};

async function writeFacts(question) {
  const { callBrainLlm } = await import("../brain/llm.js");
  const { fastModel } = await import("../core/llm.js");
  const res = await callBrainLlm({ caller: "jira-knowledge", model: fastModel(), systemInstruction: "You turn Jira stories into short knowledge-base facts. Answer only with JSON.", question, maxTurns: 1, disableThinking: true });
  return res.text ?? "";
}

async function rememberFact(story, f) {
  const { addMemory } = await import("./memoryStore.js");
  const done = !!story.owesDone;
  await addMemory(f.fact.trim(), { kind: "jira", context: `${story.key} ${kindOf(story).split(" ")[0].toLowerCase()}` }, null, {
    source: "jira",
    entities: [`ticket:${story.key}`, ...(story.team ? [`team:${story.team}`] : []), ...(f.repos ?? []).map((r) => `repo:${r}`)],
    validDays: 180,
    supersedes: done ? (m) => m.source === "jira" && String(m.content).startsWith(`${story.key} `) : null,
  });
}

// One tick: the oldest owed stories, their facts stored. write(question) → the writer's text; remember(story, fact).
export async function keepJiraKnowledge({ write = writeFacts, remember = rememberFact, limit = BATCH } = {}) {
  const stories = readOwedJiraStories(limit);
  if (!stories.length) return { kept: 0, skipped: 0 };
  const facts = parseFacts(await write(knowledgePrompt(stories)));
  let kept = 0, skipped = 0;
  for (const s of stories) {
    const f = facts.find((x) => x.key === s.key);
    if (f) { await remember(s, f); kept++; } else skipped++;
    settleJiraStory(s.key, { owesNew: false, owesDone: false });
  }
  return { kept, skipped };
}
