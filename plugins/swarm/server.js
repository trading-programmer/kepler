// The swarm: what all the Keplers learn, shared as lessons over Nostr — publicly, and with the owner's team over the
// team's own relay. This instance writes lessons on the topics the owner picked per circle (generalised, filtered, judged
// a second time — lib/share.js), signs and sends each only on the owner's OK in the station, follows lessons on its
// topics from each circle's relays (lib/receive.js), keeps a catalog of what the relays carry (lib/catalog.js), and
// knowledge_search finds the lessons in sections of their own, as others' words (mcp/knowledgeTools.mjs swarmSection).
// Nobody is asked anything live: each instance keeps what it follows and searches it locally. The widget (ui/swarm.js)
// shows the state; the station (ui/station.js) is where the owner browses, picks, judges and approves.
import { SCHEMA, RESHAPE_V2, STATION_V3, AUTHOR_INDEX_V4, TEXT_TOPICS_V5, PENDING_V6, createStore } from "./lib/store.js";
import { createPool, newSecretKey, publicKeyOf, reactionEvent, teamRelaysOf, LABEL, TEAM_LABEL } from "./lib/nostr.js";
import { ingest, subscriptionFilters } from "./lib/receive.js";
import { catalogFilters, tally } from "./lib/catalog.js";
import { topicTag, denyList, hostsIn } from "./lib/sanitize.js";
import {
  shareRound, previewRound, approve, reject, revoke, topicSuggestions, judgeTopics, publicTopic, classifyFacts, netNames,
  GENERALISE, GENERALISE_TEAM, JUDGE, JUDGE_LESSON, TOPICS_FROM_TEXT, SOURCES, SOURCE_NAMES, CATEGORIES,
} from "./lib/share.js";

const SINCE_DAYS = 30;
const STATES = ["off", "team", "public"];
const NET_TOPICS = 80; // the net's topics the catalog and the share table list (the most facts first)

// The choices the settings offer: the owner's net's technology topics (the most facts first), the sources.
export async function choices(key) {
  if (key === "sources") return SOURCES.map((s) => ({ value: s, label: SOURCE_NAMES[s] }));
  if (!["sharedTopics", "teamTopics", "receiveTopics"].includes(key)) return [];
  const { default: db } = await import("../../core/db.js");
  return topicSuggestions(db).map((t) => ({ value: t.tag, label: `${t.name} · ${t.facts} fact${t.facts === 1 ? "" : "s"}` }));
}

export default async function activate(ctx) {
  const { getConfig } = await ctx.import("core/config.js");
  const { setSecret } = await ctx.import("core/secrets.js");
  const { embed, isLocalVector } = await ctx.import("core/embeddings.js");
  const { fastModel } = await ctx.import("core/llm.js");
  const { peopleInText, rosterNames } = await ctx.import("assistant/people.js");
  const { listRepos } = await ctx.import("git/repoRegistry.js");
  const { memoryRowsVersion } = await ctx.import("core/db/knowledge.js");
  await ctx.migrate(1, SCHEMA);
  await ctx.migrate(2, RESHAPE_V2);
  await ctx.migrate(3, STATION_V3);
  await ctx.migrate(4, AUTHOR_INDEX_V4);
  await ctx.migrate(5, TEXT_TOPICS_V5);
  await ctx.migrate(6, PENDING_V6);
  const db = await ctx.db();
  const store = createStore(db);
  const settings = () => ctx.settings();

  // A circle: its label, its key (made once — its public half is this instance's pseudonym there; one key per circle,
  // so the public pseudonym is not the one the team knows), its relays, the topics shared in it, its prompt. The team
  // circle exists only with a team relay; its token goes with each connection. The relays are read once, at the start
  // (a restart setting): a circle set up meanwhile is offered from the next start, when its connection exists.
  const keyOf = (env) => { if (!process.env[env]) setSecret(env, newSecretKey()); return process.env[env]; };
  // The team's relays: its own only (wss, never a public one) — one refused is said, and without one there is no team circle.
  const team = teamRelaysOf(settings().teamRelays ?? [], settings().relays ?? []);
  for (const r of team.refused) ctx.log.warn(`team relay ${r.url} refused: ${r.why} — the team circle never sends there`);
  const circles = {
    public: { label: LABEL, env: "SWARM_NOSTR_SECRET", relays: settings().relays ?? [], prompt: GENERALISE, headers: () => null },
    team: {
      label: TEAM_LABEL, env: "SWARM_TEAM_SECRET", relays: team.ok, prompt: GENERALISE_TEAM,
      headers: () => (process.env.SWARM_TEAM_TOKEN ? { Authorization: `Bearer ${process.env.SWARM_TEAM_TOKEN}` } : null),
    },
  };
  const active = () => Object.entries(circles).filter(([, c]) => c.relays.length);
  for (const [, c] of active()) { c.secretKey = keyOf(c.env); c.publicKey = publicKeyOf(c.secretKey); }
  const own = new Set(Object.values(circles).map((c) => c.publicKey).filter(Boolean));
  const teamInfo = () => (circles.team.relays.length ? { name: String(settings().teamName ?? "").trim() || "Team" } : null);

  // What the hard filters look for comes from the owner's world — the roster's names (and the owner's own), the
  // repositories, the owner's words never to share, the deny list. pick: where lessons may come from.
  const filters = () => ({ people: [ctx.identity.ownerName()], peopleIn: peopleInText, repos: listRepos().map((x) => x.name), never: settings().neverShare ?? [], deny: deny() });
  const pick = () => ({ sources: settings().sources ?? SOURCES, onlyChecked: settings().onlyChecked ?? true });
  // The net's topics, counted again only when the facts or the topics read from them changed: counting reads every live
  // fact's entities, a scan of memories — 15 ms warm, up to 30.5 s while the PC paged (2026-12-01: the day's longest
  // event-loop hold, 31.2 s), and the widget's summary asked for it every minute for each orbit page.
  let topicsKept = null;
  const netTopics = (limit = NET_TOPICS) => {
    const at = `${memoryRowsVersion()}:${store.textTopicsVersion()}`;
    if (topicsKept?.at !== at) topicsKept = { at, list: topicSuggestions(db, Infinity) };
    return topicsKept.list.slice(0, limit);
  };
  // A tag's name as the net spells it (the model judges names, not tags): one read for all the tags asked.
  const namesOf = (tags) => { const m = new Map(netTopics(500).map((t) => [t.tag, t.name])); return tags.map((tag) => m.get(tag) ?? tag); };
  // The topics shared in a circle: the team's as picked; the public ones only while they may go out publicly.
  const topicsOf = (circle) => {
    if (circle === "team") return settings().teamTopics ?? [];
    const tags = settings().sharedTopics ?? [], names = namesOf(tags), f = filters();
    return tags.filter((tag, i) => publicTopic(names[i], { store, filters: f }).ok);
  };
  const stateOf = (tag) => (settings().sharedTopics ?? []).includes(tag) ? "public" : (settings().teamTopics ?? []).includes(tag) ? "team" : "off";

  // The deny list (lib/sanitize.js denyList) from the owner's world: the repositories, the atlas's units and the net's
  // Jira projects (netNames, and the projects the settings name), the owner's own topics judged internal (never a
  // stranger's: a stranger's tag would deny-list whatever it says), the roster, the owner's names and aliases, the hosts
  // in the settings and the environment. Read once per share round and for the owner's OK and preview — a few queries
  // and the roster's list — and kept for the views in between.
  let denyKept = null;
  const refreshDeny = () => {
    const s = settings(), cfg = getConfig(), verdicts = store.verdicts(), net = netNames(db);
    const own = new Set([...netTopics(Infinity).map((t) => t.tag), ...(s.sharedTopics ?? []), ...(s.teamTopics ?? []), ...(s.receiveTopics ?? [])]);
    denyKept = denyList({
      repos: listRepos().map((x) => x.name),
      units: net.units,
      internal: verdicts.filter((v) => !v.public && own.has(v.tag)).map((v) => v.tag),
      ticketKeys: [...net.ticketKeys, ...(cfg.memory?.ticketProjects ?? []), ...(cfg.plugins?.atlassian?.projects ?? [])],
      people: rosterNames(),
      owner: { name: ctx.identity.ownerName(), aliases: cfg.identity?.aliases ?? [] },
      hosts: hostsIn(cfg, process.env),
      publicTags: new Set(verdicts.filter((v) => v.public).map((v) => v.tag)),
    });
    return denyKept;
  };
  const deny = () => denyKept ?? refreshDeny();

  // What it follows, in both circles: the owner's list, never filled on its own (it once was, from the net's tags, before
  // the owner chose). Without a team circle a topic judged internal, or one the rules refuse, is followed nowhere: it goes
  // off the list — a subscription names its topics to the relays.
  const followed = () => new Set(settings().receiveTopics ?? []);
  const pruneFollowed = () => {
    if (circles.team.relays.length) return;
    const list = settings().receiveTopics ?? [], names = namesOf(list), f = filters();
    const keep = list.filter((tag, i) => { const p = publicTopic(names[i], { store, filters: f }); return p.ok || p.why === "not checked yet"; });
    if (keep.length === list.length) return;
    ctx.saveSettings({ receiveTopics: keep });
    ctx.log.info(`${list.length - keep.length} topic(s) judged internal are no longer followed`);
  };
  pruneFollowed();

  const pools = {};
  const publish = (circle) => (event) => (pools[circle] ? pools[circle].publish(event) : Promise.resolve({ ok: [], failed: [`the ${circle} relays are not connected`] }));
  // Each circle's subscription: its followed topics' lessons from the last month, its reactions and revocations — sent
  // again when the owner follows or leaves a topic, and when topics were judged. A subscription names its topics to the
  // relay: the public relays hear only topics that may go public (an internal name in a filter is one told), the team's
  // relay all.
  const subscribe = () => {
    const since = Math.floor(Date.now() / 1000) - SINCE_DAYS * 86_400, all = [...followed()], f = filters(), names = namesOf(all);
    const topics = { team: new Set(all), public: new Set(all.filter((tag, i) => publicTopic(names[i], { store, filters: f }).ok)) };
    for (const [name, c] of active()) pools[name]?.subscribe(`kepler-swarm-${name}`, subscriptionFilters({ label: c.label, topics: topics[name], since }));
  };
  ctx.onStart(() => {
    for (const [name, c] of active()) {
      pools[name] = createPool({
        urls: c.relays, headers: c.headers(), log: ctx.log,
        onEvent: (raw) => { try { ingest(raw, { store, own, topics: followed(), circle: name, label: c.label }); } catch (e) { ctx.log.warn(`${name} event not kept: ${e.message}`); } },
      });
    }
    subscribe();
  });
  ctx.onStop(() => { for (const p of Object.values(pools)) p.close(); });

  // interactive: the owner's click (a preview) — never held for the background's budget.
  const llm = (systemInstruction, interactive = false) => async (question) => (await ctx.llm({
    caller: "plugin:swarm", question, systemInstruction, ...(interactive && { interactive: true }),
    claudeContext: { model: fastModel(getConfig()), maxTurns: 1, bare: true, disableThinking: true },
  }))?.text ?? "";
  const generaliseWith = (circle, interactive = false) => {
    const ask = llm(circles[circle].prompt, interactive);
    return (note, tags) => ask(`Topics: ${tags.join(", ")}\n\n<note>\n${note}\n</note>`);
  };

  // Which topics are public technology, and their category: judged once each — the owner's (the net's, the picked)
  // and, in a call of their own, the catalog's from strangers: a stranger's tag shares no prompt with the owner's names,
  // so it cannot talk the model into calling them public.
  ctx.task({
    name: "judge",
    every: 600,
    delay: 20,
    requiresClaude: true,
    run: async () => {
      const s = settings();
      const own = [...netTopics().map((t) => t.name), ...namesOf([...(s.sharedTopics ?? []), ...(s.teamTopics ?? []), ...(s.receiveTopics ?? [])])];
      const ownTags = new Set(own.map(topicTag));
      const strangers = store.catalog().map((r) => r.tag).filter((tag) => !ownTags.has(tag));
      const n = await judgeTopics({ store, names: own, ask: llm(JUDGE) }) + await judgeTopics({ store, names: strangers, ask: llm(JUDGE) });
      if (n) { ctx.log.info(`judged ${n} topic(s): public or internal, and their category`); pruneFollowed(); subscribe(); }
    },
  });

  let allRead = null; // the net's state when the topics task last found nothing to read
  // The technologies each fact is about, read from its words (lib/share.js classifyFacts): thirty facts a round, the
  // newest first, until every fact that could go out has been read — then only the new ones. What it names shows among
  // the topics offered and is judged like them by the task above.
  ctx.task({
    name: "topics",
    every: 600,
    delay: 60,
    requiresClaude: true,
    run: async () => {
      const circles = active().map(([name]) => name);
      if (!circles.length) return;
      // Once every fact is read, nothing to do until the net or the picks change: no scan every ten minutes.
      const key = `${memoryRowsVersion()}|${circles}|${JSON.stringify(pick())}`;
      if (allRead === key) return;
      // The known names the model may reuse: the owner's topics judged public technology — never an internal one.
      const s = settings(), f = filters();
      const known = [...new Set([...netTopics().map((t) => t.name), ...namesOf(s.sharedTopics ?? [])])].filter((n) => publicTopic(n, { store, filters: f }).ok);
      const n = await classifyFacts({ db, store, ask: llm(TOPICS_FROM_TEXT), circles, pick: pick(), known });
      allRead = n ? null : key;
      if (n) ctx.log.info(`read the technologies of ${n} fact(s)`);
    },
  });

  // The catalog: what each circle's relays carry, by topic — asked hourly, kept until the next ask that reached a relay.
  ctx.task({
    name: "catalog",
    every: 3600,
    delay: 45,
    run: async () => {
      for (const [name, c] of active()) {
        const pool = pools[name];
        if (!pool?.status().some((r) => r.up)) continue;
        const rows = tally(await pool.query(catalogFilters({ label: c.label }), { wait: 10_000 }), { label: c.label });
        store.replaceCatalog(name, rows);
      }
    },
  });

  // The share round writes, checks and judges lessons; they wait for the owner's OK in the station — nothing is signed
  // or sent here.
  const nothingNew = new Map(); // circle → the state a round last found nothing in
  ctx.task({
    name: "share",
    every: 1800,
    delay: 120,
    requiresClaude: true,
    run: async () => {
      refreshDeny();
      for (const [name, c] of active()) {
        const topics = topicsOf(name);
        if (!topics.length) continue;
        // A round that found nothing finds nothing again until the facts, their topics or the picks change.
        const key = `${memoryRowsVersion()}|${store.textTopicsVersion()}|${topics}|${JSON.stringify(pick())}`;
        if (nothingNew.get(name) === key) continue;
        const r = await shareRound({
          db, store, circle: name, topics, maxPerDay: Number(settings().maxPerDay ?? 20), label: c.label,
          generalise: generaliseWith(name), judge: name === "public" ? llm(JUDGE_LESSON) : null, filters: filters(), pick: pick(),
        });
        if (r.queued) ctx.log.info(`${name}: ${r.queued} lesson(s) wait for your OK, left out ${r.skipped}`);
        if (r.queued || r.skipped || r.capped) nothingNew.delete(name); else nothingNew.set(name, key);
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

  // ── the widget (ui/swarm.js): the relays per circle, what was shared and came in, the topics with their circle ──
  const offered = () => {
    const list = netTopics(14);
    for (const tag of [...(settings().sharedTopics ?? []), ...(settings().teamTopics ?? [])]) if (!list.some((t) => t.tag === tag)) list.push({ tag, name: tag, facts: null });
    return list;
  };
  const relays = () => ({ public: pools.public?.status() ?? [], team: pools.team?.status() ?? [] });
  const summary = () => {
    const f = filters();
    return {
      team: teamInfo(), relays: relays(), ...store.counts(), following: followed().size,
      topics: offered().map((t) => {
        const pub = publicTopic(t.name, { store, filters: f });
        return { tag: t.tag, name: t.name, facts: t.facts, state: stateOf(t.tag), publicOk: pub.ok, publicWhy: pub.why };
      }),
      recent: store.shared(6).map((s) => ({ memoryId: s.memory_id, circle: s.circle, lesson: s.lesson, at: s.shared_at, revoked: !!s.revoked_at, topics: JSON.parse(s.topics) })),
    };
  };
  ctx.orbit.on("summary", summary);

  // ── the station (ui/station.js) ──
  // A topic as the catalog and the share table show it: its name and category, the facts in the net, what each
  // circle's relays carry on it, whether it is followed and shared, whether it may go public (and why not).
  const topicRows = (tags, net, f) => {
    const swarm = new Map();
    for (const r of store.catalog()) {
      const e = swarm.get(r.tag) ?? {};
      e[r.circle] = { lessons: r.lessons, authors: r.authors, lastAt: r.last_at, sample: r.sample };
      swarm.set(r.tag, e);
    }
    const fol = followed(), counts = store.topicCounts();
    return tags.map((tag) => {
      const name = net.get(tag)?.name ?? tag, pub = publicTopic(name, { store, filters: f });
      return {
        tag, name, category: store.categoryOf(tag), facts: net.get(tag)?.facts ?? 0, swarm: swarm.get(tag) ?? {}, following: fol.has(tag),
        state: stateOf(tag), publicOk: pub.ok, publicWhy: pub.why, teamOnly: !pub.ok && pub.why !== "not checked yet",
        shared: counts.get(tag)?.shared ?? 0, left: counts.get(tag)?.left ?? 0,
      };
    });
  };
  const header = () => ({ team: teamInfo(), relays: relays(), ...store.counts(), following: followed().size });
  const catalogView = () => {
    const net = new Map(netTopics().map((t) => [t.tag, t])), s = settings();
    const tags = new Set([...net.keys(), ...store.catalog().map((r) => r.tag), ...(s.receiveTopics ?? []), ...(s.sharedTopics ?? []), ...(s.teamTopics ?? [])]);
    return { ...header(), categories: CATEGORIES, topics: topicRows([...tags], new Map(netTopics(500).map((t) => [t.tag, t])), filters()) };
  };
  // What was left out in the last 30 days, by reason: each filter's reason on its own, the model's by its words, with
  // the newest fact it was.
  const leftOut = () => {
    const groups = new Map();
    for (const r of store.skippedSince(new Date(Date.now() - 30 * 86_400_000).toISOString())) {
      const reasons = r.reason.startsWith("filter: ") ? r.reason.slice(8).split("; ").map((x) => `Filter: ${x}`)
        : r.reason.startsWith("model: ") ? [`Model: ${r.reason.slice(7)}`] : r.reason.startsWith("judge: ") ? [`Second check: ${r.reason.slice(7)}`]
        : r.reason.startsWith("owner: ") ? [`You: ${r.reason.slice(7)}`] : [r.reason.startsWith("no relay") ? "No relay accepted it" : r.reason];
      for (const reason of reasons) {
        const g = groups.get(reason) ?? { reason, count: 0, example: null };
        g.count++;
        g.example ??= { fact: String(r.content ?? "").slice(0, 160), circle: r.circle, at: r.at };
        groups.set(reason, g);
      }
    }
    // Ties by name: facts left out in the same millisecond come back in any order.
    return [...groups.values()].sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)).slice(0, 12);
  };
  const shareView = () => {
    const s = settings(), net = new Map(netTopics(500).map((t) => [t.tag, t]));
    const tags = new Set([...netTopics(40).map((t) => t.tag), ...(s.sharedTopics ?? []), ...(s.teamTopics ?? [])]);
    const day = new Date(Date.now() - 86_400_000).toISOString();
    return {
      ...header(),
      rules: { ...pick(), neverShare: s.neverShare ?? [], maxPerDay: Number(s.maxPerDay ?? 20), today: { public: store.sharedSince(day, "public"), team: store.sharedSince(day, "team") } },
      sourceNames: SOURCE_NAMES,
      topics: topicRows([...tags], net, filters()),
      leftOut: leftOut(),
      // What waits for the owner's OK: the event exactly as it would be signed, the second judge's verdict, and the fact
      // it came from (shown here only).
      pending: store.pending().map((p) => ({
        memoryId: p.memory_id, circle: p.circle, content: p.content, tags: JSON.parse(p.tags), judge: p.judge ? JSON.parse(p.judge) : null,
        fact: p.fact ?? null, source: SOURCE_NAMES[p.source] ?? p.source ?? null, queuedAt: p.queued_at, signed: !!p.event_id, error: p.error,
      })),
      sharedLessons: store.shared(50).map((r) => ({ memoryId: r.memory_id, circle: r.circle, lesson: r.lesson, topics: JSON.parse(r.topics), at: r.shared_at, revoked: !!r.revoked_at })),
    };
  };
  const short = (pubkey) => `${pubkey.slice(0, 4)}…${pubkey.slice(-4)}`;
  const inboxView = ({ circle = null, order = "newest", topic = null } = {}) => ({
    ...header(),
    lessons: store.inbox({ circle: ["public", "team"].includes(circle) ? circle : null, order, topic: topic ? String(topic) : null }).map((l) => ({
      eventId: l.event_id, circle: l.circle, pubkey: l.pubkey, author: short(l.pubkey), byAuthor: l.by_author, content: l.content,
      topics: JSON.parse(l.topics), version: l.version, createdAt: l.created_at, up: l.up, down: l.down, myVote: l.my_vote ?? 0, taken: !!l.taken,
    })),
    hidden: store.hiddenCount(),
    muted: store.muted().map((m) => ({ pubkey: m.pubkey, author: short(m.pubkey), at: m.at })),
  });
  ctx.orbit.on("catalog", catalogView);
  ctx.orbit.on("share", shareView);
  ctx.orbit.on("inbox", (d) => inboxView(d ?? {}));

  // A topic moved to a circle: off, the team, public.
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
  // A topic followed or left: the subscriptions are sent again at once.
  ctx.orbit.on("follow", (d) => {
    const tag = String(d?.tag ?? "");
    if (!tag) throw new Error("follow: a topic");
    const list = (settings().receiveTopics ?? []).filter((t) => t !== tag);
    ctx.saveSettings({ receiveTopics: d?.on ? [...list, tag] : list });
    subscribe();
    return { following: followed().size };
  });
  // The rules: sources, only checked facts, words never to share, lessons a day.
  ctx.orbit.on("rules", (d) => {
    const patch = {};
    if (d?.sources !== undefined) {
      if (!Array.isArray(d.sources) || d.sources.some((x) => !SOURCES.includes(x))) throw new Error(`rules: sources are some of ${SOURCES.join(", ")}`);
      patch.sources = SOURCES.filter((x) => d.sources.includes(x));
    }
    if (d?.onlyChecked !== undefined) patch.onlyChecked = d.onlyChecked === true;
    if (d?.neverShare !== undefined) {
      if (!Array.isArray(d.neverShare)) throw new Error("rules: neverShare is a list of words");
      patch.neverShare = [...new Set(d.neverShare.map((w) => String(w).trim()).filter(Boolean))];
    }
    if (d?.maxPerDay !== undefined) {
      const n = d.maxPerDay === null || String(d.maxPerDay).trim() === "" ? NaN : Number(d.maxPerDay);
      if (!Number.isInteger(n) || n < 0 || n > 200) throw new Error("rules: lessons a day are a whole number from 0 to 200");
      patch.maxPerDay = n;
    }
    ctx.saveSettings(patch);
    return shareView();
  });
  // The next lessons a topic would give, as they would go out — nothing sent or kept.
  ctx.orbit.on("preview", async (d) => {
    const tag = String(d?.tag ?? ""), circle = d?.circle === "team" ? "team" : "public";
    if (!tag) throw new Error("preview: a topic");
    if (circle === "team" && !circles.team.relays.length) throw new Error("No team relay connected.");
    refreshDeny();
    const items = await previewRound({
      db, store, circle, topic: tag, label: circles[circle].label, generalise: generaliseWith(circle, true), judge: circle === "public" ? llm(JUDGE_LESSON, true) : null,
      filters: filters(), pick: pick(),
    });
    return { tag, circle, items: items.map((i) => ({ ...i, source: SOURCE_NAMES[i.source] ?? i.source })) };
  });
  // The owner's OK on a waiting lesson: checked again on its exact fields, the deny list read anew, then signed and sent
  // (or, signed before and not confirmed, sent again unchanged). An error leaves it waiting, with the error shown.
  const waiting = (d) => {
    const circle = d?.circle === "team" ? "team" : "public", c = circles[circle];
    if (!c.secretKey) throw new Error(`the ${circle} circle has no relay`);
    return { store, memoryId: Number(d?.memoryId), circle, label: c.label, secretKey: c.secretKey, publicKey: c.publicKey, publish: publish(circle) };
  };
  ctx.orbit.on("approve", async (d) => {
    const w = waiting(d);
    refreshDeny();
    return approve({ ...w, filters: filters() });
  });
  // The owner's no: never offered again (a lesson signed and not confirmed is revoked first).
  ctx.orbit.on("reject", async (d) => reject(waiting(d)));
  ctx.orbit.on("revoke", async (d) => {
    const circle = d?.circle === "team" ? "team" : "public", c = circles[circle];
    if (!c.secretKey) throw new Error(`the ${circle} circle has no relay`);
    await revoke({ store, memoryId: Number(d?.memoryId), circle, secretKey: c.secretKey, publicKey: c.publicKey, label: c.label, publish: publish(circle) });
    return summary();
  });
  // A vote on a lesson that came in: a reaction to every relay of its circle (it ranks the lesson for everyone).
  ctx.orbit.on("vote", async (d) => {
    const l = store.lessonOne(String(d?.eventId ?? ""));
    if (!l) throw new Error("vote: no such lesson");
    const c = circles[l.circle], value = d?.up ? 1 : -1;
    if (!c?.secretKey) throw new Error(`the ${l.circle} circle has no relay`);
    const sent = await publish(l.circle)(reactionEvent({ id: l.event_id, pubkey: l.pubkey }, value === 1, c.secretKey, Date.now(), c.label));
    if (!sent.ok.length) throw new Error(`No relay took the vote: ${sent.failed.join("; ")}`);
    store.setVote(l.event_id, value);
    return { eventId: l.event_id, myVote: value };
  });
  // An author muted (their lessons hidden here and left out of knowledge search, new ones not kept) or heard again.
  ctx.orbit.on("mute", (d) => {
    const pubkey = String(d?.pubkey ?? "");
    if (!/^[0-9a-f]{64}$/.test(pubkey)) throw new Error("mute: an author's key");
    store.mute(pubkey, d?.on !== false);
    return { muted: store.muted().length };
  });
  // A lesson taken into the owner's net: a fact of its own (source "swarm", never shared again), out of the swarm's section.
  ctx.orbit.on("take", async (d) => {
    const l = store.lessonOne(String(d?.eventId ?? ""));
    if (!l) throw new Error("take: no such lesson");
    const { addMemory } = await ctx.import("assistant/memoryStore.js");
    const topics = JSON.parse(l.topics), names = namesOf(topics);
    const result = await addMemory(l.content, `From the Kepler swarm (${l.circle}, author ${short(l.pubkey)}, confirmed by ${l.up}${l.down ? `, called wrong by ${l.down}` : ""})`,
      undefined, { source: "swarm", entities: names.map((n) => `topic:${n}`) });
    // No fact stored: one saying the same is there already, or the embedding failed (addMemory said which in the log).
    if (!result) throw new Error("Not taken: Kepler stored no fact. A fact saying the same may already be in your net, or the embedding service failed — the log says which.");
    store.take(l.event_id, Number(result.lastInsertRowid));
    return { eventId: l.event_id, taken: true };
  });
}
