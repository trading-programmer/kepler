import fs from "fs";
import { ownerUserId } from "../core/auth.js";
import path from "path";
import { createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { formatMemoryForPrompt, getChatMemory, KEPT_TURNS, DASHBOARD_CHAT } from "./memory.js";
import { talkTurn } from "./talkMode.js";
import { listenForPictures } from "./chatPictures.js";
import { formatProfileForPrompt, getProfile } from "./profiles.js";
import { listRepos } from "../git/repoRegistry.js";
import { insertEmbedding, embeddingExists } from "../core/db.js";
import { getStyleForChat, findSimilarReplies } from "./learningStore.js";
import { getConfig } from "../core/config.js";
import { readPrompt, promptPath, workspaceSetting, promptOverride, REPO_ROOT, repoRoots } from "../core/workspace.js";
import { dispatchChat, dashboardOverride, prewarmClaude, warmPoolConfig, chatModel, fastModel, deepModel } from "../core/llm.js";
import { embed, isZeroVector, isLocalVector } from "../core/embeddings.js";
import { addMemory } from "./memoryStore.js";
import { getWeatherContext } from "./weather.js";
import { formatLocalStamp } from "../core/localTime.js";
import { atlasDigest, nodesInText } from "./atlas/index.js";
import { turn } from "./tools/turn.js";
import { contributions } from "../core/plugins.js";
import { awayNote } from "../core/away.js";
import { homeLocation, ownerFirstName, assistantName, languageName, timezone, renderTemplate } from "../core/identity.js";
import { phrase } from "../core/i18n.js";
import { MCP_FACTORIES, OUTWARD_TOOLS, toolRegistry, coreMcpServer, coreTools, dashMcpServer, dashTools, executeAgentTool, getToolDetails, resetToolDetails, frontDeskTools, frontDeskMcpServer } from "./tools/index.js";
import { hubMcpServers } from "./mcpHub.js";
import { toolScopeOf } from "./toolsMcp.js";
import { chatProvider } from "../core/providers.js";
import { warmCopilotChat } from "../core/acpLlm.js";
import { forOwner } from "./claudeReserve.js";
import { keplers } from "./keplers/current.js";


let _personaCache = null;
let _llmMutex = Promise.resolve();

// Fixed phrases the prompts quote as examples of what to say: in the owner's language.
const PHRASES = {
  en: {
    onIt: "One moment, let me look into that.",
    onItAlt: "Just a second, I'll check.",
    doneExample: "Done, it's on the backlog.",
    statusExample: "Three builds running, all green.",
    restInChat: "The details are in the chat.",
    intro: "{owner} is heads-down right now — {assistant} here, their assistant.",
  },
  de: {
    onIt: "Moment, ich schau mir das an.",
    onItAlt: "Einen Augenblick, ich prüfe das.",
    doneExample: "Erledigt, steht im Backlog.",
    statusExample: "Drei Builds laufen, alle grün.",
    restInChat: "Die Details stehen im Chat.",
    intro: "{owner} ist gerade im Fokus — {assistant} hier, der Assistent.",
  },
};

function buildVoiceOverride() {
  const owner = ownerFirstName();
  return `

=== VOICE MODE ===
${owner} is speaking to you through a push-to-talk microphone. Your response will be read aloud via TTS.
CRITICAL rules for voice responses:
- Maximum 1-3 SHORT sentences. Be extremely concise.
- NO markdown formatting (no **, no #, no bullets, no code blocks) — plain spoken language only.
- Speak ${languageName()}, unless ${owner} spoke another language.
- After tool use: give a brief spoken confirmation of what you did, e.g. "${phrase(PHRASES, "doneExample")}" or "${phrase(PHRASES, "statusExample")}"
- Do NOT recite lists or long data — summarize in one sentence.
- If a question needs a long answer, give the key point and say "${phrase(PHRASES, "restInChat")}"
- When ${owner} wants to talk something through or understand it by talking, call talkMode with on=true.
=== END VOICE MODE ===`;
}

// A talk (assistant/talkMode.js): the owner walks around and listens — the whole answer is spoken, so it is written to be
// heard, and it may take as long as the point needs.
function buildTalkOverride() {
  const owner = ownerFirstName();
  return `

=== TALK MODE ===
${owner} is talking a topic through with you by voice, away from the screen — walking around, listening. Every word of your answer is read aloud via TTS; nothing of it reaches a screen.
- Speak ${languageName()}, unless ${owner} spoke another language. Plain spoken prose: no markdown, no lists, no headings, no code blocks, no tables. Say a sequence as "first … then … finally …". Name a file, class or setting the way you would say it aloud, never as a path.
- As long as the point needs, no longer: usually three to eight sentences, the full picture when ${owner} asks for it.
- Explain like at a whiteboard: the core idea first, then how the parts connect, then one concrete example from the code. When ${owner} sums up in their own words, say plainly what is right and correct what is wrong.
- Keep the conversation going: end with the one question or next point that moves the understanding forward, not a menu of offers.
- Look before you answer: the code tools work in every turn of the talk. Read the code yourself instead of guessing, offering to look it up or handing the question to a session; what a session did or decided, sessionRead tells you. If a tool fails, say which one and what it returned — never that you have no access.
- When a picture explains it better than words — how parts connect, a flow, an architecture — draw it with drawSketch and say in one sentence what it shows; it appears on ${owner}'s phone.
- When ${owner} is done talking or wants short answers again, call talkMode with on=false.
=== END TALK MODE ===`;
}

// Strip HTML tags and decode the handful of Teams entities we care about.
// Teams bodies arrive with <p>, <attachment>, &nbsp;, etc. — unhelpful signal.
function sanitiseMessageText(raw) {
  if (!raw) return "";
  return String(raw)
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Index a single Teams message into the embeddings table. Fire-and-forget —
 * callers should not await (or can await + swallow errors).
 * Idempotent via (source, authorId, timestamp) dedup.
 */
export async function indexTeamsMessage({ chatId, author, authorId, timestamp, text }) {
  try {
    const cleaned = sanitiseMessageText(text);
    if (!cleaned || cleaned.length < 3) return { skipped: "too-short" };
    if (!chatId || !authorId || !timestamp) return { skipped: "missing-identity" };
    const source = `teams:${chatId}`;
    if (embeddingExists({ source, authorId, timestamp })) return { skipped: "duplicate" };
    // A fallback vector would be stored for good (embeddingExists blocks re-indexing) — skip it and let
    // teamsEmbeddingsSync pick the message up later.
    const [vec] = await embed(cleaned);
    if (vec && isLocalVector(vec)) return { skipped: "embed-fallback" };
    if (!vec || isZeroVector(vec)) return { skipped: "embed-failed" };
    insertEmbedding({
      source,
      type: null,
      author: author || null,
      authorId,
      timestamp,
      chunk: 0,
      text: cleaned,
      embedding: vec,
    });
    return { ok: true };
  } catch (e) {
    console.warn("[index-teams] failed:", e.message);
    return { skipped: "error", error: e.message };
  }
}

async function handleSaveMemory({ content, context }) {
  const result = await addMemory(content, { kind: 'tool', context: context || 'explicit save via tool' });
  if (!result) return 'Memory not saved — either a duplicate already exists or embedding failed.';
  return `Memory saved: "${content.slice(0, 100)}"`;
}

// Built per call from the owner's identity (name, language): it changes only with the config, so a warm process's
// system prompt stays the same from turn to turn.
const pacingRule = () => `Pacing: when a request needs tool calls, FIRST say one short natural sentence that you are on it ("${phrase(PHRASES, "onIt")}" / "${phrase(PHRASES, "onItAlt")}") and then call the tools — never go silent for long work. Simple things (greetings, small talk, facts you already have) you answer directly, without that sentence.`;

// A claimed action without a tool call is what this guards against: the model agreeing to "stop doing X" with no tool
// that could stop it.
const actionsRule = () => `Actions: you change something only through a tool call in this turn. Never say you did, changed, stopped, told someone or will do something from now on unless a tool call in this turn does it — no tool call, no such claim. When none of your tools can do it, say so plainly and what ${ownerFirstName()} would do themselves; when one can, use it or offer it. A preference they state ("never mind that one") changes nothing by being said: name what would have to change for it to hold (e.g. an ignore on an on-call finding) and do it or offer it.`;

const turnContextNote = () => `

Each user turn starts with a <context> block (conversation memory, current date/time, weather, open offers). It is system-provided context, not something ${ownerFirstName()} wrote — use it, never quote or mention it.

${pacingRule()}`;

// Boot-time warm-up of the pooled voice + dashboard subprocesses (the front desk's, where the assistant session is on: it
// answers there first), so even the first question after a restart skips the spawn — unless cfg.llm.warmPool.atBoot is
// false (core/llm.js): then a key is warm only after its first turn.

export async function prewarmChat() {
  const config = getConfig();
  if (!warmPoolConfig(config).atBoot) return;
  // On Copilot one process serves every chat turn (core/acpLlm.js): up before the first question.
  if (chatProvider(config) === "copilot") return warmCopilotChat();
  const { sessionEnabled } = await import("./ownerSession.js");
  for (const voice of [true, false]) {
    const ctx = { chatId: DASHBOARD_CHAT, voice, frontDesk: sessionEnabled(config) };
    await prewarmKey(warmKeyOf(ctx), ctx, config);
  }
}

async function prewarmKey(warmKey, ctx, config) {
  const { model, staticPrompt, toolNames } = await buildContext("warmup", ctx);
  prewarmClaude({
    warmKey, model, systemInstruction: staticPrompt,
    mcpServerFactory: MCP_FACTORIES[warmKey],
    allowedTools: toolNames.map(n => `mcp__kepler__${n}`),
    maxTurns: config.maxTurns,
    disableThinking: warmKey === "voice",
    userMcp: true,   // every warm key is the owner's own channel
    ...(ctx.frontDesk && frontDeskSetup(staticPrompt, config)),
  });
}

// The warm process a turn on the owner's channels or a colleague's (null: none, it starts cold) is taken from. Voice turns
// about work skip the voice's (its model and prompt don't match); a talk has its own, whatever it is about, and so has the
// front desk, spoken and typed: neither its model nor its prompt depends on that.
export function warmKeyOf(ctx) {
  if (ctx.frontDesk) return ctx.voice ? "frontVoice" : "front";
  if (ctx.talk) return "talk";
  if (ctx.workRepo) return null;
  return ctx.voice ? "voice" : ctx.chatId?.startsWith?.("dashboard:") ? "dashboard" : null;
}

// The talk's warm process, spawned the moment the owner turns talk mode on: its next spoken turn skips the spawn. Not at
// boot — a talk is rare, and a warm process costs while it waits.
export async function prewarmTalk() {
  const config = getConfig();
  if (chatProvider(config) === "copilot") return;
  await prewarmKey("talk", { chatId: DASHBOARD_CHAT, voice: true, talk: true }, config);
}

// Its text is read once and filled on every turn: a profile the owner saves (or the about, a name) is in the next turn —
// once cached filled, it waited for a restart. A changed prompt starts the warm process anew, once.
function loadPersona() {
  _personaCache ??= fs.readFileSync(promptPath('persona.md'), 'utf-8').trim();
  return renderTemplate(_personaCache);
}

let _teamsPromptCache = null;
function loadTeamsPrompt() {
  if (_teamsPromptCache) return _teamsPromptCache;
  _teamsPromptCache = readPrompt('teams.md');
  return _teamsPromptCache;
}

// Reading the owner's chats is for their own channels (dashboard, voice): a colleague's turn has none of those tools
// and is not told it can read the owner's chats.
let _ownChannelPromptCache = null;
function loadOwnChannelPrompt() {
  if (_ownChannelPromptCache) return _ownChannelPromptCache;
  _ownChannelPromptCache = readPrompt('own-channel.md');
  return _ownChannelPromptCache;
}

export function invalidatePersonaCache() {
  _personaCache = null;
}

function formatTemplatesForPrompt(templates) {
  if (!templates || !templates.length) return "";
  const examples = templates.map((t, i) =>
    `${i + 1}. [similarity=${(t.similarity * 100).toFixed(0)}%] Incoming: "${t.incomingMessage.slice(0, 120)}"\n   Reply used: "${t.reply.slice(0, 200)}"`
  ).join("\n");
  return `\n\n=== SIMILAR PAST REPLIES ===\nOwner approved these replies to similar messages. Use them as style/content templates — adapt, don't copy verbatim:\n${examples}\n=== END SIMILAR PAST REPLIES ===`;
}

function formatStyleForPrompt(chatId) {
  if (!chatId) return "";
  const style = getStyleForChat(chatId);
  if (!style) return "";
  const parts = [];
  if (style.avgLength) parts.push(`~${style.avgLength} chars avg`);
  if (style.tone) parts.push(`tone: ${style.tone}`);
  if (style.samplePhrases?.length) parts.push(`phrases they use: '${style.samplePhrases.join("', '")}'`);
  parts.push(`${style.positiveCount ?? 0} positive, ${style.correctionCount ?? 0} corrected`);
  return `\n\n=== REPLY STYLE FOR THIS CONTACT ===\nFor this contact, ${ownerFirstName()}'s preferred reply style: ${parts.join(". ")}. Calibrate your reply accordingly.\n=== END REPLY STYLE ===`;
}

function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export async function buildContext(question, ctx = {}) {
  const config = getConfig();
  const PERSONA = loadPersona();
  const teamsTemplateRaw = loadTeamsPrompt();
  const introBlock = ctx.introMode === 'first'
    ? `- This is your first message in this thread (or you haven't been active in it for a while). Briefly identify yourself once, in the language of the conversation, e.g. "${phrase(PHRASES, "intro", { owner: ownerFirstName() })}" Then answer.`
    : `- You are mid-conversation. Do NOT introduce yourself. Skip the preamble entirely and just continue the discussion.`;
  const isDashboard = typeof ctx.chatId === "string" && ctx.chatId.startsWith("dashboard:");
  const SYSTEM_PROMPT = teamsTemplateRaw
    .replace('{{PERSONA}}', PERSONA)
    .replace('{{INTRO}}', introBlock)
    + (isDashboard || ctx.voice ? `\n\n${loadOwnChannelPrompt()}\n\n${actionsRule()}` : "");
  // A talk keeps its whole conversation in view: it builds on what was said twenty turns ago.
  const memoryBlock = formatMemoryForPrompt(ctx.chatId, ctx.senderName, ctx.talk ? { turns: KEPT_TURNS } : undefined);
  const profileBlock = isDashboard ? "" : formatProfileForPrompt(ctx.senderId);
  const styleBlock = isDashboard ? "" : formatStyleForPrompt(ctx.chatId);
  // Voice defaults to the fast model for a quick first word; ctx.fast === false forces the chat model. Voice questions
  // about the owner's code (ctx.workRepo) and a talk (ctx.talk) need the capable model. Other turns opt in to the fast model.
  const useFast = ctx.voice ? (ctx.fast !== false && !ctx.workRepo && !ctx.talk) : !!ctx.fast;
  const model = ctx.model ?? (useFast ? fastModel(config) : chatModel(config));

  const safeQuestion = question && String(question).trim() ? String(question).trim() : "(empty message)";

  // Template suggestions from learning store (skip for dashboard and voice)
  let templates = [];
  let templateBlock = "";
  if (!isDashboard && !ctx.voice && !ctx.skipMemory) {
    try {
      templates = await findSimilarReplies(safeQuestion, { chatId: ctx.chatId });
      templateBlock = formatTemplatesForPrompt(templates);
    } catch (e) {
      console.warn("[kepler] template lookup failed:", e.message);
    }
  }

  // Long-term memory is not injected: the model pulls memories on demand via the `recallMemory` tool — every turn
  // stays fast, small talk costs no embedding call, and the model chooses a focused query.

  // A weekday-annotated, timezone-explicit "now": from a bare UTC ISO string models guess the weekday wrong.
  const nowStamp = `\n\nCurrent date/time: ${formatLocalStamp(new Date())}. Any UTC ISO timestamps you see elsewhere in this prompt are in UTC — convert to ${timezone()} before reasoning about "today" vs. "yesterday".\n`;
  const voiceBlock = !ctx.voice ? "" : ctx.talk ? buildTalkOverride() : buildVoiceOverride();
  const dashboardOverrideBlock = isDashboard ? dashboardOverride() : "";

  // No home location set: no weather.
  let weatherBlock = '';
  const home = homeLocation();
  if (home && !ctx.skipMemory && !ctx.systemPromptOverride) {
    try {
      const weatherLine = await getWeatherContext();
      if (weatherLine) weatherBlock = `\nCurrent weather${home.name ? ` in ${home.name}` : ""}: ${weatherLine}\n`;
    } catch (e) {
      console.warn(`[chat] weather left out: ${e.message}`);
    }
  }

  // The owner away from work (core/away.js): the assistant knows it in every turn of theirs.
  const awayBlock = (isDashboard || ctx.voice) && !ctx.systemPromptOverride && awayNote() ? `\n${awayNote()}\n` : "";

  // An open offer: the owner's next dashboard/voice message may answer a question the assistant asked on its own —
  // without this block "yes, do it" would have no context.
  let offerBlock = "";
  if ((isDashboard || ctx.voice) && !ctx.systemPromptOverride) {
    try {
      const { pendingOfferBlock } = await import("./colleague.js");
      offerBlock = pendingOfferBlock();
    } catch { /* colleague layer unavailable */ }
  }

  // What the active plugins add to the owner's turns (core/pluginContext.js chatContext): per turn, so it goes into the
  // dynamic context below and never into the warm system prompt.
  let pluginBlock = "";
  if ((isDashboard || ctx.voice) && !ctx.systemPromptOverride) {
    for (const c of contributions("chatContext")) {
      try {
        const text = await c.fn({ chatId: ctx.chatId, question, voice: !!ctx.voice, readOnly: !!ctx.readOnly });
        if (text) pluginBlock += `\n\n${String(text).trim()}`;
      } catch (e) {
        console.warn(`[chat] plugin ${c.plugin}: its context block failed, left out: ${e.message}`);
      }
    }
  }

  // The owner's own backlog: the open stories, so a topic that touches one brings it up. And a reminder's open
  // question ("are you going?"), so the answer in any channel finds its event.
  let backlogBlock = "";
  if ((isDashboard || ctx.voice) && !ctx.systemPromptOverride) {
    const { backlogChatBlock } = await import("./localBacklog.js");
    const { openQuestionsBlock } = await import("./calendarReminders.js");
    backlogBlock = backlogChatBlock() + openQuestionsBlock();
  }

  // The owner's other Keplers and what each knows — not in a question that came from one (read-only): it is not passed on.
  let keplersNote = "";
  if ((isDashboard || ctx.voice) && !ctx.systemPromptOverride && !ctx.readOnly && keplers()) {
    const { keplersBlock } = await import("./keplers/index.js");
    keplersNote = keplersBlock() && `\n\n${keplersBlock()}`;
  }

  // What their sessions are at: what they know better, they are asked (assistant/sessionTalk.js).
  let sessionsNote = "";
  if ((isDashboard || ctx.voice) && !ctx.systemPromptOverride && !ctx.readOnly) {
    const { sessionTalk } = await import("./sessionTalk.js");
    const text = await sessionTalk.block();
    sessionsNote = text && `\n\n${text}`;
  }

  // Repo map + working rules: every dashboard turn, voice turns about work, and every turn of a talk — a follow-up that
  // names no repo is still about the code (live 2026-12-14: without it the answer was "I can't reach the repos").
  const workBlock = !ctx.systemPromptOverride && !ctx.frontDesk && ((isDashboard && !ctx.voice) || ctx.workRepo || ctx.talk) ? workReposBlock() + atlasDigest() : "";

  const fullPrompt = (ctx.systemPromptOverride
    ? ctx.systemPromptOverride
    : SYSTEM_PROMPT + dashboardOverrideBlock + voiceBlock + workBlock + profileBlock + memoryBlock + styleBlock + templateBlock
      // Cold dashboard/voice turns (screenshots, deep mode) pace like pooled ones.
      + (isDashboard || ctx.voice ? "\n\n" + pacingRule() : "")) + nowStamp + awayBlock + weatherBlock + offerBlock + pluginBlock + backlogBlock + keplersNote + sessionsNote;

  // Pooled (pre-warmed) calls need a system prompt that is identical across
  // turns: the per-turn blocks move into a <context> prefix of the user message.
  const staticPrompt = ctx.systemPromptOverride ? null
    : SYSTEM_PROMPT + dashboardOverrideBlock + voiceBlock + workBlock + profileBlock + styleBlock + turnContextNote();
  const dynamicContext = (memoryBlock + templateBlock + nowStamp + awayBlock + weatherBlock + offerBlock + pluginBlock + backlogBlock + keplersNote + sessionsNote).trim();
  // The same per-turn blocks without the conversation: what the owner's assistant session gets with each message
  // (assistant/ownerSession.js) — it keeps the conversation itself.
  const turnBlocks = (nowStamp + awayBlock + weatherBlock + offerBlock + pluginBlock + backlogBlock + keplersNote + sessionsNote).trim();

  // The owner's channels — the dashboard and voice — have every tool (tools/index.js buildSdkTools).

  const forOwner = isDashboard || !!ctx.voice;
  const activeTools = toolRegistry().filter(t => {
    if (!t.condition()) return false;
    if ((t.ownerOnly || OUTWARD_TOOLS.has(t.name)) && !forOwner) return false;
    return !t.dashboardOnly || forOwner;
  });

  const sections = [
    { name: 'persona',            content: PERSONA,               tokens: estimateTokens(PERSONA) },
    { name: 'teamsTemplate',      content: teamsTemplateRaw,      tokens: estimateTokens(teamsTemplateRaw) },
    { name: 'dashboardOverride',  content: dashboardOverrideBlock, tokens: estimateTokens(dashboardOverrideBlock) },
    { name: 'voiceOverride',      content: voiceBlock,            tokens: estimateTokens(voiceBlock) },
    { name: 'profile',            content: profileBlock,          tokens: estimateTokens(profileBlock) },
    { name: 'conversationMemory', content: memoryBlock,           tokens: estimateTokens(memoryBlock) },
    { name: 'replyStyle',         content: styleBlock,            tokens: estimateTokens(styleBlock) },
    { name: 'similarReplies',     content: templateBlock,         tokens: estimateTokens(templateBlock) },
    { name: 'timestamp',          content: nowStamp,              tokens: estimateTokens(nowStamp) },
    { name: 'weather',            content: weatherBlock,          tokens: estimateTokens(weatherBlock) },
  ];

  const totalTokens = sections.reduce((sum, s) => sum + s.tokens, 0);

  return {
    model,
    sections,
    fullPrompt,
    staticPrompt,
    dynamicContext,
    turnBlocks,
    totalTokens,
    toolCount: activeTools.length,
    toolNames: activeTools.map(t => t.name),
    // retained for askKepler result decoration (not part of the public debug shape)
    _templates: templates,
  };
}

// Auto-escalation signal for deep mode: the message names one of the owner's repos. The owner names systems, not
// repos ("our Terraform", "the billing service"): the workspace's optional `repoTopics` setting maps topic words to the
// repo holding them, as [repo, regex source] pairs, so deep mode, the repo's CLAUDE.md and the repo tools kick in
// without the literal repo name. Anything the atlas knows by name or path counts too.
const REPO_TOPICS = (workspaceSetting("repoTopics", null) ?? []).map(([name, re]) => [name, new RegExp(re, "i")]);

// Words that make a short message an action follow-up ("ok, do it"), per language the owner may write in.
const ACTION_WORDS = {
  en: ["do", "make", "fix", "build", "implement", "go", "start", "run", "apply", "change", "correct", "continue", "pr", "pull request", "check", "look", "search", "find"],
  de: ["mach", "setz", "bau", "umsetz", "weiter", "direkt", "los", "erledig", "ausführ", "änder", "korrigier", "guck", "schau", "prüf", "such"],
};
const ACTION_RE = new RegExp(`\\b(${Object.values(ACTION_WORDS).flat().map(w => w.replace(/ /g, "[- ]?")).join("|")})\\w*`, "i");

// The work repo a text is about: a literal repo name first, else a topic.
function inferWorkRepo(text) {
  const lower = String(text ?? "").toLowerCase();
  let repos;
  try { repos = listRepos(); } catch { return null; }
  const literal = repos.filter(r => lower.includes(r.name.toLowerCase())).sort((a, b) => b.name.length - a.name.length)[0];
  if (literal) return literal.name;
  const topic = REPO_TOPICS.find(([name, re]) => re.test(lower) && repos.some(r => r.name === name))?.[0];
  if (topic) return topic;
  // Anything the atlas knows by name or path is a work question too, and the
  // unit's key names its repo (code:<repo>/<path>).
  const repo = nodesInText(text).find(k => k.startsWith("code:"))?.slice("code:".length).split("/")[0];
  return repos.some(r => r.name === repo) ? repo : null;
}

// The question's own work repo, or — for an action follow-up without one ("can you open a PR") — the repo of the last
// exchange.
function workRepoFor(question, ctx) {
  const own = inferWorkRepo(question);
  if (own || !ACTION_RE.test(String(question ?? ""))) return own;
  try {
    const recent = getChatMemory(ctx.chatId).slice(-2).map(e => `${e.question ?? ""} ${e.reply ?? ""}`).join(" ");
    return inferWorkRepo(recent);
  } catch {
    return null;
  }
}

// Orientation for dashboard turns and voice turns about work: how to find things in the owner's code. The owner can
// add a map of their own repos as data/prompts/work-repos.md.
function workReposBlock() {
  const own = promptOverride("work-repos.md");
  const owner = ownerFirstName();
  return `

=== ${owner.toUpperCase()}'S CODE ===${own ? `\n${own}` : ""}
Look first, ask last: for anything about ${owner}'s systems, find it yourself — atlasLookup for where things live, then findRepoFiles to locate, grepRepo to search, readRepoFile to read (native tools in deep mode), listAvailableRepos for the repos there are — before asking ${owner} where something lives. Ask only what the code can't answer. For a change that is planned or under way, atlasChangesWith names the places that usually change along with it.
The atlas is a map, not the answer: when it only gets you close, open the code until you can name the concrete file, setting or class. A short spoken answer is about how you say it, never about how much you looked — and offering to look it up is just asking back in politer words. Voice questions come through speech recognition, so a name with no hits was probably misheard: search for the closest real system before you doubt the question.
Code changes go to one of ${owner}'s sessions with sessionAssign: say in one sentence what you'd change where, ask once for ${owner}'s go, then hand it over.
Never recommend destructive commands on running systems (deleting data directories, restarting production nodes, force-removing state) — propose the configuration or pipeline fix instead.`;
}

// The assistant's own name is how the owner addresses it, not a work signal: a repo of that name counts only with a
// work verb next to it.
const WORK_VERBS = {
  en: ["fix", "investigat", "analy", "debug", "implement", "refactor", "build", "check", "verif", "extend"],
  de: ["unters", "analys", "bau", "prüf", "erweiter"],
};
const REPO_WORK_VERBS = new RegExp(`\\b(${Object.values(WORK_VERBS).flat().join("|")})\\w*`, "i");
function mentionsWorkRepo(text) {
  try {
    const lower = String(text).toLowerCase();
    const self = assistantName().toLowerCase();
    return listRepos().some(r => {
      const name = r.name.toLowerCase();
      if (!lower.includes(name)) return false;
      if (name !== self) return true;
      return REPO_WORK_VERBS.test(lower);
    });
  } catch {
    return false;
  }
}

// Auto-deep resolution: the message itself names a repo, OR it's a short action follow-up ("yes, do both") whose repo
// context lives in the recent exchange — without that, every follow-up drops back to the tool-less normal chat.
function shouldAutoDeep(question, ctx) {
  if (mentionsWorkRepo(question) || inferWorkRepo(question)) return true;
  if (!ACTION_RE.test(question)) return false;
  try {
    const recent = getChatMemory(ctx.chatId).slice(-2)
      .map(e => `${e.question ?? ""} ${e.reply ?? ""}`).join(" ");
    return mentionsWorkRepo(recent) || !!inferWorkRepo(recent);
  } catch {
    return false;
  }
}

// Deep-work system-prompt addendum: work discipline + the start of the target repo's CLAUDE.md. Repo detection is by
// name mention in the task; the longest match wins, so "billing-service-api" doesn't lose to "billing-service".
function buildDeepAddendum(task, ctx = {}) {
  let repo = null;
  const owner = ownerFirstName();
  try {
    // The task first; then the recent exchange, so follow-ups ("ok, go ahead") still seed the repo under discussion.
    const recent = getChatMemory(ctx.chatId).slice(-2)
      .map(e => `${e.question ?? ""} ${e.reply ?? ""}`).join(" ");
    const candidates = listRepos();
    for (const scope of [task, recent]) {
      const lower = scope.toLowerCase();
      repo = candidates
        .filter(r => lower.includes(r.name.toLowerCase()))
        .sort((a, b) => b.name.length - a.name.length)[0] ?? null;
      if (repo) break;
    }
    if (!repo) {
      const topic = inferWorkRepo(task) ?? inferWorkRepo(recent);
      repo = candidates.find(r => r.name === topic) ?? null;
    }
  } catch { /* registry unavailable → generic context */ }

  const parts = [
    "=== DEEP WORK MODE ===",
    `This is a deep-work session: native Claude Code tools (Bash, Read, Glob, Grep, Edit, Write, WebSearch, WebFetch) are available alongside your MCP tools. Working directory: ${REPO_ROOT} — ${owner}'s repos live under ${[REPO_ROOT, ...repoRoots()].filter((r, i, all) => all.indexOf(r) === i).join(", ")}.`,
    "Discipline: verify before claiming — run the build, run the test, read the actual file; cite file paths and line numbers; follow the target repo's conventions and its language for code, comments and docs. NEVER git push, never destructive operations (terraform apply, resource deletion, force operations) — propose them instead. Take the turns you need, then report the outcome first, details after.",
    `Direct implementation: small, well-scoped fixes (a few files, clear success check) you implement DIRECTLY in this session — for larger or riskier work (multi-file features, unclear scope, long background work) give it to a session with sessionAssign instead. Protocol:
- After editing, verify: syntax check at minimum (node --check / dotnet build / the repo's cheapest gate), run the relevant test if it's quick.
- Leave changes UNCOMMITTED in the working tree and report a diff summary — ${owner} reviews and commits. Exception: ${owner} explicitly asks you to commit.
- ${assistantName()}'s own code (${path.resolve(".").replace(/\\/g, "/")}): you are editing the code you are running on. node --check every changed file, then tell ${owner} a restart is needed — NEVER restart the process yourself. Treat core/llm.js and core/db.js as require-explicit-confirmation: touch those only when ${owner} named the file or confirmed.
- File conclusions back: when this session produced a durable insight that was not written down before — a root cause you pieced together, why a decision went the way it did, a connection between two areas — call recordInsight ONCE at the end with it. Not for facts you merely read, not for the play-by-play, not for anything you would not want to read again in six months.`,
  ];
  if (repo) {
    try {
      const claudeMdPath = path.join(repo.path, "CLAUDE.md");
      if (fs.existsSync(claudeMdPath)) {
        parts.push(`=== REPO CONTEXT: ${repo.name} (CLAUDE.md) ===\n${fs.readFileSync(claudeMdPath, "utf-8").slice(0, 4000)}`);
      }
    } catch (e) {
      parts.push(`(repo context for ${repo.name} unavailable: ${e.message})`);
    }
  } else {
    parts.push(`No specific repo recognized in the task — locate the right one under ${REPO_ROOT} with Glob/Grep and read its CLAUDE.md before changing anything.`);
  }
  return parts.join("\n\n");
}

// The front desk's rules (assistant/assistantConversation.js): the fast model answers first and hands over what it
// should not answer itself, saying a bridge the owner hears while the deep session works.
const FRONT_DESK_TURNS = 6;
// What its turn runs with: one place for the turn and for the process warmed for it, which is taken only when all of it is
// the same.
export function frontDeskSetup(prompt, config = getConfig()) {
  return {
    model: fastModel(config), systemInstruction: `${prompt}\n\n${frontDeskAddendum()}`,
    allowedTools: frontDeskTools().map((t) => `mcp__kepler__${t.name}`), maxTurns: FRONT_DESK_TURNS,
    disableThinking: true, userMcp: false,
  };
}
function frontDeskAddendum() {
  const owner = ownerFirstName(), seen = frontDeskTools().filter((t) => t.seen).map((t) => t.name);
  return `=== FRONT DESK ===
You answer ${owner} first, fast — the same ${assistantName()} as your deep session, which has the strongest model, every tool (files, shell, the web, sub-agents, ${owner}'s repos) and the whole conversation of the last days; the conversation in this turn's context is the one you share.
Answer yourself ONLY these, when what you were told here or one quick tool call is enough:
- the time or the date, the weather
- a timer or a reminder to set, the music to play, pause or skip
- a look into the calendar or the mail
- a story to note, read, move or tick off on the backlog${seen.length ? `
- what ${seen.join(", ")} can do: call it at once, without a word before it` : ""}${keplers()?.all().length ? `
- what another Kepler of ${owner}'s knows, a message or a task for it: first one short bridge sentence, then keplerAsk, keplerTell or keplerDo, then what came of it` : ""}
- what one of ${owner}'s sessions listed in the context works on: a question about it (first one short bridge sentence that you ask it, then sessionAsk, then what it said), a word for its work (sessionTell), or, in a room, "put me through" (sessionConnect)
- a fact you can read here or recall with one quick look into memory
- a greeting or thanks
Everything else you hand over: call handOver at once, before any other tool, then confirm the request briefly in ${owner}'s language, as a person who knows them well would, and write nothing else. Not how you go about it. No answer, no promise you cannot keep. That is: code or the repos, building or changing anything, a plan or list to write up, documents, research or the web, planning, a judgement or advice, anything with several steps, a follow-up to what your deep session did, and whatever you are unsure about.
- Never ask ${owner} a question back: a message that is unclear goes to your deep session.
- Never say you did something you handed over.
- Never say a tool or an ability is missing: what you lack, your deep session has — hand it over.`;
}

// Thin wrapper: the HUD state ("thinking") brackets every answer path.
export async function askKepler(question, ctx = {}) {
  const state = await import("../core/keplerState.js").catch(() => null);
  state?.beginThinking();
  try {
    return await askKeplerInner(question, ctx);
  } finally {
    state?.endThinking();
  }
}

// A spoken turn's own: the repo it is about, for the working setup (see buildContext), and whether it belongs to a talk in
// the owner's conversation (assistant/talkMode.js). Not the front desk's: it uses neither, and the lookup loads the whole
// atlas when it was not read for a while (5 s before the first word, 2026-12-24).
export function spokenCtx(question, ctx, repoOf = workRepoFor) {
  if (!ctx.voice || ctx.frontDesk) return ctx;
  if (ctx.workRepo === undefined) ctx = { ...ctx, workRepo: repoOf(question, ctx) };
  if (ctx.chatId === DASHBOARD_CHAT && ctx.talk === undefined) ctx = { ...ctx, talk: talkTurn() };
  return ctx;
}

async function askKeplerInner(question, ctx = {}) {
  const config = getConfig();
  ctx = spokenCtx(question, ctx);
  const { model, fullPrompt: systemInstruction, staticPrompt, dynamicContext, toolNames, _templates: templates } = await buildContext(question, ctx);

  const isDashboard = typeof ctx.chatId === "string" && ctx.chatId.startsWith("dashboard:");
  let safeQuestion = question && String(question).trim() ? String(question).trim() : "(empty message)";

  // Deep-work mode — dashboard-only (never Teams auto-reply, never voice).
  // Unlocks native Claude Code tools in handleClaude, raises the turn
  // budget, seeds the start of the target repo's CLAUDE.md.
  // Resolution: "/deep" forces on, "/quick" forces off; otherwise
  // config.deep.mode decides — "auto" (default) escalates when the message
  // names a known repo, "manual" needs the prefix, "always" is always on.
  const forced = /^\/deep\s+/i.test(safeQuestion);
  const suppressed = /^\/quick\s+/i.test(safeQuestion);
  safeQuestion = safeQuestion.replace(/^\/(deep|quick)\s+/i, "");
  // The front desk (assistant/assistantConversation.js) answers fast or hands over: never deep.
  const deep = !ctx.frontDesk && isDashboard && !ctx.voice && !suppressed && (
    ctx.deep === true || forced ||
    (config.deep?.mode ?? "auto") === "always" ||
    ((config.deep?.mode ?? "auto") === "auto" && shouldAutoDeep(safeQuestion, ctx))
  );
  let deepInstruction = systemInstruction;
  if (deep) deepInstruction += "\n\n" + buildDeepAddendum(safeQuestion, ctx);

  // Voice and plain dashboard turns run on a pre-warmed CLI subprocess
  // (saves the ~4-5s spawn). Deep mode, images and overrides stay cold.
  // Read-only turns stay cold too, and turns without some tools: a warm process has the full tool set.
  const warmKey = !deep && staticPrompt && !ctx.model && !ctx.maxTurns && !ctx.readOnly && !ctx.withoutTools?.length ? warmKeyOf(ctx) : null;
  if (warmKey) deepInstruction = staticPrompt;
  const desk = ctx.frontDesk ? frontDeskSetup(deepInstruction, config) : null;
  const dispatchQuestion = warmKey ? `<context>\n${dynamicContext}\n</context>\n\n${safeQuestion}` : safeQuestion;

  // Outward tools only on the owner's own channels, never a read-only turn's (the core server has none either).
  // ctx.withoutTools: names a turn must not have at all (a meeting command's turn: nothing that messages a person).
  const withheld = new Set(ctx.withoutTools ?? []);
  const activeTools = ctx.frontDesk ? frontDeskTools()
    : toolRegistry().filter(t => toolNames.includes(t.name) && !withheld.has(t.name) && !((ctx.readOnly || !(isDashboard || ctx.voice)) && OUTWARD_TOOLS.has(t.name)));
  const channelTools = isDashboard || ctx.voice ? dashTools() : coreTools();

  const tools = activeTools.map(t => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: {
        type: 'object',
        properties: t.jsonSchema,
        required: t.required ?? [],
      },
    },
  }));

  const claudeTools = activeTools.map(t => `mcp__kepler__${t.name}`);

  // Serialize LLM calls to maximize prompt cache hits
  let release;
  const prev = _llmMutex;
  _llmMutex = new Promise(r => { release = r; });
  await prev;
  console.log('[kepler] askKepler acquired mutex');

  // The pictures this turn shows (drawSketch): each to ctx.onPicture at once, all with the result for the chat's memory.
  // Not the front desk's: it has no picture tools, and listening it took a session turn's pictures beside it.
  const pictures = [];
  const stopPictures = ctx.onPicture && !ctx.frontDesk ? listenForPictures((p) => { pictures.push(p); ctx.onPicture(p); }) : null;
  try {
    resetToolDetails();
    turn.question = safeQuestion;
    turn.forOwner = isDashboard || !!ctx.voice;
    // What a tool call over HTTP MCP (a turn on Copilot) is checked against: this turn's endpoint and tools.
    turn.scope = toolScopeOf({ forOwner: turn.forOwner, readOnly: !!ctx.readOnly });
    turn.tools = new Set(activeTools.map(t => t.name));
    turn.origin = ctx.origin ?? "pc";
    // The owner's own turns (the dashboard, voice, a button they pressed) and what they call on their way are never held
    // for the reserve.
    const his = isDashboard || !!ctx.voice || !!ctx.interactive;
    const result = await (his ? forOwner : (fn) => fn())(() => dispatchChat({
      useCase: 'chat',
      question: dispatchQuestion,
      systemInstruction: desk?.systemInstruction ?? deepInstruction,
      isDashboard,
      interactive: his,
      toolScope: turn.scope,
      tools,
      // Same channel rule as the MCP servers: Teams (core) stays on work repos.
      toolExecutor: call => executeAgentTool(call, { workReposOnly: !isDashboard && !ctx.voice }),
      images: Array.isArray(ctx.images) && ctx.images.length > 0 ? ctx.images : undefined,
      claudeContext: {
        model: deep ? deepModel(config) : model,
        mcpServer: desk ? frontDeskMcpServer() : ctx.readOnly
          ? createSdkMcpServer({ name: "kepler", version: "1.0.0", tools: channelTools.filter(t => !OUTWARD_TOOLS.has(t.name) && !withheld.has(t.name)) })
          : withheld.size ? createSdkMcpServer({ name: "kepler", version: "1.0.0", tools: channelTools.filter(t => !withheld.has(t.name)) })
          : isDashboard || ctx.voice ? dashMcpServer() : coreMcpServer(),
        mcpServerFactory: warmKey ? MCP_FACTORIES[warmKey] : undefined,
        // Spoken answers are short; thinking only delays the first word (~1-3s). A talk is about understanding: it thinks.
        disableThinking: !!ctx.voice && !ctx.workRepo && !ctx.talk,
        warmKey,
        // The owner's own channels keep their user MCP servers; a colleague's chat never does.
        userMcp: (isDashboard || !!ctx.voice) && !ctx.readOnly,
        // The rest — a colleague, an eval — reach the shared MCP servers through the hub's read-only endpoint
        // (mcp/hub): no tool there writes.
        hubServers: (isDashboard || !!ctx.voice) && !ctx.readOnly ? undefined : hubMcpServers({ read: true }),
        allowedTools: claudeTools,
        readOnly: !!ctx.readOnly,
        maxTurns: deep ? (ctx.maxTurns ?? config.deep?.maxTurns ?? 60) : (ctx.maxTurns ?? config.maxTurns),
        // _toolCallHook already fires inside executeAgentTool.
        onToolCall: ctx.onToolCall ?? undefined,
        onTextDelta: ctx.onTextDelta,
        deepWork: deep,
        ...desk,
      }
    }));
    result.templates = templates;
    result.toolDetails = getToolDetails();
    result.deep = deep;
    if (pictures.length) result.pictures = pictures;
    return result;
  } finally {
    stopPictures?.();
    turn.question = null;
    turn.forOwner = false;
    turn.scope = null;
    turn.tools = null;
    turn.origin = "pc";
    release();
  }
}

export function shouldReply(msg) {
  const config = getConfig();
  const senderId = msg.from?.user?.id;
  if (senderId && senderId === ownerUserId()) return { reply: false };

  // Reply on mention: only an @-address counts. A name anywhere in the text would answer every sentence that merely
  // talks about the assistant.
  if (config.scanTeamsMessages?.replyOnMention) {
    const text = msg.body?.content ?? "";
    const mentions = config.scanTeamsMessages.mentions ?? [`@${assistantName().toLowerCase()}`];
    const hasMention = mentions.some(m => {
      const name = m.replace(/^@/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(?<![\\w@])@${name}(?![\\w-])`, "i").test(text);
    });
    if (hasMention) return { reply: true, mode: "auto", reason: "mention" };
  }

  // per-person profile-based mode (null = unconfigured = no reply)
  const replyMode = getProfile(senderId)?.replyMode;
  if (!replyMode) return { reply: false, reason: "unconfigured" };
  if (replyMode === "manual") return { reply: false, mode: "manual", reason: "manual" };
  if (replyMode === "auto" && config.scanTeamsMessages?.absenceMode) {
    return { reply: true, mode: "auto", reason: "absence mode" };
  }
  return { reply: false, mode: replyMode, reason: "absence mode off" };
}

const VALID_CATEGORIES = ["question", "request", "fyi", "escalation", "social"];

export async function classifyMessage({ message, sender, senderRole }) {
  const config = getConfig();
  if (!config.messageClassification?.enabled) return null;

  const prompt = `Classify this chat message and rate its emotional tone.

Sender: ${sender ?? "?"}
Sender profile: ${senderRole ?? "unknown"}
Message:
"""
${message}
"""

Categories:
- question: someone asks a question or looks for information
- request: a task, an assignment or a request to do something
- fyi: informational, a status update, an announcement
- escalation: an urgent problem, an incident, something going wrong
- social: greetings, small talk, praise, anything not work-related

Valence (-1.0 to +1.0):
-1.0 = hostile, conflict, accusation
 0.0 = neutral, matter-of-fact
+1.0 = friendly, cooperative, appreciative

Answer ONLY in the format: category|valence
Example: request|0.3`;

  try {
    // Background work through the one funnel (core/llm.js), on whichever provider it runs. The prompt is untrusted chat
    // text: no tools there (no built-ins, no user MCP servers), and bare — no CLAUDE.md or memory.
    const { text } = await dispatchChat({
      caller: "classifyMessage", question: prompt,
      systemInstruction: "You classify chat messages. Answer ONLY in the format category|valence (e.g. request|0.3). Nothing else.",
      claudeContext: { model: fastModel(config), maxTurns: 1, bare: true },
    });

    const raw
 = text.trim().toLowerCase();
    const pipeIdx = raw.indexOf('|');
    if (pipeIdx > 0) {
      const category = raw.slice(0, pipeIdx).trim();
      const valence = parseFloat(raw.slice(pipeIdx + 1).trim());
      if (VALID_CATEGORIES.includes(category)) {
        return { category, valence: Number.isFinite(valence) ? Math.max(-1, Math.min(1, valence)) : 0 };
      }
    }
    // Fallback: old format (just category word)
    if (VALID_CATEGORIES.includes(raw)) return { category: raw, valence: 0 };
    console.warn(`[classifyMessage] Unexpected response: "${raw}"`);
    return null;
  } catch (e) {
    console.warn(`[classifyMessage] Error: ${e.message}`);
    return null;
  }
}
