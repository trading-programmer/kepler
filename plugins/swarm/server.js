// The swarm: what all the Keplers learn, shared as lessons over Nostr. This instance shares lessons on the topics the owner
// released (generalised, filtered, signed — lib/share.js), follows lessons on its topics from the relays (lib/receive.js),
// and knowledge_search finds them in a section of their own, as strangers' words (mcp/knowledgeTools.mjs swarmSection).
// Nobody is asked anything live: each instance keeps what it follows and searches it locally.
import { SCHEMA, createStore } from "./lib/store.js";
import { createPool, newSecretKey, publicKeyOf, LABEL } from "./lib/nostr.js";
import { ingest, subscriptionFilters } from "./lib/receive.js";
import { shareRound, revoke, topicSuggestions, GENERALISE } from "./lib/share.js";

const SECRET = "SWARM_NOSTR_SECRET";
const SINCE_DAYS = 30;

// The topics to offer in the settings (released, received): the owner's net's technology topics, the most facts first.
export async function choices(key) {
  if (key !== "sharedTopics" && key !== "receiveTopics") return [];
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
  const db = await ctx.db();
  const store = createStore(db);

  // This instance's key, made once: its public half is its pseudonym in the swarm.
  if (!process.env[SECRET]) setSecret(SECRET, newSecretKey());
  const secretKey = process.env[SECRET], publicKey = publicKeyOf(secretKey);

  const settings = () => ctx.settings();
  const released = () => settings().sharedTopics ?? [];
  // What it follows: the owner's pick, else the topics of the owner's own net.
  const followed = () => new Set(settings().receiveTopics?.length ? settings().receiveTopics : topicSuggestions(db, 30).map((t) => t.tag));

  let pool = null;
  const publish = (event) => (pool ? pool.publish(event) : Promise.resolve({ ok: [], failed: ["the relays are not connected yet"] }));
  ctx.onStart(() => {
    pool = createPool({
      urls: settings().relays ?? [],
      log: ctx.log,
      onEvent: (raw) => { try { ingest(raw, { store, ownPubkey: publicKey, topics: followed() }); } catch (e) { ctx.log.warn(`event not kept: ${e.message}`); } },
    });
    pool.subscribe("kepler-swarm", subscriptionFilters({ label: LABEL, topics: followed(), since: Math.floor(Date.now() / 1000) - SINCE_DAYS * 86_400 }));
  });
  ctx.onStop(() => pool?.close());

  // Sharing: what the hard filters look for comes from the owner's world — the roster's names (and the owner's own),
  // the repositories, the owner's words never to share.
  const tries = new Map();
  const generalise = async (note, topics) => (await ctx.llm({
    caller: "plugin:swarm", question: `Topics: ${topics.join(", ")}\n\n<note>\n${note}\n</note>`, systemInstruction: GENERALISE,
    claudeContext: { model: fastModel(getConfig()), maxTurns: 1, bare: true, disableThinking: true },
  }))?.text ?? "";
  ctx.task({
    name: "share",
    every: 1800,
    delay: 120,
    requiresClaude: true,
    run: async () => {
      if (!released().length) return;
      const r = await shareRound({
        db, store, released: released(), maxPerDay: Number(settings().maxPerDay ?? 20), generalise, publish, secretKey, tries, log: ctx.log,
        filters: { people: [ctx.identity.ownerName()], peopleIn: peopleInText, repos: listRepos().map((x) => x.name), never: settings().neverShare ?? [] },
      });
      if (r.shared || r.failed) ctx.log.info(`shared ${r.shared}, left out ${r.skipped}, not published ${r.failed}`);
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

  // The widget (ui/swarm.js): the relays, what was shared and came in, the topics to release with a click, a revocation.
  const summary = () => {
    const on = new Set(released());
    const offered = topicSuggestions(db, 14);
    for (const tag of on) if (!offered.some((t) => t.tag === tag)) offered.push({ tag, name: tag, facts: null });
    return {
      pubkey: publicKey, relays: pool?.status() ?? [], ...store.counts(),
      topics: offered.map((t) => ({ tag: t.tag, name: t.name, facts: t.facts, on: on.has(t.tag) })),
      recent: store.shared(6).map((s) => ({ memoryId: s.memory_id, lesson: s.lesson, at: s.shared_at, revoked: !!s.revoked_at, topics: JSON.parse(s.topics) })),
    };
  };
  ctx.orbit.on("summary", summary);
  ctx.orbit.on("toggle", (d) => {
    const tag = String(d?.tag ?? "");
    if (!tag) throw new Error("toggle: no topic");
    const on = new Set(released());
    if (on.has(tag)) on.delete(tag); else on.add(tag);
    ctx.saveSettings({ sharedTopics: [...on] });
    return summary();
  });
  ctx.orbit.on("revoke", async (d) => {
    await revoke({ store, memoryId: Number(d?.memoryId), secretKey, publicKey, publish });
    return summary();
  });
}
