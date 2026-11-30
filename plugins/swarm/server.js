// The swarm: what all the Keplers learn, shared as lessons over Nostr — publicly, and with the owner's team over the
// team's own relay. This instance shares lessons on the topics the owner picked per circle (generalised, filtered,
// signed — lib/share.js), follows lessons on its topics from each circle's relays (lib/receive.js), and knowledge_search
// finds them in sections of their own, as others' words (mcp/knowledgeTools.mjs swarmSection). Nobody is asked anything
// live: each instance keeps what it follows and searches it locally.
import { SCHEMA, RESHAPE_V2, createStore } from "./lib/store.js";
import { createPool, newSecretKey, publicKeyOf, LABEL, TEAM_LABEL } from "./lib/nostr.js";
import { ingest, subscriptionFilters } from "./lib/receive.js";
import { shareRound, revoke, topicSuggestions, judgeTopics, publicTopic, GENERALISE, GENERALISE_TEAM, JUDGE } from "./lib/share.js";

const SINCE_DAYS = 30;
const STATES = ["off", "team", "public"];

// The topics to offer in the settings (shared publicly, with the team, followed): the owner's net's technology topics,
// the most facts first.
export async function choices(key) {
  if (!["sharedTopics", "teamTopics", "receiveTopics"].includes(key)) return [];
  const { default: db } = await import("../../core/db.js");
  return topicSuggestions(db).map((t) => ({ value: t.tag, label: `${t.name} · ${t.facts} fact${t.facts === 1 ? "" : "s"}` }));
}

export default async function activate(ctx) {
  const { getConfig } = await ctx.import("core/config.js");
  const { setSecret } = await ctx.import("core/secrets.js");
  const { embed, isLocalVector } = await ctx.import("core/embeddings.js");
  const { fastModel } = await ctx.import("core/llm.js");
  const { peopleInText } = await ctx.import("assistant/people.js");
  const { listRepos } = await ctx.import("git/repoRegistry.js");
  await ctx.migrate(1, SCHEMA);
  await ctx.migrate(2, RESHAPE_V2);
  const db = await ctx.db();
  const store = createStore(db);
  const settings = () => ctx.settings();

  // A circle: its label, its key (made once — its public half is this instance's pseudonym there; one key per circle,
  // so the public pseudonym is not the one the team knows), its relays, the topics shared in it, its prompt. The team
  // circle exists only with a team relay; its token goes with each connection. The relays are read once, at the start
  // (a restart setting): a circle set up meanwhile is offered from the next start, when its connection exists.
  const keyOf = (env) => { if (!process.env[env]) setSecret(env, newSecretKey()); return process.env[env]; };
  const circles = {
    public: { label: LABEL, env: "SWARM_NOSTR_SECRET", relays: settings().relays ?? [], prompt: GENERALISE, headers: () => null },
    team: {
      label: TEAM_LABEL, env: "SWARM_TEAM_SECRET", relays: settings().teamRelays ?? [], prompt: GENERALISE_TEAM,
      headers: () => (process.env.SWARM_TEAM_TOKEN ? { Authorization: `Bearer ${process.env.SWARM_TEAM_TOKEN}` } : null),
    },
  };
  const active = () => Object.entries(circles).filter(([, c]) => c.relays.length);
  for (const [, c] of active()) { c.secretKey = keyOf(c.env); c.publicKey = publicKeyOf(c.secretKey); }
  const own = new Set(Object.values(circles).map((c) => c.publicKey).filter(Boolean));
  const teamName = () => String(settings().teamName ?? "").trim() || "Team";

  // What the hard filters look for comes from the owner's world — the roster's names (and the owner's own), the
  // repositories, the owner's words never to share.
  const filters = () => ({ people: [ctx.identity.ownerName()], peopleIn: peopleInText, repos: listRepos().map((x) => x.name), never: settings().neverShare ?? [] });
  const offered = () => {
    const list = topicSuggestions(db, 14);
    for (const tag of [...(settings().sharedTopics ?? []), ...(settings().teamTopics ?? [])]) if (!list.some((t) => t.tag === tag)) list.push({ tag, name: tag, facts: null });
    return list;
  };
  // A tag's name as the net spells it (the model judges names, not tags): one read for all the tags asked.
  const namesOf = (tags) => { const m = new Map(topicSuggestions(db, 500).map((t) => [t.tag, t.name])); return tags.map((tag) => m.get(tag) ?? tag); };
  // The topics shared in a circle: the team's as picked; the public ones only while they may go out publicly.
  const topicsOf = (circle) => {
    if (circle === "team") return settings().teamTopics ?? [];
    const tags = settings().sharedTopics ?? [], names = namesOf(tags), f = filters();
    return tags.filter((tag, i) => publicTopic(names[i], { store, filters: f }).ok);
  };
  // What it follows: the owner's pick, else the topics of the owner's own net — in both circles.
  const followed = () => new Set(settings().receiveTopics?.length ? settings().receiveTopics : topicSuggestions(db, 30).map((t) => t.tag));

  const pools = {};
  const publish = (circle) => (event) => (pools[circle] ? pools[circle].publish(event) : Promise.resolve({ ok: [], failed: [`the ${circle} relays are not connected`] }));
  ctx.onStart(() => {
    for (const [name, c] of active()) {
      pools[name] = createPool({
        urls: c.relays, headers: c.headers(), log: ctx.log,
        onEvent: (raw) => { try { ingest(raw, { store, own, topics: followed(), circle: name, label: c.label }); } catch (e) { ctx.log.warn(`${name} event not kept: ${e.message}`); } },
      });
      pools[name].subscribe(`kepler-swarm-${name}`, subscriptionFilters({ label: c.label, topics: followed(), since: Math.floor(Date.now() / 1000) - SINCE_DAYS * 86_400 }));
    }
  });
  ctx.onStop(() => { for (const p of Object.values(pools)) p.close(); });

  const llm = (systemInstruction) => async (question) => (await ctx.llm({
    caller: "plugin:swarm", question, systemInstruction,
    claudeContext: { model: fastModel(getConfig()), maxTurns: 1, bare: true, disableThinking: true },
  }))?.text ?? "";

  // Which topics are public technology: judged once each, the offered ones and those picked, before they may go out.
  ctx.task({
    name: "judge",
    every: 600,
    delay: 20,
    requiresClaude: true,
    run: async () => {
      if (!circles.public.relays.length) return;
      const n = await judgeTopics({ store, names: [...offered().map((t) => t.name), ...namesOf(settings().sharedTopics ?? [])], ask: llm(JUDGE) });
      if (n) ctx.log.info(`judged ${n} topic(s): public technology or internal`);
    },
  });

  const tries = new Map();
  ctx.task({
    name: "share",
    every: 1800,
    delay: 120,
    requiresClaude: true,
    run: async () => {
      for (const [name, c] of active()) {
        const topics = topicsOf(name);
        if (!topics.length) continue;
        const ask = llm(c.prompt);
        const r = await shareRound({
          db, store, circle: name, topics, maxPerDay: Number(settings().maxPerDay ?? 20), publish: publish(name), secretKey: c.secretKey, label: c.label,
          generalise: (note, tags) => ask(`Topics: ${tags.join(", ")}\n\n<note>\n${note}\n</note>`), filters: filters(), tries, log: ctx.log,
        });
        if (r.shared || r.failed) ctx.log.info(`${name}: shared ${r.shared}, left out ${r.skipped}, not published ${r.failed}`);
      }
    },
  });
  // The lessons that came in get their vectors (the owner's embedding space), a few at a time; the oldest beyond the cap go.
  ctx.task({
    name: "embed",
    every: 60,
    delay: 30,
    run: async () => {
      const rows = store.unembedded(20);
      if (!rows.length) return;
      const vectors = await embed(rows.map((r) => r.content));
      rows.forEach((r, i) => { if (!isLocalVector(vectors[i])) store.setEmbedding(r.event_id, vectors[i]); });
      store.prune();
    },
  });

  // The widget (ui/swarm.js): the relays per circle, what was shared and came in, the topics with their circle (a click
  // moves one on: off → team → public), a revocation.
  const stateOf = (tag) => (settings().sharedTopics ?? []).includes(tag) ? "public" : (settings().teamTopics ?? []).includes(tag) ? "team" : "off";
  const summary = () => {
    const team = circles.team.relays.length > 0, f = filters();
    return {
      team: team ? { name: teamName() } : null,
      relays: { public: pools.public?.status() ?? [], team: pools.team?.status() ?? [] },
      ...store.counts(),
      topics: offered().map((t) => {
        const pub = publicTopic(t.name, { store, filters: f });
        return { tag: t.tag, name: t.name, facts: t.facts, state: stateOf(t.tag), publicOk: pub.ok, publicWhy: pub.why };
      }),
      recent: store.shared(6).map((s) => ({ memoryId: s.memory_id, circle: s.circle, lesson: s.lesson, at: s.shared_at, revoked: !!s.revoked_at, topics: JSON.parse(s.topics) })),
    };
  };
  ctx.orbit.on("summary", summary);
  ctx.orbit.on("set", (d) => {
    const tag = String(d?.tag ?? ""), to = String(d?.to ?? "");
    if (!tag || !STATES.includes(to)) throw new Error("set: a topic and off, team or public");
    if (to === "team" && !circles.team.relays.length) throw new Error("No team relay connected: set one up in Settings › Plugins › Swarm, then restart Kepler.");
    if (to === "public") {
      const pub = publicTopic(namesOf([tag])[0], { store, filters: filters() });
      if (!pub.ok) throw new Error(`Not public: ${pub.why}.`);
    }
    const without = (list) => (list ?? []).filter((t) => t !== tag);
    ctx.saveSettings({
      sharedTopics: [...without(settings().sharedTopics), ...(to === "public" ? [tag] : [])],
      teamTopics: [...without(settings().teamTopics), ...(to === "team" ? [tag] : [])],
    });
    return summary();
  });
  ctx.orbit.on("revoke", async (d) => {
    const circle = d?.circle === "team" ? "team" : "public", c = circles[circle];
    if (!c.secretKey) throw new Error(`the ${circle} circle has no relay`);
    await revoke({ store, memoryId: Number(d?.memoryId), circle, secretKey: c.secretKey, publicKey: c.publicKey, label: c.label, publish: publish(circle) });
    return summary();
  });
}
