// "Fire together, wire together" — what the atlas learns from the history.
//
// Triggers are units of work: the commits of one ticket — across repos, within
// TICKET_WINDOW days of its first commit — form one trigger; a commit without a
// ticket is a trigger of its own. A trigger hitting k units adds 1/(k-1) to the
// co-activation of each pair, 1 to how often each pair changed together and 1 to
// the activation of each unit, decayed by the trigger's age (half-life).
// Triggers hitting more than MAX_NODES units are epics or sweeps and are left out.
//
// The clustering weight of an edge is its co-activation normalised by both ends'
// activation (cosine), so a unit everything touches doesn't swallow its
// neighbours; the 1/(k-1) keeps a big trigger from outweighing the small ones
// (Beyer & Noack 2005). Predicting reads the plain count: P(B|A), how often B
// changed with A over how often A changed, is the confidence of an association
// rule (Moonen et al. 2016). Pairs seen in fewer than MIN_SUPPORT triggers are
// noise to the clusters.
//
// Sittings tie repos together where no ticket does: one author's commits no more
// than SESSION_GAP minutes apart that touch two repos or more. A sitting adds
// co-activation only across repos, and none between commits sharing a ticket.
//
// The constants were backtested month by month (backtest.js).

export const TICKET_WINDOW = 90;
export const MAX_NODES = 80;
export const MIN_SUPPORT = 2;
export const SESSION_GAP = 60;
export const SESSION_WEIGHT = 0.5;
export const HALF_LIFE = 60;
export const WEIGHTS = [1.0, 0.25];
// A prefix is a ticket project when it occurs with at least this many distinct
// numbers in the whole history; UTF-8 or SHA-256 are ticket-shaped but come with one or two.
export const TICKET_PROJECT_MIN_NUMBERS = 5;

export const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const day = (iso) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / 86_400_000;
const add = (m, k, v) => m.set(k, (m.get(k) ?? 0) + v);

export function ticketProjects(commits) {
  const numbers = new Map();
  for (const c of commits) {
    for (const t of c.tickets) {
      const i = t.lastIndexOf("-");
      if (!numbers.has(t.slice(0, i))) numbers.set(t.slice(0, i), new Set());
      numbers.get(t.slice(0, i)).add(t.slice(i + 1));
    }
  }
  return new Set([...numbers].filter(([, n]) => n.size >= TICKET_PROJECT_MIN_NUMBERS).map(([p]) => p));
}

const projectOf = (t) => t.slice(0, t.lastIndexOf("-"));

// { date, nodes, tickets, repos, authors } per unit of work in [since, until).
export function unitsOfWork(world, since, until, projects = ticketProjects(world.commits)) {
  const open = new Map(), done = [];
  const ordered = [...world.commits].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  for (const c of ordered) {
    const d = c.date.slice(0, 10);
    if (!(since <= d && d < until)) continue;
    const nodes = world.hits(c);
    if (!nodes) continue;
    const keys = c.tickets.filter((t) => projects.has(projectOf(t)));
    if (!keys.length) {
      done.push({ date: d, nodes: new Set(nodes), tickets: [], repos: new Set([c.repo]), authors: new Set([c.author]) });
      continue;
    }
    for (const t of keys) {
      let item = open.get(t);
      if (item && day(c.date) - day(item.date) > TICKET_WINDOW) { done.push(item); open.delete(t); item = null; }
      if (!item) { item = { date: d, nodes: new Set(), tickets: [t], repos: new Set(), authors: new Set() }; open.set(t, item); }
      for (const n of nodes) item.nodes.add(n);
      item.repos.add(c.repo);
      item.authors.add(c.author);
    }
  }
  return [...done, ...open.values()];
}

// One author's sittings across repos in [since, until): { date, parts:
// [{ repo, tickets, nodes }] per commit, nodes, repos }.
export function sittings(world, since, until, projects = ticketProjects(world.commits)) {
  const byAuthor = new Map();
  for (const c of world.commits) {
    const d = c.date.slice(0, 10);
    if (!(since <= d && d < until)) continue;
    const nodes = world.hits(c);
    if (!nodes) continue;
    if (!byAuthor.has(c.author)) byAuthor.set(c.author, []);
    byAuthor.get(c.author).push({ at: Date.parse(c.date), date: d, part: { repo: c.repo, tickets: new Set(c.tickets.filter((t) => projects.has(projectOf(t)))), nodes } });
  }
  const out = [];
  for (const commits of byAuthor.values()) {
    commits.sort((a, b) => a.at - b.at);
    let run = [commits[0]];
    for (const commit of [...commits.slice(1), null]) {
      if (commit === null || (commit.at - run[run.length - 1].at) / 1000 > SESSION_GAP * 60) {
        const parts = run.map((r) => r.part);
        const repos = new Set(parts.map((p) => p.repo));
        if (repos.size >= 2) out.push({ date: run[0].date, parts, nodes: new Set(parts.flatMap((p) => [...p.nodes])), repos });
        run = [];
      }
      if (commit !== null) run.push(commit);
    }
  }
  return out;
}

// Unit pairs across repos that no shared ticket already ties.
export function sittingPairs(sitting) {
  const pairs = new Set();
  const { parts } = sitting;
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j < parts.length; j++) {
      const p = parts[i], q = parts[j];
      if (p.repo === q.repo || [...p.tickets].some((t) => q.tickets.has(t))) continue;
      for (const a of p.nodes) for (const b of q.nodes) if (a !== b) pairs.add(pairKey(a, b));
    }
  }
  return pairs;
}

// What the triggers in [since, until) taught, decayed towards `until`.
export function learn(world, since, until, { halfLife = HALF_LIFE, sessionWeight = SESSION_WEIGHT, units, sits } = {}) {
  const end = day(until);
  const act = new Map(), coact = new Map(), together = new Map(), support = new Map();
  const stats = { triggers: 0, cross_repo: 0, too_big: 0, sessions: 0 };
  for (const t of units ?? unitsOfWork(world, since, until)) {
    const k = t.nodes.size;
    if (k > MAX_NODES) { stats.too_big++; continue; }
    stats.triggers++;
    stats.cross_repo += t.repos.size > 1 ? 1 : 0;
    const w = 0.5 ** ((end - day(t.date)) / halfLife);
    for (const n of t.nodes) add(act, n, w);
    const nodes = [...t.nodes].sort();
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const p = `${nodes[i]}|${nodes[j]}`;
        add(coact, p, w / (k - 1));
        add(together, p, w);
        add(support, p, 1);
      }
    }
  }
  if (sessionWeight) {
    for (const s of sits ?? sittings(world, since, until)) {
      const k = s.nodes.size;
      if (k > MAX_NODES) continue;
      stats.sessions++;
      const w = sessionWeight * 0.5 ** ((end - day(s.date)) / halfLife);
      for (const p of sittingPairs(s)) {
        add(coact, p, w / (k - 1));
        add(together, p, w);
        add(support, p, 1);
      }
    }
  }
  const learned = new Map();
  for (const [p, c] of coact) {
    if (support.get(p) < MIN_SUPPORT) continue;
    const [a, b] = p.split("|");
    learned.set(p, c / Math.sqrt(act.get(a) * act.get(b)));
  }
  return { act, coact, together, support, learned, stats };
}

// The edge weights: `dynamic * learned + static * anatomy`.
export function edges(learned, anatomy, [dynamic, stat] = WEIGHTS) {
  const out = new Map();
  for (const [p, w] of learned) add(out, p, dynamic * w);
  for (const [p, w] of anatomy) add(out, p, stat * w);
  for (const [p, w] of out) if (!(w > 0)) out.delete(p);
  return out;
}

// node → [[P(other changes | node changes), other]], strongest first; `order`
// (key → sort string) breaks ties, the later one first.
export function conditional(act, together, order = (k) => k) {
  return adjacency(together, (c, a) => c / act.get(a), order);
}

// Symmetric pair weights → node → [[weight, neighbour]], strongest first.
export function adjacency(pairs, weight = (w) => w, order = (k) => k) {
  const adj = new Map();
  const push = (a, v) => { if (!adj.has(a)) adj.set(a, []); adj.get(a).push(v); };
  for (const [p, w] of pairs) {
    const [a, b] = p.split("|");
    push(a, [weight(w, a), b]);
    push(b, [weight(w, b), a]);
  }
  for (const list of adj.values()) {
    for (const v of list) v.push(order(v[1]));
    list.sort((x, y) => y[0] - x[0] || (y[2] < x[2] ? -1 : y[2] > x[2] ? 1 : 0));
    for (const v of list) v.pop();
  }
  return adj;
}
