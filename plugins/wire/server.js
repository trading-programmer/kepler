// The wire: a live feed of what changed in the owner's work tools — Jira, Confluence, git, pull requests, pipelines,
// Teams, the watchdog, the calendar — as far as the active plugins give it. Each plugin contributes its source
// (ctx.feed; docs/plugins.md); this plugin reads them every few minutes (lib/collect.js: watermarks, backoff, calls
// counted), bundles what belongs together into stories (a ticket key, a pull request, a chat), has the editor write a
// headline, an importance and a line of context for what changed (lib/editor.js, one call, a model the owner picks —
// Copilot's too), and keeps a week. The widget (ui/wire.js) and the orbit bar's line show the stream; the station
// (ui/station.js) the sources, the stream and a story's items.
import { SCHEMA, MUTES_V2, createStore } from "./lib/store.js";
import { collect, storyKey } from "./lib/collect.js";
import { edit } from "./lib/editor.js";

const DAY_MS = 86_400_000;
const EDIT_ROUNDS = 3; // editor calls at most per collecting round (ten stories each)

export default async function activate(ctx) {
  const { contributions } = await ctx.import("core/plugins.js");
  const { isOwner, ownerFirstName, assistantName, languageName } = ctx.identity;
  await ctx.migrate(1, SCHEMA);
  await ctx.migrate(2, MUTES_V2);
  const db = await ctx.db();
  const store = createStore(db);
  const settings = () => ctx.settings();
  // The ticket keys of the known projects (assistant/memoryStore.js, loaded on first use: a plugin is activated before
  // the rest of the server).
  const ticketKeys = async () => (await ctx.import("assistant/memoryStore.js")).ticketKeysIn;

  // Kepler's own git sync (git_events): the commits it fetched, by the hash (a worktree logs its repo's commits too).
  // Without a ticket key, one author's commits to a repo in an hour are one story.
  const commits = db.prepare("SELECT hash, ts, repo, author, subject, collectedAt FROM git_events WHERE collectedAt > ? ORDER BY collectedAt LIMIT 500");
  ctx.feed({
    key: "git", label: "Git", how: "Kepler's own git sync · no extra call",
    read: async ({ since }) => {
      const ticketKeysIn = await ticketKeys();
      return commits.all(since ?? new Date(Date.now() - 6 * 3_600_000).toISOString()).map((c) => {
        const keys = ticketKeysIn(c.subject ?? "");
        return {
          id: `git:${c.hash}`, at: c.ts, text: `${c.repo}: ${c.subject}`, actor: c.author, place: c.repo, refs: keys,
          group: keys.length ? undefined : `git:${c.repo}:${c.author}:${String(c.ts).slice(0, 13)}`, mine: isOwner(c.author), level: "low",
        };
      });
    },
  });

  const sources = () => contributions("feeds");
  const sourceLabel = (key) => sources().find((s) => s.key === key)?.label ?? key;
  const networkUp = async () => (await ctx.import("background.js")).workNetworkNow();

  async function editorRound(now) {
    const cap = settings().editorCallsPerDay ?? 150;
    if (!(cap > 0)) return 0;
    const [{ callBrainLlm }, { fastModel }, { isReserved }] = await Promise.all([ctx.import("brain/llm.js"), ctx.import("core/llm.js"), ctx.import("assistant/claudeReserve.js")]);
    const llm = ({ systemInstruction, question }) => callBrainLlm({ caller: "plugin:wire", model: settings().model || fastModel(), systemInstruction, question, maxTurns: 1, disableThinking: true });
    let edited = 0;
    for (let i = 0; i < EDIT_ROUNDS; i++) {
      const r = await edit({ store, llm, isHeld: isReserved, cap, owner: ownerFirstName(), assistant: assistantName(), language: languageName(), sourceLabel, now, log: ctx.log });
      edited += r.edited;
      if (!r.calls) break;
    }
    return edited;
  }

  ctx.task({
    name: "collect",
    // at most every 30 minutes, Jira's window (plugins/atlassian/feed.js) — a value saved before that was the limit too
    every: () => Math.min(30, Math.max(2, settings().intervalMinutes ?? 5)) * 60,
    delay: 60,
    run: async () => {
      const now = Date.now();
      const tk = await ticketKeys();
      const keyOf = (item) => storyKey(item, tk);
      const { added } = await collect({ sources: sources(), store, keyOf, networkUp, now, log: ctx.log });
      const edited = await editorRound(now);
      const day = new Date(now).toLocaleDateString("sv-SE");
      if (store.meta("prunedDay") !== day) {
        store.prune(new Date(now - Math.max(1, settings().keepDays ?? 7) * DAY_MS).toISOString());
        store.setMeta("prunedDay", day);
      }
      if (added.length || edited) await ctx.orbit.broadcast("changed", { added: added.length, edited });
      return { added: added.length, edited };
    },
  });

  // ── the UI's reads ──
  const editorView = () => {
    const day = new Date().toLocaleDateString("sv-SE"), used = store.meta("editor") ?? {};
    return { model: settings().model || null, calls: used.day === day ? used.calls : 0, cap: settings().editorCallsPerDay ?? 150 };
  };
  const view = (limit, sinceMs) => ({
    now: new Date().toISOString(),
    stories: store.stories({ since: new Date(Date.now() - sinceMs).toISOString(), limit }),
    unread: store.unread(new Date(Date.now() - DAY_MS).toISOString()),
    pulse: store.pulse(),
    editor: editorView(),
  });
  const sourcesView = () => {
    const rows = new Map(store.sources().map((r) => [r.key, r])), day = new Date().toLocaleDateString("sv-SE");
    return sources().map((s) => {
      const r = rows.get(s.key) ?? {};
      const today = r.day === day;
      return {
        key: s.key, label: s.label ?? s.key, plugin: s.plugin, how: s.how ?? null, lastOkAt: r.last_ok_at ?? null,
        calls: today ? r.calls : 0, free: today ? r.free : 0, items: today ? r.items : 0,
        backoffUntil: r.backoff_until && Date.parse(r.backoff_until) > Date.now() ? r.backoff_until : null, error: r.error ?? null, waits: r.waits ?? null,
      };
    });
  };
  ctx.orbit.on("feed", () => view(40, DAY_MS));
  ctx.orbit.on("station", () => ({ ...view(200, Math.max(1, settings().keepDays ?? 7) * DAY_MS), sources: sourcesView(), mutes: store.mutes() }));
  // A story's thing muted — the topic of its latest item: all of it, or its routine (a build that passed) — and taken back.
  ctx.orbit.on("mute", (d) => {
    const s = store.story(Number(d?.id));
    if (!s) throw new Error("that story is gone from the wire");
    const it = [...s.items].reverse().find((i) => i.topic) ?? s.items.at(-1);
    const topic = it?.topic ?? `${it?.source}:${it?.place ?? "?"}`, label = it?.topicLabel ?? it?.place ?? sourceLabel(it?.source);
    const stories = store.mute(topic, label, d?.mode === "routine" ? "routine" : "all");
    ctx.log.info(`[wire] muted ${d?.mode === "routine" ? "the routine of" : "all of"} ${label}`);
    return { topic, label, stories };
  });
  ctx.orbit.on("unmute", (d) => ({ unmuted: store.unmute(String(d?.topic ?? "")) }));
  ctx.orbit.on("seen", (d) => {
    if (d?.all) return { seen: store.markAllSeen() };
    const ids = (d?.ids ?? []).map(Number).filter(Number.isInteger);
    store.markSeen(ids);
    return { seen: ids.length };
  });

  // A story as words for the assistant's chat, and as a session's task in the repository it is about.
  const told = (s) => [s.headline ?? s.items.at(-1)?.text, s.context, ...s.items.map((i) => `- ${i.at.slice(11, 16)} ${sourceLabel(i.source)}${i.actor ? ` (${i.actor})` : ""}: ${i.text}${i.url ? ` ${i.url}` : ""}`)].filter(Boolean).join("\n");
  ctx.orbit.on("ask", (d) => {
    const s = store.story(Number(d?.id));
    if (!s) throw new Error("that story is gone from the wire");
    const question = String(d?.question ?? "").trim();
    return { text: question ? `${question}\n\nAbout this, from the wire:\n${told(s)}` : `From the wire:\n${told(s)}\n\nWhat does this mean for me, and is there anything I should do?` };
  });
  ctx.orbit.on("session", async (d) => {
    const s = store.story(Number(d?.id));
    if (!s) throw new Error("that story is gone from the wire");
    const { resolveRepo } = await ctx.import("git/repoRegistry.js");
    const { REPO_ROOT } = await ctx.import("core/workspace.js");
    const repo = [s.place, ...s.items.map((i) => i.place)].map((p) => p && resolveRepo(p)).find(Boolean);
    return {
      cwd: repo?.path ?? REPO_ROOT,
      title: (s.headline ?? s.items.at(-1)?.text ?? "From the wire").slice(0, 80),
      prompt: `Look into this, from ${assistantName()}'s live wire:\n\n${told(s)}\n\nFind out what it is about and what it means for ${ownerFirstName()}. Read first; change nothing before you have said what you would do.`,
    };
  });
}
