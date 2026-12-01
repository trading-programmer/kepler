// Which code a fact is about. Producers tag facts with what they saw
// (memories.entities); the atlas decides what those tags and the text mean
// for the code and keeps the result as links, rebuilt by every run — a link
// that stops being true disappears. Deterministic, no LLM:
//
// - path:  a file or folder path in the text lands on its unit; one that two
//          repos have, or none at its place, lands in the fact's own repos (its
//          repo: tags, "web-app: …") — there also by the end of a longer path
// - name:  a unit's name, the names the analyst or the describer gave it, or
//          an alias; generic infrastructure words alone never count, product
//          names are no unit, and a name that fits more than two nodes is too
//          vague to link anything (such words were the main source of wrong
//          component tags); a fact that
//          names its repos (repo: tags, "web-app: …") links names only to their
//          units, unless the text writes a unit's own name as its code does —
//          and a name its own repos' units share with another repo's is theirs
// - tag:   a producer's service:/pipeline: tag that names exactly one unit,
//          or a code: tag (a merge's units by key)
// - manual: set by the owner, never rebuilt
//
// A synced Claude Code note is linked only when it is about the atlas' repos
// (its project lies in one, or it sits in a cross-repo scope); dossiers
// restate their entity's facts and are not linked.

import { workspaceSetting } from "../../core/workspace.js";
import { repoDirs, repoNames } from "./git.js";

// Words that name a kind of thing, not a thing. A derived alias needs at least
// one word outside this list.
const GENERIC = new Set(`
  service services svc api apis app apps application applications function functions func client clients
  handler handlers controller controllers module modules cluster clusters database databases db storage
  account accounts queue queues topic topics bus config configs configuration settings setting pipeline
  pipelines job jobs stage stages step steps network networks subnet subnets vnet vnets gateway gateways
  firewall key keys vault vaults keyvault redis cache cosmos cosmosdb postgres sql jenkins terraform github
  workflow workflows docker container containers azure azurerm backend frontend core common
  shared main default public private internal external dev qa prod int test tests library libraries lib
  root resource resources group groups monitoring router deployment deployments deploy build builds release
  web webapi repository repositories provider providers variable variables output outputs local locals data
  source sources system systems env environment environments region regions global base new manager
  managers logic model models contract contracts extension extensions endpoint endpoints dns zone zones
  policy policies table tables blob blobs file files script scripts helper helpers util utils tool tools
  image images registry scale set sets node nodes vm vms subscription identity managed secret secrets
  certificate certificates cert certs log logs logging insights inline import imports program startup
  jenkinsfile dockerfile readme tf tfvars yml yaml json and or the of for to in on with via from by
  status health version versions feedback login logout auth session sessions user users audit type types
  src own docs instances shared app
`.trim().split(/\s+/));

// Product names are no unit: "Log Analytics", "Service Fabric" in a fact mean
// the product. As an explicit alias they still count.
const PRODUCTS = new Set(`
  loganalytics servicefabric appconfig appconfiguration applicationinsights appinsights apimanagement apim
  keyvault frontdoor containerapp containerapps containerappdeploy servicebus eventhub eventhubs
  githubrelease githubactions datafactory databricks grafana prometheus kubernetes storageaccount
  sqlserver webapp functionapp appservice auditlog signalr
`.trim().split(/\s+/));

const words = (s) => String(s)
  .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
  .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
  .toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const norm = (ws) => ws.join("");
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Separators between words are optional: "service fabric" matches
// "Service Fabric", "service_fabric" and "ServiceFabric" — but at most two
// characters, or "az login --service-principal" reads as LoginService.
const phrasePattern = (ws) => ws.map(escape).join("[^a-z0-9]{0,2}");

const isToken = (p) => !/[._/\s-]/.test(p.trim());
const camel = (p) => /[a-z][A-Z]/.test(p);

// Aliases a name yields: without Terraform noise (module "x",
// azurerm_type.name, quotes) and without parentheticals, which only describe.
// A single plain word is prose as often as a name ("features", "collector"):
// it counts only as the owner's alias.
// `plainWords: false`: a single token counts only as a long CamelCase
// identifier (an LLM's "Document" never).
export function derivedAliases(name, { plainWords = true } = {}) {
  let base = String(name).replace(/\([^)]*\)/g, " ").replace(/["']/g, " ");
  base = base.replace(/^\s*module[\s.]+/i, "");
  const tf = /^\s*azurerm_([a-z0-9_]+)\.([a-z0-9_]+)/i.exec(base);
  const out = [];
  for (const p of tf ? [tf[1], tf[2]] : [base]) {
    const ws = words(p);
    if (!ws.length) continue;
    const joined = norm(ws);
    if (PRODUCTS.has(joined)) continue;
    const distinctive = ws.some((w) => !GENERIC.has(w));
    if (!plainWords && isToken(p) && !(camel(p) && joined.length >= 10)) continue;
    if (ws.length >= 2 && distinctive && joined.length >= 8) out.push({ norm: joined, pattern: phrasePattern(ws) });
    // An all-generic CamelCase identifier (JobService) is still specific as
    // one token — but not as loose prose ("the job service").
    else if (ws.length >= 2 && /^[A-Za-z][A-Za-z0-9]*[a-z][A-Z][A-Za-z0-9]*$/.test(p.trim()) && joined.length >= 8) out.push({ norm: joined, pattern: escape(joined) });
  }
  return out;
}

// A unit's own name is an identifier, not prose ("Acme.Billing.Invoices /
// PaymentRetry" is two): a part matches only as the code writes it — with the
// separators it has (Ledger/Validator, not "Ledger validator"), a CamelCase part
// as one token (FaultReset, not "fault reset"). A single plain word
// (Document, datetime, and _messages: a folder's "_" made it no token, and
// "messages" in any fact linked it) names too much, and so does a short token.
export function identifierAliases(name) {
  const out = [];
  for (const p of String(name).replace(/\([^)]*\)/g, " ").split(/\s+\/\s+/).map((s) => s.trim()).filter(Boolean)) {
    const ws = words(p);
    const joined = norm(ws);
    if (!ws.length || PRODUCTS.has(joined)) continue;
    if (isToken(p)) {
      if (camel(p) && joined.length >= 10) out.push({ norm: joined, pattern: escape(joined) });
      continue;
    }
    if (ws.length < 2 || joined.length < 8 || !ws.some((w) => !GENERIC.has(w))) continue;
    const seps = [...new Set(p.match(/[._/-]/g))].map((s) => (s === "-" ? "\\-" : s)).join("");
    out.push({ norm: joined, pattern: ws.map(escape).join(`[${seps}]?`) });
  }
  return out;
}

// Hand-set aliases are trusted: acronyms from three letters on.
function explicitAliases(aliases) {
  const out = [];
  for (const a of aliases ?? []) {
    const ws = words(a);
    const joined = norm(ws);
    if (joined.length < 3 || (ws.length === 1 && GENERIC.has(joined))) continue;
    out.push({ norm: joined, pattern: ws.length > 1 ? phrasePattern(ws) : escape(joined) });
  }
  return out;
}

// The names every node goes by, each with its rule: the build system's (as
// identifiers; a shell's or docs unit's name is the atlas' own), the old
// analyst component that became it (the audited rules), the describer's name
// and the labels of analyst components that landed on it as parts (no plain
// single word: "Status (build state)" on a dashboard page would link every
// fact about any status), the owner's name and aliases (trusted). A router's
// route labels name the pages it routes to, not it ("OrderDetail
// (/app/order/:orderId)" on App.tsx). A code unit the atlas no longer has (a
// folder since split into its files) goes by none: its links went nowhere.
const isRoute = (label) => /\(\s*\//.test(label);
export function namesOf({ nodes, descriptions, edits }) {
  const out = new Map();
  const of = (k) => { if (!out.has(k)) out.set(k, { identifiers: [], derived: [], described: [], explicit: [], hidden: false }); return out.get(k); };
  for (const n of nodes) { const e = of(n.key); if (n.kind !== "shell" && n.kind !== "docs") e.identifiers.push(n.name); }
  const gone = (k) => k.startsWith("code:") && !out.has(k);
  for (const d of descriptions) {
    if (gone(d.key)) continue;
    const e = of(d.key);
    // A describer's description keeps the analyst names it replaced (`names`).
    if (d.name && !isRoute(d.name)) (d.source === "describer" ? e.described : e.derived).push(d.name);
    e.described.push(...d.names.filter((n) => !isRoute(n)));
  }
  for (const x of edits) {
    if (gone(x.key)) continue;
    const e = of(x.key);
    if (x.field === "name") e.derived.push(x.value);
    if (x.field === "aliases") e.explicit.push(...x.value);
    if (x.field === "hidden") e.hidden = !!x.value;
  }
  out.repos = new Set(nodes.map((n) => n.repo));
  return out;
}

export function buildMatcher(names) {
  const byNorm = new Map(), patterns = new Map(), asCode = new Map();
  // A repo's name is the repo (a repo: tag), never one of its units.
  const repoNorms = new Set([...(names.repos ?? [])].map((r) => norm(words(r))));
  for (const [key, e] of names) {
    if (e.hidden) continue;
    const identifiers = e.identifiers.flatMap(identifierAliases);
    const aliases = [
      ...identifiers,
      ...e.derived.flatMap((n) => derivedAliases(n)),
      ...e.described.flatMap((n) => derivedAliases(n, { plainWords: false })),
      ...explicitAliases(e.explicit),
    ].filter((a) => !repoNorms.has(a.norm));
    for (const a of aliases) {
      if (!byNorm.has(a.norm)) byNorm.set(a.norm, new Set());
      byNorm.get(a.norm).add(key);
      patterns.set(a.pattern, a.norm);
    }
    // How the code writes the unit's own name: a text that writes it so names the unit, whatever repo it is about.
    for (const a of identifiers) {
      if (!asCode.has(a.norm)) asCode.set(a.norm, new Map());
      asCode.get(a.norm).set(key, [...(asCode.get(a.norm).get(key) ?? []), a.pattern]);
    }
  }
  for (const byKey of asCode.values()) for (const [key, ps] of byKey) byKey.set(key, new RegExp(`^(?:${ps.join("|")})s?$`));
  for (const [n, keys] of byNorm) if (keys.size > 2) byNorm.delete(n);
  // Vague aliases leave the pattern too, or they would swallow a shorter
  // valid one. Longest first so "service fabric cluster" wins over "service fabric".
  const alts = [...patterns].filter(([, n]) => byNorm.has(n)).sort((a, b) => b[1].length - a[1].length).map(([p]) => p);
  // One alternation per first character (every alias begins with a letter or digit of its own), tried only where a
  // word begins: the whole list tried at every position is far too slow over a net of facts. "_" and "-" glue
  // identifiers: container_app_deploy.py inside frontend_container_app_deploy.py is not that file.
  const byFirst = new Map();
  for (const p of alts) (byFirst.get(p[0]) ?? byFirst.set(p[0], []).get(p[0])).push(p);
  const res = new Map([...byFirst].map(([c, ps]) => [c, new RegExp(`(?:${ps.join("|")})s?(?![a-z0-9_])`, "y")]));
  return { res, byNorm, asCode };
}

// The nodes a text names, each with whether the text wrote one of its identifiers as the code does. `own`: the repos
// the text is about (lower case, reposOfFact) — an identifier it writes as the code of one of their units does is that
// unit's, not another repo's twin (a repo and its fork share most file names: a fact about one linked the other's).
export function namesIn(matcher, text, own = null) {
  const found = new Map();
  if (!matcher.res.size || !text) return found;
  const mine = (k) => !!own?.has(repoOfUnit(k)?.toLowerCase());
  for (const m of wordMatches(matcher.res, String(text).toLowerCase())) {
    const whole = m[0].replace(/[^a-z0-9]/g, "");
    const n = matcher.byNorm.has(whole) ? whole : whole.replace(/s$/, "");
    const hits = [...(matcher.byNorm.get(n) ?? [])].map((k) => [k, !!matcher.asCode.get(n)?.get(k)?.test(m[0])]);
    const ownWritten = hits.some(([k, asCode]) => asCode && mine(k));
    for (const [k, asCode] of hits) if (!ownWritten || mine(k) || !repoOfUnit(k)) found.set(k, found.get(k) || asCode);
  }
  return found;
}

export const namedIn = (matcher, text) => [...namesIn(matcher, text).keys()];

// The aliases a lower-cased text writes, left to right: at each word's beginning (not after a letter, a digit, "_" or
// "-") the alternation of its first character; after a match on at its end.
function* wordMatches(res, s) {
  for (let i = 0; i < s.length; i++) {
    if (i > 0 && /[a-z0-9_-]/.test(s[i - 1])) continue;
    const re = res.get(s[i]);
    if (!re) continue;
    re.lastIndex = i;
    const m = re.exec(s);
    if (!m) continue;
    yield m;
    i += m[0].length - 1;
  }
}

// The repo of a code unit (code:<repo>/<path>); null for an outside system, which belongs to none.
export const repoOfUnit = (key) => /^code:([^/]+)\//.exec(key)?.[1] ?? null;

// The repos a fact is about, lower case: its repo: tags, and the atlas repo its text opens with ("web-app: …", as the
// facts written about one repo do).
export function reposOfFact(fact, repos) {
  const out = new Set((fact.entities ?? []).filter((t) => t.startsWith("repo:")).map((t) => t.slice("repo:".length).toLowerCase()));
  const lead = /^\s*([\w.-]+):\s/.exec(fact.content ?? "")?.[1].toLowerCase();
  if (lead && repoNames(repos).some((r) => r.toLowerCase() === lead)) out.add(lead);
  return out;
}

// Paths → units: every file at the mainline, and every folder whose files all
// lie in one unit. A path in a text is repo-relative, or absolute with the
// repo's folder in it. `ends`: endsOf's, per repo as it is asked for.
export function buildPathIndex(files) {
  const byRepo = new Map(), dirs = new Map(), repos = new Set(), units = new Set();
  for (const { repo, path, node } of files) {
    repos.add(repo);
    units.add(node);
    if (!byRepo.has(repo)) byRepo.set(repo, new Map());
    byRepo.get(repo).set(path, node);
    for (let i = path.lastIndexOf("/"); i > 0; i = path.lastIndexOf("/", i - 1)) {
      const k = `${repo}\0${path.slice(0, i)}`;
      if (!dirs.has(k)) dirs.set(k, node);
      else if (dirs.get(k) !== node) dirs.set(k, null);
    }
  }
  return { byRepo, dirs, repos, units, ends: new Map() };
}

// A repo's files and one-unit folders by their last segment (lower case) → [path in lower case, unit]: for a path a
// text writes without its leading folders.
function endsOf(index, repo) {
  if (index.ends.has(repo)) return index.ends.get(repo);
  const ends = new Map();
  const add = (path, node) => {
    const lower = path.toLowerCase(), last = lower.slice(lower.lastIndexOf("/") + 1);
    (ends.get(last) ?? ends.set(last, []).get(last)).push([lower, node]);
  };
  for (const [path, node] of index.byRepo.get(repo) ?? []) add(path, node);
  for (const [k, node] of index.dirs) if (node && k.startsWith(`${repo}\0`)) add(k.slice(repo.length + 1), node);
  index.ends.set(repo, ends);
  return ends;
}

const PATH = /(?:[A-Za-z]:)?[\w.@-]*(?:[\\/][\w.@-]+)+/g;

// A path as the index holds them, and the repo it names by its folder (an absolute path, "web-app/src/…"), if any.
function located(index, raw) {
  const p = raw.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
  const parts = p.split("/");
  const at = parts.findIndex((s) => index.repos.has(s));
  return at >= 0 ? { repo: parts[at], p: parts.slice(at + 1).join("/") } : { repo: null, p };
}

// The nearest folder above a path that is a unit of `repo`: where a file the mainline doesn't have yet lands.
function unitAbove(index, repo, p) {
  for (let i = p.lastIndexOf("/"); i > 0; i = p.lastIndexOf("/", i - 1)) {
    const unit = `code:${repo}/${p.slice(0, i)}`;
    if (index.units.has(unit)) return unit;
  }
  return null;
}

const one = (set) => (set.size === 1 ? [...set][0] : null);

// The unit of a path, repo given or found in the path; null when it names
// none. A path the mainline doesn't have yet (a new file) lands on the
// nearest folder above it that is a unit — with the repo known.
export function unitOfPath(index, raw, repo = null) {
  const at = located(index, raw);
  const p = at.p;
  repo = at.repo ?? repo;
  const candidates = repo ? [repo] : [...index.repos];
  const hits = new Set();
  for (const r of candidates) {
    const node = index.byRepo.get(r)?.get(p) ?? index.dirs.get(`${r}\0${p}`);
    if (node) hits.add(node);
  }
  if (hits.size === 1) return [...hits][0];
  if (hits.size || !repo) return null;
  return unitAbove(index, repo, p);
}

// The unit of a path in a fact about `own` repos (the index's spelling; none: unitOfPath's). A path whose folder names
// its repo is that repo's. One an own repo has at its place (a file or a folder) is theirs, though another repo has it
// too: a repo and its fork share hundreds, and a fact about one linked none of them. Else the atlas's, when one repo has
// it. Else, in the own repos: a file not there yet that starts at a folder of a repo's root (a name with an extension:
// "git/Teams/Jenkins" is prose) lands on the unit above it; a path that starts deeper, by the end of a longer path
// (atlas/links.js for assistant/atlas/links.js). Each only when it is one unit. One that begins with "/" is a route.
function unitInFact(index, raw, own) {
  const at = located(index, raw);
  if (at.repo || !own.length) return unitOfPath(index, raw);
  const { p } = at;
  const has = own.filter((r) => index.byRepo.get(r)?.has(p) || index.dirs.has(`${r}\0${p}`));
  if (has.length) return one(new Set(has.map((r) => unitOfPath(index, p, r)).filter(Boolean)));
  const anywhere = unitOfPath(index, raw);
  if (anywhere) return anywhere;
  const first = p.slice(0, p.indexOf("/"));
  const rooted = own.filter((r) => index.dirs.has(`${r}\0${first}`));
  if (rooted.length) return /\.\w+$/.test(p) ? one(new Set(rooted.map((r) => unitAbove(index, r, p)).filter(Boolean))) : null;
  const lower = p.toLowerCase(), end = `/${lower}`;
  const ending = new Set();
  for (const r of own) for (const [path, node] of endsOf(index, r).get(lower.slice(lower.lastIndexOf("/") + 1)) ?? []) if (path.endsWith(end)) ending.add(node);
  return one(ending);
}

// The units the paths in a text land on. `own`: the repos the text is about (lower case, reposOfFact).
export function pathsIn(index, text, own = null) {
  const found = new Set();
  const ownRepos = own?.size ? [...index.repos].filter((r) => own.has(r.toLowerCase())) : [];
  for (const m of String(text ?? "").matchAll(PATH)) {
    if (m[0].split(/[\\/]/).filter(Boolean).length < 2) continue;
    const node = unitInFact(index, m[0], ownRepos);
    if (node) found.add(node);
  }
  return [...found];
}

// A synced note is about the atlas when its project lies in one of the
// atlas' repos or is the folder a group of them lies under ({ root, repos }),
// or when it sits in a scope workspace.atlasNoteScopes names: a scope by name,
// or "*" for every one that is no project's — the notes kept across repos
// (global, and each ~/.claude/memory/<name>/ folder memorySync reads). That is
// the default: those folders are named by their owner ("work", "private"), and
// memorySync's scopes already decide which of them come in. Project scopes are
// Claude Code's path slugs: every character outside [A-Za-z0-9] becomes "-".
export const ATLAS_NOTE_SCOPES = ["*"];
const pathSlug = (p) => p.replace(/[\\/]+$/, "").replace(/[^A-Za-z0-9]/g, "-").toLowerCase();
export function isAtlasNote(scope, repos, root) {
  const s = String(scope ?? "").toLowerCase();
  const named = workspaceSetting("atlasNoteScopes", ATLAS_NOTE_SCOPES).map((x) => String(x).toLowerCase());
  if (named.includes(s)) return true;
  if (!s.startsWith("project:")) return named.includes("*");
  const project = s.slice("project:".length);
  if (repos.some((e) => typeof e?.root === "string" && pathSlug(e.root) === project)) return true;
  return [...repoDirs(root, repos).values()].some((dir) => { const slug = pathSlug(dir); return project === slug || project.startsWith(`${slug}-`); });
}

// The units a code: tag stands for: its own, or, when the atlas cut its code anew since, the unit its file went into
// or the units its folder was split into — up to three; more would be a guess (a folder split into dozens of file
// units: its three busiest would stand for every merge that touched the folder).
function unitsOfTag(key, nodes, paths) {
  if (nodes.has(key)) return [key];
  const m = /^code:([^/]+)\/(.+?)(?: \([^)]*\))?$/.exec(key);
  if (!m) return [];
  const [, repo, path] = m;
  const file = paths.byRepo.get(repo)?.get(path);
  if (file) return [file];
  const under = [...nodes.values()].filter((n) => n.repo === repo && n.path.startsWith(`${path}/`)).map((n) => n.key);
  return under.length <= 3 ? under : [];
}

// The units a ticket's commits changed most, up to TICKET_UNITS: a ticket-tagged fact (an issue tracker story's) lands
// where its code is. From the atlas's changes ({ entity, node, weight }, any order).
const TICKET_UNITS = 3;
export function ticketUnitsOf(changed) {
  const by = new Map();
  for (const c of changed) {
    if (!c.entity.startsWith("ticket:")) continue;
    if (!by.has(c.entity)) by.set(c.entity, []);
    by.get(c.entity).push(c);
  }
  return new Map([...by].map(([t, cs]) => [t, cs.sort((a, b) => b.weight - a.weight).slice(0, TICKET_UNITS).map((c) => c.node)]));
}

// The links of one fact: [{ node, how }]. ticketUnits: ticketUnitsOf the atlas's changes.
export function linksOf(fact, { matcher, paths, nodes, repos, root, ticketUnits = new Map() }) {
  if (fact.source === "dossier") return [];
  if (fact.source === "claude-code" && !isAtlasNote(fact.scope, repos, root)) return [];
  const out = new Map();
  // A fact about its repos names their code: a name lands on a unit elsewhere only as the code writes it (else
  // "storage integration tests" in one repo's facts would link another repo's integration tests).
  const own = reposOfFact(fact, repos);
  const ours = (node, asCode) => asCode || !own.size || !repoOfUnit(node) || own.has(repoOfUnit(node).toLowerCase());
  for (const node of pathsIn(paths, fact.content, own)) out.set(node, "path");
  for (const [node, asCode] of namesIn(matcher, fact.content, own)) if (!out.has(node) && ours(node, asCode)) out.set(node, "name");
  for (const tag of fact.entities ?? []) {
    if (tag.startsWith("code:")) {
      for (const node of unitsOfTag(tag, nodes, paths)) if (!out.has(node)) out.set(node, "tag");
      continue;
    }
    if (tag.startsWith("ticket:")) {
      for (const node of ticketUnits.get(tag) ?? []) if (nodes.has(node) && !out.has(node)) out.set(node, "ticket");
      continue;
    }
    const m = /^(service|pipeline):(.+)$/.exec(tag);
    if (!m) continue;
    const hit = [...namesIn(matcher, m[2], own)].filter(([node, asCode]) => ours(node, asCode));
    if (hit.length === 1 && !out.has(hit[0][0])) out.set(hit[0][0], "tag");
  }
  return [...out].map(([node, how]) => ({ fact: fact.id, node, how }));
}

// Links for every active fact. `nodes`, `files`: the graph a run builds, in its worker; the descriptions and the owner's
// edits name units too. The loop gets its turn after every SLICE_MS of linking: on the main thread (a relink after an
// edit) a fixed batch of facts could hold it for seconds on a big graph; a run links in its worker.
const breathe = () => new Promise((resolve) => setImmediate(resolve));
const SLICE_MS = 50;
export async function linkAll({ repos, root, facts, nodes, files, descriptions, edits, changed = [] }) {
  const ctx = { matcher: buildMatcher(namesOf({ nodes, descriptions, edits })), paths: buildPathIndex(files), nodes: new Map(nodes.map((n) => [n.key, n])), repos, root, ticketUnits: ticketUnitsOf(changed) };
  const links = [];
  let since = Date.now();
  for (const f of facts) {
    links.push(...linksOf(f, ctx));
    if (Date.now() - since >= SLICE_MS) { await breathe(); since = Date.now(); }
  }
  return links;
}
