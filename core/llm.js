// Every call to Claude goes through here: the Claude Agent SDK, which runs the Claude Code CLI as a subprocess.
// dispatchChat hands a call to GitHub Copilot instead when the owner picked it (core/providers.js, core/acpLlm.js).
// Kepler pays for Claude with an Anthropic API key (ANTHROPIC_API_KEY), or through Amazon Bedrock, Google Vertex AI or
// Microsoft Foundry set up with the Claude Code CLI's own environment variables. Never with a claude.ai login: Anthropic
// does not allow third-party products to offer one, so nothing here reads or relies on it.
import { query, startup } from "@anthropic-ai/claude-agent-sdk";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { recordUsage } from "./usage.js";
import { getConfig } from "./config.js";
import { insertAudit } from "./db.js";
import { assistantName, ownerFirstName, languageName } from "./identity.js";
import { phrase } from "./i18n.js";
import { KEPLER_VERSION } from "./version.js";
import { REPO_ROOT } from "./workspace.js";
import { holdForReserve, refusalOf, refusalOfError, noteRefusal, claudeReserve, ClaudeReserved, byOwner } from "../assistant/claudeReserve.js";
import { chatProvider, backgroundProvider, copilotModel, copilotFastModel, modelChoice } from "./providers.js";
import { askCopilot, askCopilotChat } from "./acpLlm.js";

// Dedicated cwd for internal SDK calls — keeps their auto-created session
// transcripts out of the real repos' project slugs (see handleClaude). Under
// node --test a folder of the run's own, so no test touches data/.
const SDK_HOME_DIR = process.env.NODE_TEST_CONTEXT
    ? fs.mkdtempSync(path.join(os.tmpdir(), "kepler-sdk-home-"))
    : path.resolve("data", "sdk-home");
fs.mkdirSync(SDK_HOME_DIR, { recursive: true });
export { SDK_HOME_DIR };

// ── Models ──────────────────────────────────────────────────────────────
// Config `model` (chat), `fastModel` (small and background jobs), `deep.model` (deep-work turns); these when unset.
export const DEFAULT_MODELS = { chat: "claude-sonnet-5-5", fast: "claude-haiku-5-5", deep: "claude-opus-5-6" };
export const chatModel = (cfg = getConfig()) => cfg.model || DEFAULT_MODELS.chat;
export const fastModel = (cfg = getConfig()) => cfg.fastModel || DEFAULT_MODELS.fast;
export const deepModel = (cfg = getConfig()) => cfg.deep?.model || DEFAULT_MODELS.deep;

// ── Authentication ──────────────────────────────────────────────────────
// The Claude Code CLI's switches for the cloud providers; with one of them set the CLI authenticates there itself.
const CLOUD_PROVIDERS = ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"];
const isOn = (v) => !!v && !/^(0|false|no|off)$/i.test(String(v).trim());

// Why Claude cannot be called from here, or null when it can.
export function claudeAuthProblem(env = process.env) {
  if (env.ANTHROPIC_API_KEY?.trim()) return null;
  if (CLOUD_PROVIDERS.some((k) => isOn(env[k]))) return null;
  return "ANTHROPIC_API_KEY is not set: add your Anthropic API key in Settings › Connections "
    + "(or set up Amazon Bedrock, Google Vertex AI or Microsoft Foundry through the Claude Code CLI's environment variables)";
}

export function assertClaudeAuth(env = process.env) {
  const problem = claudeAuthProblem(env);
  if (problem) throw new Error(problem);
}

// The environment for a Claude Code subprocess: Kepler's own plus `extra`, never a subscription token. The API key in the
// environment wins over any claude.ai login the CLI finds on this machine.
export function claudeEnv(extra = {}) {
  assertClaudeAuth();
  const env = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: `kepler/${KEPLER_VERSION}`, ...extra };
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  return env;
}

// ── Warm pool ───────────────────────────────────────────────────────────
// Spawning the CLI subprocess costs ~4-5s per query() — the dominant share of
// a simple answer's latency. Interactive callers (voice, dashboard) pass a
// warmKey: after each call a fresh subprocess is pre-spawned with the SAME
// options, so the next question only pays model latency. The options must be
// deterministic per key (static system prompt; per-turn context goes into the
// user message) — a signature mismatch discards the warm process.
// Each warm process (~150 MB of claude.exe plus its own MCP servers) costs
// while it waits: cfg.llm.warmPool { atBoot, idleMinutes } — atBoot (default
// true) warms voice and dashboard at start (assistant/chatAgent.js prewarmChat),
// else a key is warm only after its first real turn; idleMinutes (default 30;
// 0 = never) closes a warm process nobody took for that long — the next turn
// starts cold and warms the key again.
export function warmPoolConfig(cfg = getConfig()) {
    const w = cfg.llm?.warmPool ?? {};
    const atBoot = w.atBoot ?? true, idleMinutes = w.idleMinutes ?? 30;
    if (typeof atBoot !== "boolean") throw new Error(`llm.warmPool.atBoot must be true or false, not ${JSON.stringify(atBoot)}`);
    if (!(typeof idleMinutes === "number" && idleMinutes >= 0)) throw new Error(`llm.warmPool.idleMinutes must be a number of minutes ≥ 0 (0: never), not ${JSON.stringify(idleMinutes)}`);
    return { atBoot, idleMinutes };
}

function warmSignature(options) {
    const { mcpServers, env, ...rest } = options;
    return JSON.stringify(rest);
}

// The pool over any startup() (the tests pass their own): prewarm spawns a key's
// next process, take hands it out when the options match.
export function createWarmPool({ start = startup, idleMs = () => warmPoolConfig().idleMinutes * 60_000 } = {}) {
    const pool = new Map(); // warmKey -> { sig, handle: Promise<WarmQuery>, idle: timer | null }
    // close(): the CLI's stdin ends, it shuts down with its MCP servers (a kill after the SDK's grace).
    const discard = (entry) => {
        clearTimeout(entry.idle);
        entry.handle.then(w => w.close()).catch(() => {});
    };

    function prewarm(warmKey, options) {
        const prev = pool.get(warmKey);
        if (prev) discard(prev);
        const handle = start({ options });
        const entry = { sig: warmSignature(options), handle, idle: null };
        handle.catch(e => {
            console.warn(`[llm] prewarm ${warmKey} failed: ${e.message}`);
            if (pool.get(warmKey) === entry) { clearTimeout(entry.idle); pool.delete(warmKey); }
        });
        const ms = idleMs();
        if (ms > 0) {
            entry.idle = setTimeout(() => {
                if (pool.get(warmKey) !== entry) return;
                pool.delete(warmKey);
                discard(entry);
                console.log(`[llm] ${warmKey}: warm process closed after ${Math.round(ms / 60_000)} min unused`);
            }, ms);
            entry.idle.unref?.();
        }
        pool.set(warmKey, entry);
    }

    // The warm subprocess for this key if it was spawned with identical
    // options. Null on a miss (first call, options changed, spawn failed, closed idle).
    async function take(warmKey, options) {
        const entry = pool.get(warmKey);
        if (!entry) return null;
        pool.delete(warmKey);
        clearTimeout(entry.idle);
        if (entry.sig !== warmSignature(options)) {
            discard(entry);
            return null;
        }
        try { return await entry.handle; } catch { return null; }
    }

    return { prewarm, take, has: (warmKey) => pool.has(warmKey) };
}
const warmPool = createWarmPool();

// The one place SDK options are built — real calls and prewarm must produce
// identical options or the warm signature never matches.
function claudeOptions({ model, systemInstruction, mcpServers, allowedTools, maxTurns, deepWork, readTools, readOnly, disableThinking, effort, includePartialMessages, userMcp, bare }) {
    // The owner's Claude Code configuration kept out (config llm.userConfig false: a demo instance, a shared screen): no
    // user MCP servers or claude.ai connectors, no CLAUDE.md chain — the assistant's own prompt and tools only.
    const isolated = getConfig().llm?.userConfig === false;
    if (isolated) { userMcp = false; bare = true; }
    return {
        model,
        systemPrompt: systemInstruction,
        mcpServers,
        allowedTools,
        // Deep-work mode (owner channels only): native Claude Code tools unlocked so
        // a chat turn can work like a real Claude Code session — grep/read/edit
        // repos under the workspace root, run builds, search the web. Task (subagents) and
        // TodoWrite stay off: no UI renders them here. Normal mode gets NO
        // built-in tools at all (tools: []) — the assistant's MCP tools are the whole
        // surface; a stray Skill/ToolSearch round cost voice answers ~25s.
        // strictMcpConfig: ONLY the passed-in kepler server. Without it the
        // CLI also loads the owner's user/plugin MCP servers, and
        // bypassPermissions auto-approves their write tools. The owner's own
        // channels (dashboard, VS Code, voice) pass userMcp and keep them;
        // colleagues and background calls never get them. CLAUDE.md loading
        // is a separate switch (settingSources) and stays on.
        // readTools (board analyst): only Read/Grep/Glob — it explores repos
        // unattended, so nothing that writes or executes.
        // readOnly (the work-question eval): the same turn minus everything
        // that acts outside — built-ins cut to Read/Grep/Glob, no user MCP
        // servers; the caller passes a server without its outward tools.
        ...(readTools ? { tools: ["Read", "Grep", "Glob"], strictMcpConfig: true }
          : readOnly ? { tools: deepWork ? ["Read", "Grep", "Glob"] : [], strictMcpConfig: true }
          : deepWork ? { disallowedTools: ["Task", "TodoWrite"], ...(isolated && { strictMcpConfig: true }) } : { tools: [], ...(!userMcp && { strictMcpConfig: true }) }),
        // Deferred tool loading costs a full model round (ToolSearch) before
        // the first real tool call; the assistant's tool set is small enough to load.
        // bare: nothing but the caller's own prompt — no settings (the CLAUDE.md
        // chain, hooks) and no auto memory, as brain/llm.js. From data/sdk-home
        // a call otherwise carries Kepler's whole CLAUDE.md (tens of thousands of prompt tokens).
        env: claudeEnv({ ENABLE_TOOL_SEARCH: "false", ...(bare && { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" }) }),
        ...(bare && { settingSources: [] }),
        // Internal SDK calls get a dedicated cwd so their transcripts land
        // in a recognizable project slug (…-data-sdk-home) instead of
        // polluting Kepler's own session list — the session store and the
        // sessionMiner both exclude that slug. Deep mode works in the
        // workspace root (those ARE real work sessions); the board analyst and
        // read-only turns are the assistant's own and must not be mined as the owner's.
        cwd: deepWork && !readOnly ? REPO_ROOT : SDK_HOME_DIR,
        // Only deep-mode turns are sessions worth keeping (the owner's session
        // list, the session miner). Chat turns, the board analyst and eval
        // turns are never resumed, so they write no transcript at all.
        persistSession: !!deepWork && !readOnly,
        permissionMode: "bypassPermissions",
        maxTurns: maxTurns ?? 10,
        includePartialMessages,
        // Adaptive thinking can silently eat the output budget on short
        // structured-JSON calls; structured callers pass disableThinking.
        ...(disableThinking && { thinking: { type: "disabled" } }),
        // effort (the Holodeck's thinking level): how deep adaptive thinking goes. The CLI drops a "disabled" for a
        // model that always thinks, so such callers pass low.
        ...(effort && { effort }),
    };
}

const PHRASES = {
    en: { noAnswer: "I gathered context ({n} tool calls) and ran out of steps before answering. Ask again more directly, or raise the steps per answer in Settings." },
    de: { noAnswer: "Ich habe Kontext gesammelt ({n} Tool-Aufrufe) und hatte dann keine Schritte mehr für eine Antwort. Frag noch einmal direkter, oder erhöhe die Schritte pro Antwort in den Settings." },
};

async function handleClaude(params) {
    const { systemInstruction, question, model, mcpServer, mcpServerFactory, hubServers, allowedTools, maxTurns, caller, isDashboard, onToolCall, onTextDelta, images, disableThinking, effort, deepWork, readTools, readOnly, warmKey, userMcp, interactive, bare } = params;
    const startedAt = Date.now();

    // If images are attached, switch from string-prompt to streaming-iterable
    // mode so we can hand Claude a content-blocks array (text + image blocks).
    // The Anthropic vision format expects each image as
    //   { type: 'image', source: { type: 'base64', media_type, data } }
    // We pass through whatever bytes we got — no resize / recompression here.
    let prompt;
    if (Array.isArray(images) && images.length > 0) {
        const content = [
            { type: 'text', text: question || '(no text)' },
            ...images.map(img => ({
                type: 'image',
                source: {
                    type: 'base64',
                    media_type: img.contentType || 'image/png',
                    data: img.base64,
                },
            })),
        ];
        async function* userInputStream() {
            yield {
                type: 'user',
                message: { role: 'user', content },
            };
        }
        prompt = userInputStream();
    } else {
        prompt = question;
    }

    // A warm subprocess keeps its MCP transport for life, so pooled callers
    // hand in a factory: every subprocess gets its own server instance.
    // hubServers: the shared work servers for a turn without the owner's own
    // MCP servers — read only (assistant/mcpHub.js).
    const buildOptions = () => claudeOptions({
        model, systemInstruction, allowedTools, maxTurns, deepWork, readTools, readOnly, disableThinking, effort, userMcp, bare,
        mcpServers: mcpServerFactory ? { ...hubServers, kepler: mcpServerFactory() } : (mcpServer ? { ...hubServers, kepler: mcpServer } : hubServers),
        // Pooled options must not vary per call — stream partials always.
        includePartialMessages: warmKey ? true : !!onTextDelta,
    });

    let response;
    if (warmKey) {
        const options = buildOptions();
        const warm = await warmPool.take(warmKey, options);
        console.log(`[llm] ${warmKey}: ${warm ? "warm" : "cold"} start`);
        response = warm ? warm.query(prompt) : query({ prompt, options });
    } else {
        response = query({ prompt, options: buildOptions() });
    }

    let finalText = "";
    let stopReason = null;
    let resultEvent = null;
    let refusal = null; // the API refusing for a rate limit or the account's credit (assistant/claudeReserve.js)
    const toolsUsed = [];
    const textTurns = [];
    // Silent model substitution is a cost leak AND a correctness risk. Compare
    // what answered with what was requested — once per call, only for fully-qualified ids.
    let fallbackChecked = false;
    const checkModelFallback = (answeredModel) => {
        // "<synthetic>": the SDK's own error message, no model answered.
        if (fallbackChecked || !answeredModel || answeredModel === "<synthetic>" || !model || !/\d/.test(model)) return;
        fallbackChecked = true;
        if (answeredModel !== model) {
            console.warn(`[llm] MODEL FALLBACK: requested ${model}, answered by ${answeredModel} (caller ${caller ?? "?"})`);
            try { insertAudit({ action: "model-fallback", sender: caller ?? "llm", requested: model, actual: answeredModel }); } catch (e) { console.warn("[llm] model-fallback audit failed:", e.message); }
        }
    };
    const owners = interactive || byOwner();

    try {
        for await (const msg of response) {
            refusal = refusalOf(msg) ?? refusal;
            if (msg.type === "stream_event" && onTextDelta) {
                const ev = msg.event;
                if (ev?.type === "content_block_delta" && ev.delta?.type === "text_delta" && typeof ev.delta.text === "string") {
                    try { onTextDelta(ev.delta.text); } catch (e) { console.warn("[llm] onTextDelta error:", e.message); }
                }
            }
            if (msg.type === "assistant") {
                checkModelFallback(msg.message?.model);
                for (const block of msg.message.content ?? []) {
                    if (block.type === "text" && block.text?.trim()) {
                        finalText = block.text;
                        textTurns.push(block.text);
                    }
                    if (block.type === "tool_use") {
                        toolsUsed.push(block.name);
                        if (onToolCall) try { onToolCall(block.name, block.input); } catch {}
                    }
                }
                stopReason = msg.message.stop_reason ?? stopReason;
            }
            if (msg.type === "result") {
                resultEvent = msg;
                if (msg.result && typeof msg.result === "string" && msg.result.trim()) finalText = msg.result;
                stopReason = msg.stop_reason ?? stopReason;
            }
        }
    } catch (e) {
        // Hitting maxTurns makes the SDK throw ("Claude Code returned an error
        // result: Reached maximum number of turns"). That's budget exhaustion,
        // not infrastructure failure — the assistant text collected so far is
        // legitimate output (often already containing the final answer/JSON).
        // Salvage it instead of discarding the whole session. Everything else
        // stays a real error.
        if (!/maximum number of turns/i.test(e.message ?? "")) {
            if (resultEvent) recordUsage({ caller, model, resultEvent, durationMs: Date.now() - startedAt, interactive: owners });
            const r = refusal ?? refusalOfError(e);
            if (r) { noteRefusal(r, caller); if (!owners) throw new ClaudeReserved(claudeReserve() ?? r, caller); }
            throw e;
        }
        console.warn(`[kepler] ${caller} hit maxTurns after ${toolsUsed.length} tool calls — salvaging partial output (${finalText.length} chars)`);
        stopReason = "max-turns";
    }

    recordUsage({ caller, model, resultEvent, durationMs: Date.now() - startedAt, interactive: owners });
    // A refusal is no answer: the owner reads it as the API wrote it; a background caller waits out the pause.
    if (refusal) {
        noteRefusal(refusal, caller);
        if (!owners) throw new ClaudeReserved(claudeReserve() ?? refusal, caller);
    }
    if (warmKey) warmPool.prewarm(warmKey, buildOptions());

    if (!finalText && textTurns.length === 0 && toolsUsed.length > 0) {
        console.warn(`[kepler] no text answer after ${toolsUsed.length} tool calls — likely hit maxTurns`);
        if (isDashboard) finalText = phrase(PHRASES, "noAnswer", { n: toolsUsed.length });
    }

    return { text: finalText.trim(), toolsUsed, stopReason };
}

// Boot-time warm-up for a pooled caller: same option construction as a real
// call, without sending a prompt.
export function prewarmClaude({ warmKey, model, systemInstruction, mcpServerFactory, allowedTools, maxTurns, disableThinking, userMcp, bare }) {
    if (chatProvider() !== "claude") return; // the chat is not on Claude: nothing of its to warm
    if (claudeAuthProblem()) return; // nothing to warm before an API key is set; the first turn says why
    warmPool.prewarm(warmKey, claudeOptions({
        model: model ?? chatModel(), systemInstruction, allowedTools, maxTurns, disableThinking, userMcp, bare,
        ...(mcpServerFactory && { mcpServers: { kepler: mcpServerFactory() } }),
        includePartialMessages: true,
    }));
}

// A turn with Kepler's tools or Claude Code's built-ins: on Copilot it reaches Kepler's tools over HTTP MCP
// (assistant/toolsMcp.js) and, for deep work, Copilot's own built-ins.
const withTools = (c) => !!(c.mcpServer || c.mcpServerFactory || c.hubServers || c.userMcp || c.deepWork || c.readTools || c.readOnly);

/**
 * Central dispatcher for all chat-style LLM calls: Claude, or Copilot where the owner picked it (core/providers.js) —
 * llm.chatProvider for what the owner started, llm.backgroundProvider for the rest.
 * @param {object} params
 * @param {string} params.question - The user's prompt.
 * @param {string} params.systemInstruction - The system prompt.
 * @param {string} [params.caller] - Usage tag (Settings › Usage breaks costs out by it).
 * @param {boolean} [params.interactive] - The owner started it: never held by the background budget, not counted in it.
 * @param {string} [params.model] - The model, unless claudeContext.model names one.
 * @param {object} [params.claudeContext] - Claude-specific options (model, MCP servers, tools, maxTurns, deepWork, …).
 * @param {string} [params.toolScope] - A turn with Kepler's tools: which of them (assistant/toolsMcp.js), for Copilot.
 */
export async function dispatchChat(params) {
    const config = getConfig();
    if (config.activeProvider && config.activeProvider !== "claude") {
        throw new Error(`activeProvider "${config.activeProvider}" is not supported: remove activeProvider from data/config.json and pick the providers with llm.chatProvider and llm.backgroundProvider`);
    }
    const { model, mcpServer, mcpServerFactory, hubServers, allowedTools, maxTurns, onToolCall, onTextDelta, disableThinking, effort, deepWork, readTools, readOnly, warmKey, userMcp, bare } = params.claudeContext || {};
    const owners = !!params.interactive || byOwner();
    const caller = params.caller ?? (params.useCase === 'reflection' ? 'reflect' : 'chat');
    // A chat turn with tools is chat whoever asks (a colleague's too); a call without them follows who started it.
    const tools = withTools(params.claudeContext || {});
    // A feature's setting may name one of Copilot's own models ("copilot:<id>"): the call goes there, whatever the
    // providers are, and waits on the day's Copilot requests as background work on Copilot does.
    const picked = modelChoice(model ?? params.model);
    const pickedCopilot = picked.provider === "copilot" ? picked : null;
    const provider = pickedCopilot ? "copilot" : tools || owners ? chatProvider(config) : backgroundProvider(config);
    // Not for a background caller while background work is held (params.interactive: the owner started it). The hold is
    // the background provider's budget: a colleague's chat turn on the other provider is not its to hold.
    if (pickedCopilot) holdForReserve(params.caller ?? params.useCase, { interactive: params.interactive, provider: "copilot" });
    else if (provider === backgroundProvider(config)) holdForReserve(params.caller ?? params.useCase, { interactive: params.interactive });
    if (provider === "copilot") {
        // The callers name Claude models (theirs, or a feature's setting); on Copilot one rule instead: chat and what the
        // owner started get copilot.model, background work copilot.fastModel — unless the setting picked a Copilot model.
        const common = {
            caller, interactive: owners, systemInstruction: params.systemInstruction, question: params.question,
            images: params.images, onTextDelta, effort, disableThinking,
        };
        if (tools) {
            if (!params.toolScope) throw new Error(`${caller}: a turn with tools on Copilot needs its toolScope (assistant/toolsMcp.js)`);
            // maxTurns has no ACP equivalent: Copilot ends the turn itself.
            const r = await askCopilotChat({ ...common, onToolCall, model: pickedCopilot?.model ?? copilotModel(config), scope: params.toolScope, deep: !!deepWork && !readOnly });
            return { text: r.text, toolsUsed: r.toolsUsed, stopReason: r.stopReason };
        }
        const r = await askCopilot({ ...common, model: pickedCopilot?.model ?? (owners ? copilotModel(config) : copilotFastModel(config)) });
        return { text: r.text, toolsUsed: [], stopReason: r.stopReason };
    }
    assertClaudeAuth();
    return handleClaude({
        ...params,
        hubServers,
        // claudeContext.model wins, then the caller's top-level model, then the configured default for the kind of call:
        // deep work, the owner's chat, or background work on the fast model. Never undefined — the SDK would fall back
        // to the CLI's own settings.
        model: model ?? params.model ?? (deepWork ? deepModel(config) : owners ? chatModel(config) : fastModel(config)),
        mcpServer,
        mcpServerFactory,
        warmKey,
        allowedTools,
        maxTurns,
        onToolCall,
        onTextDelta,
        disableThinking,
        effort,
        deepWork,
        readTools,
        readOnly,
        userMcp,
        bare,
        interactive: owners,
        images: params.images,
        caller,
    });
}

// The block a turn on one of the owner's own channels (dashboard, VS Code) adds to the system prompt.
export function dashboardOverride() {
    const name = assistantName(), owner = ownerFirstName();
    return `

=== OWNER CHANNEL ===
You are now talking to ${owner} directly through the ${name} dashboard — this is NOT a reply to a colleague. Speak to ${owner} 1:1 as their personal assistant.
- Answer in ${languageName()}, unless ${owner} writes in another language.
- Be conversational and concise. No preamble about ${owner}'s status — they are the user, not a colleague messaging them.
- Use your tools (repo search, chat history, the backlog, …) to actually help, not just chat.
- If they ask you to do something actionable, do it — or say plainly what would do it.
- An empty answer is NOT acceptable here. Always respond.

## You are running inside ${name} itself

Your own code lives at \`${path.resolve(".").replace(/\\/g, "/")}\` — see its CLAUDE.md, if one is in the context above, for the file map. When ${owner} mentions one of its files (\`voiceCompanion.js\`, \`server.js\`, …) without naming a repo, the target repo is this one.

## Coding tasks — direct or in a session

When ${owner} describes something to BUILD, CHANGE, REFACTOR, or FIX in code:

1. If scope is unclear, ask ONE focused question. Don't ping-pong.
2. Small, well-scoped fixes: implement DIRECTLY (deep mode protocol applies).
3. Larger or riskier work (multi-file features, unclear scope, long background
   work): hand it to one of ${owner}'s sessions with \`sessionAssign\`. Offer
   it, don't just start it. If they say they build it themselves, it's
   information, not a task for you.
4. For status questions ("how far is the session?"), use \`sessionRead\`.
5. For pure questions about code ("how does X work?"), answer directly —
   don't hand it to a session.
=== END OWNER CHANNEL ===
`;
}

// Deprecated: a string-like stand-in for callers that still concatenate the old constant; it renders on use, so the
// owner's name and language stay current. New code calls dashboardOverride().
export const DASHBOARD_OVERRIDE = { toString: dashboardOverride, valueOf: dashboardOverride };
