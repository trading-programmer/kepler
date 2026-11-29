import fs from "fs";
import path from "path";
import { readRecentEvents } from "./gitActivity.js";
import { ownerName, isOwner } from "../core/identity.js";

// Optional, written by the owner: { "identities": { "<Canonical Name>": { "emails": [...], "names": [...] } },
// "_bots": ["<bot e-mail>", ...] } — groups a person's commit spellings, drops bots.
const ALIAS_FILE = path.resolve("data", "author_aliases.json");
const OWNER_REPO_LOOKBACK_HOURS = 14 * 24;

function loadAliasFile() {
  if (!fs.existsSync(ALIAS_FILE)) return { aliases: {}, _bots: [] };
  try {
    return JSON.parse(fs.readFileSync(ALIAS_FILE, "utf-8"));
  } catch (e) {
    console.warn("[identityResolver] alias file parse error:", e.message);
    return { aliases: {}, _bots: [] };
  }
}

// Build a fresh resolver on each call — the alias file is small (< 1KB) and
// hot-edits should take effect without server restart.
export function createIdentityResolver() {
  const cfg = loadAliasFile();
  const emailToCanonical = new Map();
  const nameToCanonical = new Map();
  for (const [canonical, entry] of Object.entries(cfg.identities ?? {})) {
    for (const email of entry.emails ?? []) {
      emailToCanonical.set(String(email).toLowerCase(), canonical);
    }
    for (const name of entry.names ?? []) {
      nameToCanonical.set(String(name), canonical);
    }
  }
  const botEmails = new Set((cfg._bots ?? []).map(s => String(s).toLowerCase()));

  // Resolve a single (name, email) pair to a canonical group key + display name.
  // Precedence: any identity hit (email or name) collapses the row into the
  // canonical group. The two maps share the same `alias:<canonical>` key
  // namespace so email-matched and name-matched rows for the same person
  // merge into one bucket. Falls back to email or raw name when no alias hits.
  return function resolve({ author, authorEmail }) {
    const emailLc = (authorEmail || "").toLowerCase();
    if (emailLc && botEmails.has(emailLc)) {
      return { isBot: true, key: null, displayName: null };
    }
    if (emailLc && emailToCanonical.has(emailLc)) {
      const canonical = emailToCanonical.get(emailLc);
      return { isBot: false, key: `alias:${canonical}`, displayName: canonical };
    }
    if (author && nameToCanonical.has(author)) {
      const canonical = nameToCanonical.get(author);
      return { isBot: false, key: `alias:${canonical}`, displayName: canonical };
    }
    if (emailLc) {
      return { isBot: false, key: `email:${emailLc}`, displayName: author || emailLc };
    }
    const fallback = (author || "unknown").trim();
    return { isBot: false, key: `name:${fallback}`, displayName: fallback };
  };
}

// A commit's author is the owner: the alias file maps the author to the owner's name, or the identity's own name and
// aliases (core/identity.js isOwner: other spellings, logins, e-mail addresses) name the author or the e-mail.
function ownerAuthored(resolve, author, authorEmail) {
  const ident = resolve({ author, authorEmail });
  if (ident.isBot) return false;
  return ident.key === `alias:${ownerName()}` || isOwner(author) || isOwner(authorEmail);
}

// Resolve the set of repo basenames the owner is "responsible for" — repos the owner
// committed to in the last ~14d, unioned with explicit `extraRepos` (e.g. a
// repo the owner doesn't commit to but still cares about CI failures in).
export function getOwnerRepoScope({ extraRepos = [] } = {}) {
  const recentEvents = readRecentEvents({ hours: OWNER_REPO_LOOKBACK_HOURS, limit: 1000 });
  const resolve = createIdentityResolver();
  const repos = new Set();
  for (const ev of recentEvents) {
    if (!ownerAuthored(resolve, ev.author, ev.author_email)) continue;
    if (!ev.repo) continue;
    const basename = String(ev.repo).split(/[\\/]/).pop().toLowerCase();
    if (basename) repos.add(basename);
  }
  for (const r of extraRepos) {
    const basename = String(r || "").split(/[\\/]/).pop().toLowerCase();
    if (basename) repos.add(basename);
  }
  return repos;
}

// Filter Jenkins analyses down to pipelines that touch a repo in the owner's scope.
// `minRepeats` drops pipelines that only failed once or twice in the lookback
// window — single hiccups aren't worth surfacing. `severity=critical` analyses
// always pass through regardless of repeat count (real outages).
export function filterJenkinsToOwnerRepos(analyses, { extraRepos = [], minRepeats = 1 } = {}) {
  if (!analyses.length) return analyses;
  const scope = getOwnerRepoScope({ extraRepos });
  if (!scope.size) return [];
  const inScope = analyses.filter(a => {
    const haystack = `${a.folder ?? ""} ${a.jobName ?? ""}`.toLowerCase();
    for (const repo of scope) {
      if (haystack.includes(repo)) return true;
    }
    return false;
  });
  if (minRepeats <= 1) return inScope;
  const counts = new Map();
  for (const a of inScope) {
    const key = `${a.folder}/${a.jobName}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return inScope.filter(a => {
    const key = `${a.folder}/${a.jobName}`;
    if ((counts.get(key) ?? 0) >= minRepeats) return true;
    return String(a.severity ?? "").toLowerCase() === "critical";
  });
}

export function isOwnerCommit(ev) {
  return ownerAuthored(createIdentityResolver(), ev.author, ev.author_email ?? ev.authorEmail);
}
