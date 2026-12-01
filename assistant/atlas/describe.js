// What the LLM adds to the atlas: names and words, never identity. Clusters get
// a name and a summary from their members (a GraphRAG-style community
// report) when they are new or their members moved; units get a description
// where change and not-knowing meet — busy units nobody described yet, then
// units whose code moved since. No tools, within the day's budgets (notional
// cost of the atlas-names and atlas-describe calls since midnight, each against
// its own). Several clusters or units share
// one call: every call carries ~40k tokens of SDK scaffolding, the briefs a
// few hundred each.

import {
  getAtlasDescription, hasUnnamedAtlasCluster, nameAtlasCluster, readAtlasChanged, readAtlasClusters, readAtlasCostSince, readAtlasDescriptions,
  readAtlasDescribeFailures, readAtlasFiles, readAtlasNodeClusters, readAtlasNodes, readAtlasNodesOfCluster, recordAtlasDescribeFailure, upsertAtlasDescription,
} from "../../core/db.js";
import { getConfig } from "../../core/config.js";
import { dispatchChat, fastModel } from "../../core/llm.js";
import { claudeReserve, reserveLine } from "../claudeReserve.js";

const RENAME_BELOW = 0.7;   // Jaccard of the members named and the members now
const DESCRIBE_MIN_COMMITS = 3;
const REDESCRIBE_AFTER = 10; // commits on a unit since its description
const CLUSTERS_PER_CALL = 10;
const UNITS_PER_CALL = 8;
const GIVE_UP_AFTER = 3;     // answers that left a unit undescribed while its commits stayed the same

const model = () => fastModel();
// Settings: atlas.dailyBudgetUsd for describing units, atlas.nameBudgetUsd for naming clusters, in dollars a local day.
const budget = () => getConfig().atlas?.dailyBudgetUsd ?? 2;
// Naming has a budget of its own, so the clusters get names also with the describer off. A call names up to
// CLUSTERS_PER_CALL.
const nameBudget = () => getConfig().atlas?.nameBudgetUsd ?? 0.25;
const midnight = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.toISOString(); };
export const spentToday = () => readAtlasCostSince(midnight());
// A call goes out only while one like the last still fits in its day's budget: checked against the spend alone, the
// last call of the day went over it.
const lastCallUsd = new Map();
const left = (caller, limit) => readAtlasCostSince(midnight(), caller) + (lastCallUsd.get(caller) ?? 0) < limit;
// Why the last naming or describing stopped before its work was done, for the run's line: a stop is never silent.
let stoppedBy = null;
export const lastStop = () => stoppedBy;
// A budget of 0 is the describer switched off, not a budget spent. Off, it reads nothing either: the idle catch-up
// would otherwise read every description, cluster, file and node only to stop at its first batch.
export const describerOn = () => budget() > 0;
const OFF = "the describer is off (atlas.dailyBudgetUsd is 0)";
const NAMING_OFF = "naming is off (atlas.nameBudgetUsd is 0)";
const BACK = "the owner is back at the keyboard";
const held = () => { const r = claudeReserve(); return r ? `background work is held: ${reserveLine(r)}` : null; };
// Asked before the first batch's reads too: a stop after them read every description, file and node for nothing.
const describeStop = async (shouldContinue) => (!describerOn() ? OFF
  : !left("atlas-describe", budget()) ? "the day's budget is spent" : held() ?? (!(await shouldContinue()) ? BACK : null));
const nameStop = async (shouldContinue) => (nameBudget() <= 0 ? NAMING_OFF
  : !left("atlas-names", nameBudget()) ? "the day's naming budget is spent" : held() ?? (!(await shouldContinue()) ? BACK : null));
// Whether describing has room today: on, and the day's budget not spent.
export const describeDue = () => describerOn() && left("atlas-describe", budget());

function jaccard(a, b) {
  const A = new Set(a), B = new Set(b);
  let both = 0;
  for (const x of A) if (B.has(x)) both++;
  return both / (A.size + B.size - both || 1);
}

function parseArray(text) {
  const m = /\[[\s\S]*\]/.exec(text ?? "");
  if (!m) throw new Error(`no JSON array in: ${String(text).slice(0, 200)}`);
  return JSON.parse(m[0]);
}

// An answer that cannot be read throws marked `answered`: the model was asked and paid for.
async function ask(caller, systemInstruction, question, chat = dispatchChat) {
  const before = spentToday();
  let r;
  try {
    r = await chat({ useCase: caller, caller, question, systemInstruction, claudeContext: { model: model(), maxTurns: 1, disableThinking: true } });
  } finally {
    lastCallUsd.set(caller, Math.max(0, spentToday() - before));
  }
  try {
    return parseArray(r?.text);
  } catch (e) {
    throw Object.assign(e, { answered: true });
  }
}

const chunks = (xs, n) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

const CLUSTER_SYSTEM = `You name clusters of code that change together, for an engineering assistant. The clusters were found from commit history and code references, not by hand; name what each cluster's members have in common, in the words a developer on this codebase would use.
Answer with a JSON array only, one entry per cluster: [{"id": <the cluster's id>, "name": "<2-6 words>", "summary": "<2-3 sentences: what this part of the system does and what it is made of>"}].
Use only what the input shows. No marketing words, no guesses about business value. Different clusters get different names.`;

function clusterBrief(c, described) {
  const nodes = readAtlasNodesOfCluster(c.id);
  const tickets = new Map();
  for (const n of nodes.slice(0, 40)) for (const ch of readAtlasChanged({ node: n.key })) if (ch.entity.startsWith("ticket:")) tickets.set(ch.entity, (tickets.get(ch.entity) ?? 0) + ch.weight);
  const lines = nodes.slice(0, 20).map((n) => {
    const d = described.get(n.key);
    return `- ${n.name} [${n.repo}/${n.path}]${d?.summary ? ` — ${d.summary.slice(0, 140)}` : ""}`;
  });
  const subjects = nodes.flatMap((n) => n.subjects).sort().reverse().slice(0, 8);
  return [
    `### Cluster ${c.id}`,
    `Repos: ${Object.entries(c.repos).map(([r, k]) => `${r} (${k})`).join(", ")}; ${c.size} units; distinctive words: ${c.topics.join(", ")}`,
    `Busiest members:\n${lines.join("\n")}`,
    tickets.size ? `Tickets that changed it most: ${[...tickets].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([t]) => t.slice(7)).join(", ")}` : "",
    subjects.length ? `Recent commits:\n${subjects.map((s) => `- ${s}`).join("\n")}` : "",
  ].filter(Boolean).join("\n");
}

// The clusters to name, the unnamed first: new ones, and named ones whose members moved since. From the clusters' rows
// and the nodes' cluster column — read whole, cluster by cluster, it was 77 queries each time the catch-up looked.
function clustersToName() {
  const members = new Map();
  for (const [key, cluster] of readAtlasNodeClusters()) { if (!members.has(cluster)) members.set(cluster, []); members.get(cluster).push(key); }
  return readAtlasClusters().map((c) => ({ c, members: members.get(c.id) ?? [] }))
    .filter(({ c, members }) => !(c.name && c.namedMembers && jaccard(c.namedMembers, members) >= RENAME_BELOW))
    .sort((a, b) => !!a.c.name - !!b.c.name);
}

// Whether the idle catch-up has a cluster to name: naming on, a cluster without a name, the day's budget not spent. Asked
// every 5 min once the day's build is done (background.js atlasTick), so one query, not the members of every cluster: a
// cluster whose members moved is renamed along with them, and after each build.
export const namingDue = () => nameBudget() > 0 && hasUnnamedAtlasCluster() && left("atlas-names", nameBudget());

// Names new clusters and clusters whose members moved. Returns how many. `chat`: the model call (a stub in the tests).
export async function nameClusters({ shouldContinue = () => true, chat = dispatchChat } = {}) {
  if ((stoppedBy = await nameStop(shouldContinue))) return 0;
  const due = clustersToName();
  let named = 0, described = null;
  for (const [i, batch] of chunks(due, CLUSTERS_PER_CALL).entries()) {
    if (i && (stoppedBy = await nameStop(shouldContinue))) break;
    described ??= new Map(readAtlasDescriptions().map((d) => [d.key, d]));
    try {
      const answers = await ask("atlas-names", CLUSTER_SYSTEM, batch.map(({ c }) => clusterBrief(c, described)).join("\n\n"), chat);
      for (const a of answers) {
        const hit = batch.find(({ c }) => c.id === Number(a.id));
        if (!hit || !a.name) continue;
        nameAtlasCluster(hit.c.id, { name: String(a.name).slice(0, 80), summary: String(a.summary ?? "").slice(0, 600), members: hit.members });
        named++;
      }
    } catch (e) {
      console.warn(`[atlas] naming ${batch.length} clusters from #${batch[0].c.id} failed: ${e.message}`);
      if (!e.answered) break; // the call failed: so would the next
    }
  }
  return named;
}

const UNIT_SYSTEM = `You describe units of a codebase (projects, packages, folders, Terraform directories, pipeline files) for an engineering assistant, from their files, their recent commits and the units they change with.
Answer with a JSON array only, one entry per unit, also when two units look alike: [{"id": "<the unit's id: u1, u2, ...>", "name": "<what developers call it, 1-5 words>", "summary": "<1-2 sentences: what it does>", "aliases": ["<other names it goes by in the code or the commits, if any>"]}].
Use only what the input shows; if it shows too little, say what the files are rather than guessing a purpose.`;

function unitBrief(id, n, files, neighbours) {
  return [
    `### ${id}: ${n.key}`,
    `Unit: ${n.name} (${n.kind}) in ${n.repo}/${n.path}`,
    `Files (${files.length}): ${files.slice(0, 25).join(", ")}`,
    n.subjects.length ? `Recent commits:\n${n.subjects.slice(0, 5).map((s) => `- ${s}`).join("\n")}` : "",
    neighbours.length ? `Usually changes with: ${neighbours.join(", ")}` : "",
  ].filter(Boolean).join("\n");
}

// Describes busy undescribed units, then units whose code moved since their
// description, as far as the budget reaches. `neighboursOf(key)`: names of
// the units it changes with. `chat`: the model call (a stub in the tests).
export async function describeUnits({ shouldContinue = () => true, neighboursOf = () => [], chat = dispatchChat } = {}) {
  if ((stoppedBy = await describeStop(shouldContinue))) return 0;
  const described = new Map(readAtlasDescriptions().map((d) => [d.key, d]));
  const files = new Map();
  for (const f of readAtlasFiles()) { if (!files.has(f.node)) files.set(f.node, []); files.get(f.node).push(f.path); }
  // A unit the answers left undescribed three times waits for new commits: else the same units go out in every idle
  // window for nothing.
  const failed = new Map(readAtlasDescribeFailures().map((f) => [f.key, f]));
  const givenUp = (n) => failed.get(n.key)?.basis === String(n.commits) && failed.get(n.key).failures >= GIVE_UP_AFTER;
  // Only code the mainline still has: describing deleted units is spend for nothing.
  const nodes = readAtlasNodes().filter((n) => n.commits >= DESCRIBE_MIN_COMMITS && !givenUp(n) && files.has(n.key));
  const fresh = nodes.filter((n) => !described.get(n.key)?.summary).sort((a, b) => b.activation - a.activation);
  const stale = nodes.filter((n) => {
    const d = described.get(n.key);
    return d?.source === "describer" && d.basis && n.commits - Number(d.basis) >= REDESCRIBE_AFTER;
  }).sort((a, b) => b.activation - a.activation);
  let done = 0;
  for (const [i, batch] of chunks([...fresh, ...stale], UNITS_PER_CALL).entries()) {
    if (i && (stoppedBy = await describeStop(shouldContinue))) break;
    try {
      // Units go out by id, not by key: a model shortens and merges long keys ("code:web-app" for
      // "code:web-app/(root) (own files)"), and then no answer matches its unit.
      const answers = await ask("atlas-describe", UNIT_SYSTEM, batch.map((n, i) => unitBrief(`u${i + 1}`, n, files.get(n.key) ?? [], neighboursOf(n.key))).join("\n\n"), chat);
      const byId = new Map(answers.map((a) => [String(a?.id), a]));
      let saved = 0;
      for (const [i, n] of batch.entries()) {
        const a = byId.get(`u${i + 1}`);
        if (!a?.summary) { recordAtlasDescribeFailure(n.key, String(n.commits)); continue; }
        const before = getAtlasDescription(n.key);
        upsertAtlasDescription({
          key: n.key, name: String(a.name ?? n.name).slice(0, 80), kind: n.kind, summary: String(a.summary).slice(0, 400),
          facts: before?.facts ?? [], names: before?.names ?? [], aliases: (Array.isArray(a.aliases) ? a.aliases : []).map(String).slice(0, 6),
          source: "describer", basis: String(n.commits),
        });
        saved++;
      }
      done += saved;
      if (!saved) console.warn(`[atlas] describing saved nothing for ${batch.map((n) => n.key).join(", ")}`);
    } catch (e) {
      // An answer it cannot read counts as a failure for every unit of the batch (a batch whose answer is always broken
      // stops going out); a call that failed answered nothing: the run ends, and the next window tries again — when the
      // model cannot be reached, every further batch would fail the same way.
      if (e.answered) for (const n of batch) recordAtlasDescribeFailure(n.key, String(n.commits));
      console.warn(`[atlas] describing ${batch.length} units from ${batch[0].key} failed: ${e.message}`);
      if (!e.answered) break;
    }
  }
  return done;
}
