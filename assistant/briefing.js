// assistant/briefing.js — the morning briefing: the front page of the morning edition (edition.js writes the desk pages).
// Its material is what happened since the edition before: the plugins' briefing sources (core/plugins.js
// contributions("briefing"): GitHub, Jenkins, Jira, …), the git activity, the atlas's code signals, the on-call's alerts,
// and — while their plugins are active — Teams, mail and the calendar; the weather at the owner's home location. Written
// in the owner's language, translated into the edition's second language when one is set.

import crypto from 'crypto';
import { readRecentEvents } from '../git/gitActivity.js';
import { readTeamsFeed, insertBriefing, getBriefingForDate, countMemories, readLearningSince, readTeamsCountsBySender, readOwnerReplyTimestampsSince } from '../core/db.js';
import { dispatchChat, chatModel } from '../core/llm.js';
import { getConfig } from '../core/config.js';
import { awayNote } from '../core/away.js';
import { isPluginActive, contributions } from '../core/plugins.js';
import { ownerFirstName, assistantName, timezone, LANGUAGES } from '../core/identity.js';
import { ownerProfile } from './introduction.js';
import { aggregateUsage } from '../core/usage.js';
import { getWeatherForBriefing } from './weather.js';
import { isReserved } from './claudeReserve.js';
import { formatLocalTime, formatLocalLongDate, formatLocalDayTime } from '../core/localTime.js';
import { writeDesks, editionSince, awaySince, translateEdition, publishesOn, primaryLanguage, secondLanguage, words } from './edition.js';

// The model that writes the edition: morningBriefing.model, else the chat model.
export const deskModel = () => getConfig().morningBriefing?.model || chatModel();

// The front page of a day with nothing in any source, in the owner's language.
const QUIET = {
  en: { title: 'Quiet night', body: 'Nothing new in any source since the last edition, and no meetings today or tomorrow.', budget: 'Budget', today: 'today', week: '7 days', all: 'all time', memories: 'Memories', stored: 'stored' },
  de: { title: 'Ruhige Nacht', body: 'Seit der letzten Ausgabe nichts Neues in den Quellen, und heute und morgen keine Termine.', budget: 'Budget', today: 'heute', week: '7 Tage', all: 'gesamt', memories: 'Erinnerungen', stored: 'gespeichert' },
};

function formatTeamsForBriefing(messages, ownerRepliesByChat) {
  if (!messages || messages.length === 0) return '(no recent Teams messages)';
  const bySender = new Map();
  for (const m of messages) {
    const sender = m.from || 'Unknown';
    if (!bySender.has(sender)) bySender.set(sender, []);
    bySender.get(sender).push(m);
  }
  const owner = ownerFirstName();
  const parts = [];
  for (const [sender, msgs] of bySender) {
    // The owner's latest reply in any of this sender's chats.
    let latestReplyTs = null;
    for (const m of msgs) {
      const ts = m.chatId ? ownerRepliesByChat?.get(m.chatId) : null;
      if (ts && (!latestReplyTs || new Date(ts) > new Date(latestReplyTs))) latestReplyTs = ts;
    }
    const repliedHeader = latestReplyTs ? ` — ✓ ${owner} replied ${formatLocalDayTime(latestReplyTs)}` : '';
    parts.push(`### ${sender} (${msgs.length} message${msgs.length === 1 ? '' : 's'})${repliedHeader}`);
    for (const m of msgs) {
      const replyTs = m.chatId ? ownerRepliesByChat?.get(m.chatId) : null;
      const answered = replyTs && m.ts && new Date(replyTs).getTime() > new Date(m.ts).getTime() ? ' ✓' : '';
      parts.push(`- ${formatLocalDayTime(m.ts)}${answered} "${m.preview}"`);
    }
  }
  return parts.join('\n');
}

function formatGitForBriefing(events) {
  if (!events || events.length === 0) return '(no git activity since the edition before)';
  const byRepo = new Map();
  for (const e of events) {
    if (!byRepo.has(e.repo)) byRepo.set(e.repo, []);
    byRepo.get(e.repo).push(e);
  }
  const parts = [];
  for (const [repo, commits] of byRepo) {
    parts.push(`### ${repo} (${commits.length} commit${commits.length === 1 ? '' : 's'})`);
    for (const c of commits.slice(0, 15)) parts.push(`- ${formatLocalDayTime(c.ts)} ${c.author}: ${(c.message || '').slice(0, 80)}`);
    if (commits.length > 15) parts.push(`  ... +${commits.length - 15} more`);
  }
  return parts.join('\n');
}

// Per Teams contact over the last days: messages, and how the assistant's drafts fared (corrections, matches, the
// owner's own replies with no draft to compare).
function aggregateContactMetrics(days = 7) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const contacts = new Map();
  const blank = (name, lastInteraction) => ({ name, messageCount: 0, lastInteraction, corrections: 0, passiveMatches: 0, passiveDiverge: 0, positives: 0, ownerManual: 0 });
  for (const row of readTeamsCountsBySender(since)) {
    if (!row.sender) continue;
    contacts.set(row.sender, { ...blank(row.sender, row.lastTs), messageCount: row.msgCount });
  }
  for (const e of readLearningSince(since)) {
    const name = e.contactName || 'Unknown';
    if (!contacts.has(name)) contacts.set(name, blank(name, e.timestamp));
    const c = contacts.get(name);
    if (e.timestamp > (c.lastInteraction || '')) c.lastInteraction = e.timestamp;
    if (e.outcome === 'correction') c.corrections++;
    else if (e.outcome === 'passive_match') c.passiveMatches++;
    else if (e.outcome === 'passive_diverge') c.passiveDiverge++;
    else if (e.outcome === 'positive') c.positives++;
    else if (e.outcome === 'owner_manual') c.ownerManual++;
  }
  // The diverge rate counts only turns the assistant drafted; the owner's own replies carry no signal about it.
  return [...contacts.values()]
    .map((c) => {
      const drafted = c.corrections + c.passiveMatches + c.passiveDiverge + c.positives;
      return { ...c, drafted, correctionRate: drafted > 0 ? ((c.corrections + c.passiveDiverge) / drafted * 100).toFixed(0) : null };
    })
    .sort((a, b) => b.messageCount - a.messageCount)
    .slice(0, 10);
}

function formatContactMetrics(metrics) {
  if (!metrics || metrics.length === 0) return '';
  const name = assistantName();
  return metrics.map((c) => {
    const parts = [`- **${c.name}**: ${c.messageCount} msgs`];
    if (c.drafted > 0) {
      parts.push(`${name} drafted ${c.drafted}× (${c.corrections + c.passiveDiverge} corrections, ${c.correctionRate}% diverge)`);
      if (c.positives > 0) parts.push(`${c.positives} thumbs-up`);
    }
    if (c.ownerManual > 0) parts.push(`${c.ownerManual} manual replies (no ${name} draft)`);
    parts.push(`last: ${c.lastInteraction ? new Date(c.lastInteraction).toISOString().slice(0, 10) : '?'}`);
    return parts.join(', ');
  }).join('\n');
}

// dateStr in generateBriefing() stays UTC-ISO on purpose: it is the dedup key of getBriefingForDate(). The model reads
// the local date with its weekday.
const briefingHeaderDate = (now) => `${formatLocalLongDate(now)} (${timezone()}, currently ${formatLocalTime(now)})`;

const FALLBACK_HEADER = '## Morning Briefing (auto-generated fallback)';
// A stored fallback is retried at most this often (the scheduler ticks every minute; each retry gathers all sources and
// calls the model).
const FALLBACK_RETRY_MS = 30 * 60_000;
let lastFallbackAttemptAt = 0;

// A fallback: the front page unwritten (the model was out of reach), or the desk pages (edition.js) or their translation
// missing.
export const isFallbackBriefing = (briefing) => !!briefing && (briefing.content?.startsWith(FALLBACK_HEADER) || briefing.pages == null);

const writer = (systemInstruction) => async ({ prompt }) => (await dispatchChat({
  question: prompt, systemInstruction, model: deskModel(), caller: 'briefing', maxTurns: 1, useCase: 'briefing',
}))?.text ?? '';

// The morning edition's desk pages (edition.js), or null when the writer failed (the briefing is tried again).
async function deskPages(now) {
  try {
    const { ATLAS_REPOS, busyAreas } = await import('./atlas/index.js');
    return await writeDesks({
      now, known: ATLAS_REPOS, areasOf: (repos) => busyAreas(repos),
      write: writer('You write the desk pages of a morning newspaper. Follow the page format exactly. Markdown inside a page.'),
    });
  } catch (e) {
    if (isReserved(e)) console.log(`[briefing] desk pages: ${e.message}`);
    else console.error('[briefing] desk pages failed:', e.message);
    return null;
  }
}

// What the active plugins bring for the front page: [{ title, text }] of those with something to say.
async function pluginMaterial(sinceIso) {
  const out = [];
  for (const s of contributions('briefing')) {
    try {
      const text = await s.read({ sinceIso });
      if (text) out.push({ key: s.key, title: s.title, text: String(text) });
    } catch (e) {
      console.warn(`[briefing] ${s.plugin}/${s.key} failed: ${e.message}`);
    }
  }
  return out;
}

export async function generateBriefing({ force = false } = {}) {
  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10);
  const lang = primaryLanguage();

  // A stored fallback never blocks a retry, or one hiccup would serve degraded content all day. `force`: the
  // regenerate endpoint.
  const existing = getBriefingForDate(dateStr);
  const existingIsFallback = isFallbackBriefing(existing);
  if (existing && !force && !existingIsFallback) {
    console.log('[briefing] already generated today, skipping');
    return existing;
  }
  // What it covers: since the edition before (edition.js) — a Monday's since Friday's, the weekend in it.
  const since = editionSince(now);
  const windowHours = Math.ceil(Math.max(24, (now - Date.parse(since)) / 3600_000));
  const sinceStamp = formatLocalDayTime(since);
  // The first day back at work (core/away.js): weeks on one page, so more of each source, and what waits comes first.
  const comesBack = !!awaySince(now), most = (n) => (comesBack ? n * 4 : n);

  console.log('[briefing] generating morning briefing...');
  const sources = {};
  sources.plugins = await pluginMaterial(since);

  if (isPluginActive('mail-calendar')) {
    try {
      const { formatUpcoming } = await import('./calendarSync.js');
      sources.calendar = formatUpcoming(2);
    } catch (e) {
      console.warn('[briefing] calendar read failed:', e.message);
      sources.calendar = '';
    }
    try {
      const { recentMail, formatMail } = await import('./mail.js');
      const { sourceLabels } = await import('./mailCalendar.js');
      sources.mail = formatMail(recentMail({ hours: windowHours, limit: most(25) }));
      sources.mailLabel = sourceLabels().mailShort;
    } catch (e) {
      console.warn('[briefing] mail read failed:', e.message);
      sources.mail = '';
    }
  }

  // Code signals from the atlas (what the code is doing that no fact says).
  try {
    const { formatAtlasSignals } = await import('./atlas/index.js');
    sources.structure = formatAtlasSignals();
  } catch (e) {
    console.warn('[briefing] code signals failed:', e.message);
    sources.structure = '';
  }

  // On-call: what it alerted since the edition before, with the owner's answers (brain/modules/onCall, where it runs:
  // the watchdog plugin's module — no brainOnCall block switches it).
  try {
    if (isPluginActive('watchdog')) {
      const owner = ownerFirstName();
      const { readRounds } = await import('../brain/modules/onCall/store.js');
      sources.oncall = [...readRounds({ state: 'alerted', since, limit: most(20) }), ...readRounds({ state: 'kept', since, limit: most(20) })]
        .map((r) => `- ${formatLocalDayTime(r.alertedAt ?? r.createdAt)} ${r.verdict.kind}${r.verdict.scope ? ` [${r.verdict.scope}]` : ''}: ${r.verdict.title} — ${r.verdict.message}${r.answer ? ` (${owner}: ${r.answer}${r.reason ? `, ${r.reason}` : ''})` : ' (not answered yet)'}`)
        .join('\n');
    }
  } catch (e) {
    console.warn('[briefing] on-call read failed:', e.message);
    sources.oncall = '';
  }

  // Teams: the messages since the edition before (readTeamsFeed is last-N with no time cutoff: without the filter a quiet
  // day pulls week-old messages in and the model calls them "yesterday"), the owner's replies of the last week, and how
  // the assistant's drafts fared per contact.
  let ownerRepliesByChat = new Map();
  if (isPluginActive('teams')) {
    try {
      sources.teams = readTeamsFeed(most(50))
        .map((t) => ({ from: t.from || t.sender, chatId: t.chatId, preview: (t.body || t.message || '').slice(0, 150), ts: t.ts || t.timestamp }))
        .filter((t) => t.ts && t.ts >= since);
      ownerRepliesByChat = readOwnerReplyTimestampsSince(new Date(Math.min(Date.parse(since), Date.now() - 7 * 86_400_000)).toISOString());
      sources.contactMetrics = aggregateContactMetrics(7);
    } catch (e) {
      console.warn('[briefing] Teams read failed:', e.message);
      sources.teams = [];
    }
  }

  try {
    sources.git = readRecentEvents({ hours: windowHours, limit: most(50) })
      .map((e) => ({ repo: e.repo, branch: e.refs || null, message: e.subject, author: e.author, ts: e.ts || e.timestamp }));
  } catch (e) {
    console.warn('[briefing] git events failed:', e.message);
    sources.git = [];
  }

  try {
    const usage = aggregateUsage();
    sources.budget = {
      today: { calls: usage.totals.today.calls, costUsd: usage.totals.today.costUsd },
      last7d: { calls: usage.totals.last7d.calls, costUsd: usage.totals.last7d.costUsd },
      allTime: { calls: usage.totals.allTime.calls, costUsd: usage.totals.allTime.costUsd },
    };
  } catch (e) {
    console.warn('[briefing] usage read failed:', e.message);
    sources.budget = null;
  }

  try {
    sources.memoryCount = countMemories();
  } catch (e) {
    console.warn('[briefing] memory count failed:', e.message);
    sources.memoryCount = null;
  }

  try {
    sources.weather = await getWeatherForBriefing();
  } catch (e) {
    console.warn('[briefing] weather fetch failed:', e.message);
    sources.weather = null;
  }

  const activityCount = sources.plugins.length + (sources.teams || []).length + (sources.git || []).length
    + [sources.calendar, sources.mail, sources.oncall].filter(Boolean).length;

  // Stored unless it is no better than today's fallback already kept (one per retry would stack: only 30 are kept).
  const store = (content, pages) => {
    const frontFailed = content.startsWith(FALLBACK_HEADER);
    if (frontFailed || pages === null) {
      lastFallbackAttemptAt = Date.now();
      if (existingIsFallback && (frontFailed || !existing.content.startsWith(FALLBACK_HEADER))) return existing;
    }
    const briefing = { id: crypto.randomUUID(), content, sources, generatedAt: now.toISOString(), pages };
    insertBriefing(briefing);
    console.log(`[briefing] morning briefing stored (${pages ? `${pages.sides[pages.primary].desks.length} desk pages` : 'no desk pages'})`);
    return briefing;
  };
  let pages = await deskPages(now);
  // The second language translated from the first; one that fails leaves the edition owed (tried again, as the desks).
  const finish = async (content) => {
    const to = secondLanguage();
    if (pages && to && !content.startsWith(FALLBACK_HEADER)) {
      try {
        await translateEdition(pages, content, { to, write: writer('You translate a newspaper. Keep its format exactly.') });
      } catch (e) {
        if (isReserved(e)) console.log(`[briefing] ${LANGUAGES[to].name} edition: ${e.message}`);
        else console.error(`[briefing] ${LANGUAGES[to].name} edition failed:`, e.message);
        pages = null;
      }
    }
    return store(content, pages);
  };

  if (activityCount === 0) {
    console.log('[briefing] zero activity across all sources, skipping the model');
    const q = QUIET[lang] ?? QUIET.en;
    const b = sources.budget;
    const content = `## ${q.title} — ${dateStr}\n\n${q.body}\n\n` +
      (b ? `**${q.budget}:** ${q.today} $${b.today.costUsd.toFixed(2)} | ${q.week} $${b.last7d.costUsd.toFixed(2)} | ${q.all} $${b.allTime.costUsd.toFixed(2)}\n` : '') +
      (sources.memoryCount != null ? `**${q.memories}:** ${sources.memoryCount} ${q.stored}` : '');
    return finish(content);
  }

  const owner = ownerFirstName(), name = assistantName();
  const sections = [];
  if (sources.weather) {
    sections.push(`## Weather\nCurrent: ${sources.weather.current}, Humidity: ${sources.weather.humidity}%\nToday: High ${sources.weather.high}°C / Low ${sources.weather.low}°C — ${sources.weather.forecastDesc}`);
  }
  for (const p of sources.plugins) sections.push(`## ${p.title} (since ${sinceStamp})\n${p.text}`);
  if (sources.calendar) sections.push(`## Calendar (today + tomorrow)\n${sources.calendar}`);
  if (sources.mail) sections.push(`## Inbox — ${sources.mailLabel} mail since ${sinceStamp}, read by ${name} ([NEEDS YOU] first with what to do; newsletters and automated mail left out)\n${sources.mail}`);
  if (sources.structure) sections.push(`## Code signals (from the atlas)\n${sources.structure}`);
  if (sources.oncall) sections.push(`## On-call (its alerts since the last edition, with ${owner}'s answers)\n${sources.oncall}`);
  if (sources.teams?.length) sections.push(`## Teams Messages (since ${sinceStamp})\n${formatTeamsForBriefing(sources.teams, ownerRepliesByChat)}`);
  if (sources.git?.length) sections.push(`## Git Activity (since ${sinceStamp})\n${formatGitForBriefing(sources.git)}`);
  if (sources.budget) {
    const b = sources.budget;
    sections.push(`## Budget\nToday: ${b.today.calls} calls, $${b.today.costUsd.toFixed(2)} | Last 7d: ${b.last7d.calls} calls, $${b.last7d.costUsd.toFixed(2)} | All-time: $${b.allTime.costUsd.toFixed(2)}`);
  }
  if (sources.memoryCount != null) sections.push(`## Long-term Memory\n${sources.memoryCount} memories stored`);
  if (sources.contactMetrics?.length) sections.push(`## Contact Interactions (last 7 days)\n${formatContactMetrics(sources.contactMetrics)}`);

  const language = LANGUAGES[lang].name;
  // Whether the owner is away, or back today: a fact the page is written around, not advice.
  const absence = comesBack
    ? `${owner} is back at work today and was away since the last edition they read (${sinceStamp}): this page is all they get about that time. Tell the whole of it, by topic and not by day, how each thing ended rather than its steps. The story right after the weather is what waits for ${owner}: who turned to them personally while they were away and is not answered (✓) yet, about what, and since when — a request that was to wait for their return above all. That is a fact about their inbox, not a task.`
    : awayNote(now) && `${awayNote(now)} It is no working day for them: a meeting of today is not theirs to attend, and a request that waits for their return is not pending.`;
  const frontPrompt = `Write the front page of ${owner}'s morning newspaper. Today is ${briefingHeaderDate(now)}.${absence ? ` ${absence}` : ''}

Here is the raw data:

${sections.join('\n\n')}

Every event line carries an explicit weekday and date stamp (e.g. "Tue 21.07 19:42"). Use ONLY these stamps for any temporal wording — never invent relative phrasing like "last night" or "this morning" unless the stamp matches yesterday or today relative to the date above. An event from two days ago is named by its weekday, not guessed.

Write it in ${language}, in markdown, under ${comesBack ? 700 : 400} words: first a section "## ${words(lang).weather}" with the weather in one line (left out when there is no weather), then one "## " heading per story or topic, the biggest story first (its heading is the paper's headline); names, ticket keys, repos and product names stay as they are. It is PURE INFORMATION: a factual digest of what happened since the edition before (${sinceStamp}) and which topics are moving. Do NOT create tasks, recommendations, calls to action, "you should", priority rankings or a plan for the day — ${owner} manages their own work. Items marked "✓" or "✓ ${owner} replied …" are already answered — do not list them as outstanding; mention them only when they matter for context. Contact Interactions: "manual replies" were written by ${owner}, with no draft by ${name}, so they say nothing about ${name}'s drafts; judge ${name} only where "${name} drafted N×" is present (a high diverge rate: ${owner} overrides the drafts; a low one with thumbs-up: they fit).`;

  let content;
  try {
    // The reader's profile (getting to know them, assistant/introduction.js): what to lead with, in what tone.
    const reader = ownerProfile()?.text;
    content = await writer(`You write the front page of a morning newspaper in ${language}. Use markdown. Be direct and put what matters most first.${reader ? `\n\nThe paper's one reader, ${owner} — their profile (lead with what matters to them, in the tone they like; it never turns the paper into advice):\n${reader}` : ""}`)({ prompt: frontPrompt });
    if (!content.trim()) throw new Error('the writer returned nothing');
  } catch (e) {
    // Claude in reserve or out of reach: the raw briefing now, the written one later (a fallback is tried again).
    if (isReserved(e)) console.log(`[briefing] ${e.message}`);
    else console.error('[briefing] front page failed:', e.message);
    content = `${FALLBACK_HEADER}\n\nThe model was unavailable. Raw data:\n- ${(sources.git || []).length} git events\n- ${(sources.teams || []).length} Teams messages\n` +
      sources.plugins.map((p) => `- ${p.title}`).join('\n');
  }
  return finish(content);
}

// Today's edition due but not out: "network" while it waits for the work network (morningBriefing.requiresWorkNetwork),
// "press" while it is written or tried again (a fallback); null when it is out or not due yet. networkUp(): background.js
// isWorkNetworkUp, passed in — background.js imports this module.
export function editionPending({ now = new Date(), networkUp }) {
  const cfg = getConfig().morningBriefing ?? {};
  if (!publishesOn(now)) return null;
  const hour = cfg.hour ?? 8, minute = cfg.minute ?? 30;
  if (now.getHours() < hour || (now.getHours() === hour && now.getMinutes() < minute)) return null;
  const today = getBriefingForDate(now.toISOString().slice(0, 10));
  if (today && !isFallbackBriefing(today)) return null;
  return cfg.requiresWorkNetwork && !networkUp() ? 'network' : 'press';
}

/** False when today's briefing is missing, or is a fallback due for a retry. */
export function todayBriefingExists() {
  const existing = getBriefingForDate(new Date().toISOString().slice(0, 10));
  if (!isFallbackBriefing(existing)) return !!existing;
  return Date.now() - Math.max(Date.parse(existing.generatedAt), lastFallbackAttemptAt) < FALLBACK_RETRY_MS;
}
