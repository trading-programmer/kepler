// The atlas's partner rule: what
// usually changes along with a set of units — B in at least `share` of A's changes and in at least
// `support` of them — and its backtest: replayed week by week on the changes of the history,
// learned only from what came before each month, did the partners it names really change?
//
// The two sides are measured apart, since they change differently: in the change's own repo a
// partner changes after it (the same PR's later commits, the fix a week on); in another repo it
// changes alongside, the same person in the same day or so, or under the same ticket — only 4 of
// 137 named partners across repos changed after with a ticket, 38 alongside by the same author.
// The thresholds come from such a replay over half a year of changes (the weekly backtest keeps
// measuring them, atlas:backtest.partners): here ≥ 30 % and 12 times named a partner that really
// changed in about half the cases, against a base rate of a few percent for any other unit of the
// repo — the support, not the share, is what makes it right; elsewhere ≥ 20 % and 3 times did as
// well against a far lower base rate.

import { learn } from "./learn.js";

export const LEAD_KINDS = new Set(["unit", "file", "folder"]); // docs and a repo's root files say nothing about a change
export const PARTNER_RULES = { here: { share: 0.3, support: 12 }, elsewhere: { share: 0.2, support: 3 } };
export const FOLLOW_DAYS = 14;
export const PARTNERS_PER_SIDE = 3; // this many are named in the change's repo and as many elsewhere
const DAY = 86_400_000;
const CHANGE_GAP = DAY;             // one author's commits in one repo no more than a day apart: one change,
const CHANGE_SPAN = 2 * DAY;        // at most two days long (someone committing every day makes no chain of weeks)

// Each unit outside `keys` with the largest P(B|A) over A in `keys`, strongest first:
// [{ key, of, share, support }]. cond: node → [[P(B|A), B, support]].
export function partnersOf(keys, cond, kindOf) {
  const query = new Set(keys), best = new Map();
  for (const a of query) for (const [p, b, support] of cond.get(a) ?? []) {
    if (query.has(b) || !LEAD_KINDS.has(kindOf(b))) continue;
    if (!(best.get(b)?.share >= p)) best.set(b, { key: b, of: a, share: p, support });
  }
  return [...best.values()].sort((x, y) => y.share - x.share);
}

export const isStrong = (x, rule) => x.share >= rule.share && x.support >= rule.support;

// The strong ones of `partners` (partnersOf), PARTNERS_PER_SIDE each: here, in `repo`, and elsewhere.
export function strongPartners(partners, repo, repoOf, rules = PARTNER_RULES) {
  const here = partners.filter((x) => repoOf(x.key) === repo && isStrong(x, rules.here)).slice(0, PARTNERS_PER_SIDE);
  const elsewhere = partners.filter((x) => repoOf(x.key) !== repo && isStrong(x, rules.elsewhere)).slice(0, PARTNERS_PER_SIDE);
  return { here, elsewhere };
}

// P(B|A) with its support for every pair a run learned: node → [[P, neighbour, support]], strongest first.
export function conditionalWithSupport({ act, together, support }) {
  const cond = new Map();
  const push = (a, v) => { if (!cond.has(a)) cond.set(a, []); cond.get(a).push(v); };
  for (const [p, t] of together) {
    const [a, b] = p.split("|");
    push(a, [t / act.get(a), b, support.get(p)]);
    push(b, [t / act.get(b), a, support.get(p)]);
  }
  for (const l of cond.values()) l.sort((x, y) => y[0] - x[0]);
  return cond;
}

// The mainline's commits with the units they hit, oldest first: [{ at, repo, author, nodes, tickets }].
export function timeline(world) {
  const out = [];
  for (const c of world.commits) {
    const nodes = world.hits(c);
    if (nodes) out.push({ at: Date.parse(c.date), repo: c.repo, author: c.author, nodes, tickets: c.tickets });
  }
  return out.sort((a, b) => a.at - b.at);
}

// What a pull request was, as near as a history without merge commits tells: one author's commits in
// one repo no more than a day apart, within two days. [{ repo, author, start, end, nodes, tickets }]
// of those begun in [since, until).
export function changes(line, since, until) {
  const from = Date.parse(`${since}T00:00:00Z`), to = Date.parse(`${until}T00:00:00Z`);
  const open = new Map(), out = [];
  for (const c of line) {
    const k = `${c.repo}\0${c.author}`;
    let ch = open.get(k);
    if (ch && (c.at - ch.end > CHANGE_GAP || c.at - ch.start > CHANGE_SPAN)) { out.push(ch); open.delete(k); ch = null; }
    if (!ch) {
      if (c.at < from || c.at >= to) continue;
      ch = { repo: c.repo, author: c.author, start: c.at, end: c.at, nodes: new Set(), tickets: new Set() };
      open.set(k, ch);
    }
    ch.end = c.at;
    for (const n of c.nodes) ch.nodes.add(n);
    for (const t of c.tickets) ch.tickets.add(t);
  }
  return [...out, ...open.values()];
}

// The first index of `line` with a commit after `at`.
function after(line, at) {
  let lo = 0, hi = line.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (line[mid].at <= at) lo = mid + 1; else hi = mid; }
  return lo;
}

// What changed with a change and belongs to it, its own units left out. here: in its repo, the commits
// within FOLLOW_DAYS after it that touch one of its units or carry one of its tickets. elsewhere: in
// other repos, its author's commits from a day before it to a day after, and the commits carrying
// one of its tickets from a day before it to FOLLOW_DAYS after.
function followUps(line, ch) {
  const here = new Set(), elsewhere = new Set();
  for (let i = after(line, ch.start - DAY - 1); i < line.length && line[i].at <= ch.end + FOLLOW_DAYS * DAY; i++) {
    const c = line[i];
    const ticket = c.tickets.some((t) => ch.tickets.has(t));
    if (c.repo === ch.repo) {
      if (c.at > ch.end && (ticket || [...c.nodes].some((n) => ch.nodes.has(n)))) for (const n of c.nodes) if (!ch.nodes.has(n)) here.add(n);
    } else if (ticket || (c.author === ch.author && c.at <= ch.end + DAY)) for (const n of c.nodes) elsewhere.add(n);
  }
  return { here, elsewhere };
}

// Rules replayed on the changes begun in [since, until), learned from `units`/`sits` (the history
// before `since`): per rule how many changes it spoke up for, how many partners it named on each
// side and how many of them changed with the change (followUps). base: how likely any other unit
// changed so, on each side — the chance a named partner beats. A change whose window reaches past
// `now` is left out: its follow-ups aren't all there yet.
export function evaluatePartners(world, { units, sits, learnSince, since, until, now, line = timeline(world), rules = [PARTNER_RULES] }) {
  const L = learn(world, learnSince, since, { units, sits });
  const cond = conditionalWithSupport(L);
  const kindOf = (k) => world.units.get(k)?.kind;
  const repoOf = (k) => world.units.get(k)?.repo;
  const known = new Map();
  let total = 0;
  for (const k of L.act.keys()) if (LEAD_KINDS.has(kindOf(k))) { known.set(repoOf(k), (known.get(repoOf(k)) ?? 0) + 1); total++; }
  const side = () => ({ named: 0, changed: 0, base: 0 });
  const out = rules.map((rules) => ({ rules, changes: 0, spoke: 0, here: side(), elsewhere: side() }));
  for (const ch of changes(line, since, until)) {
    if (ch.end + FOLLOW_DAYS * DAY > now) continue;
    const keys = [...ch.nodes].filter((n) => L.act.has(n));
    if (!keys.length) continue;
    const changed = followUps(line, ch);
    const partners = partnersOf(keys, cond, kindOf);
    const lead = (n) => L.act.has(n) && LEAD_KINDS.has(kindOf(n));
    const hereOthers = (known.get(ch.repo) ?? 0) - keys.length, elseOthers = total - (known.get(ch.repo) ?? 0);
    const base = {
      here: hereOthers > 0 ? [...changed.here].filter(lead).length / hereOthers : 0,
      elsewhere: elseOthers > 0 ? [...changed.elsewhere].filter(lead).length / elseOthers : 0,
    };
    rules.forEach((r, i) => {
      const o = out[i], named = strongPartners(partners, ch.repo, repoOf, r);
      o.changes++;
      if (named.here.length || named.elsewhere.length) o.spoke++;
      for (const s of ["here", "elsewhere"]) {
        o[s].named += named[s].length;
        o[s].changed += named[s].filter((x) => changed[s].has(x.key)).length;
        o[s].base += base[s];
      }
    });
  }
  return out;
}

// The months' results as one: counts summed; per side the precision (named that changed) and the base rate.
export function sumPartners(months) {
  return months[0].map((first, i) => {
    const all = months.map((m) => m[i]);
    const sum = (f) => all.reduce((a, x) => a + f(x), 0);
    const changes = sum((x) => x.changes);
    const side = (s) => {
      const named = sum((x) => x[s].named), changed = sum((x) => x[s].changed);
      return { named, changed, precision: named ? +(changed / named).toFixed(3) : null, base: changes ? +(sum((x) => x[s].base) / changes).toFixed(4) : null };
    };
    return { rules: first.rules, changes, spoke: sum((x) => x.spoke), here: side("here"), elsewhere: side("elsewhere") };
  });
}
