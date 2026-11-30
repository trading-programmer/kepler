// The hard filters a lesson passes before it leaves the machine — after the model generalised it, never instead of it.
// Pure: what to look for comes in (the people, the repositories, the words never to share); a single hit refuses the
// lesson, with every reason found. Strict on purpose: a lesson refused costs nothing, one let through is public for good.
// Two circles: public (every filter) and the team (the owner's own team relay: project names, repositories, tickets and
// links may stay — secrets, e-mail addresses, people and home folders never).

// Secrets, in the shapes the common scanners know (gitleaks' rules in spirit): keys and tokens by their prefixes,
// private keys, JWTs, connection strings, assignments of a password or a secret.
const SECRETS = [
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/, "a GitHub token"],
  [/\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}\b/, "an API key"],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/, "an AWS key"],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/, "a Google key"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/, "a Slack token"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "a private key"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/, "a JWT"],
  [/\b(?:AccountKey|SharedAccessKey|Password|Pwd)\s*=\s*[^;\s]{6,}/i, "a connection string's secret"],
  [/[?&]sig=[A-Za-z0-9%/+=]{20,}/, "a SAS signature"],
  [/\b(?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*["']?[^\s"']{6,}/i, "an assigned secret"],
  [/\b[A-Fa-f0-9]{40,}\b/, "a long hex string (a key or a hash)"],
];
// What points at a place, a machine or a person.
const PLACES = [
  [/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/, "an e-mail address"],
  [/\b(?:https?|ftp|wss?|ssh|git):\/\/\S+/i, "a URL"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/, "an IP address"],
  [/\b(?:[A-Fa-f0-9]{1,4}:){4,7}[A-Fa-f0-9]{1,4}\b/, "an IPv6 address"],
  [/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|dev|app|cloud|de|eu|uk|co|ch|at|fr|nl|it|es|se|pl|internal|local|lan|corp|intra|azurewebsites\.net|windows\.net)\b/i, "a host name"],
  [/(?:^|[\s"'(])[A-Za-z]:\\[^\s"')]*|\\\\[\w.-]+\\[^\s"')]+/, "a Windows path"],
  [/(?:^|[\s"'(])\/(?:home|Users|root|var\/www|srv|opt\/\w+)\/[^\s"')]+/, "a home or server path"],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i, "a GUID"],
];
// What points at a person even inside the team: an address, a user's home folder (its name is the user's).
const PERSONAL = [
  [/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/, "an e-mail address"],
  [/(?:[A-Za-z]:\\Users\\|\/(?:home|Users)\/)[^\s\\/"')]+/i, "a user's home folder"],
];
// A ticket id ("PROJ-1234") — but not the public names in that shape an engineering lesson says (UTF-8, SHA-256, RFC 7231
// as RFC-7231, a CVE).
const TICKET = /\b([A-Z][A-Z0-9]{1,9})-\d{1,6}\b/g;
const PUBLIC_IDS = new Set(["UTF", "SHA", "RFC", "ISO", "CVE", "CWE", "PEP", "ES", "ECMA", "IEEE", "TLS", "SSL", "HTTP", "AES", "RSA", "MD", "IPV", "X", "BASE", "UCS", "WIN", "ARM", "GPT", "NIP", "BIP", "EIP", "JSR", "KB"]);
const ticketIn = (t) => [...t.matchAll(TICKET)].some((m) => !PUBLIC_IDS.has(m[1].replace(/\d+$/, "")));

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// A name as a whole word or run of words, case aside ("billing-service", "Jonas Weber").
const wordRe = (name) => new RegExp(`(?<![\\w-])${escapeRe(name.trim()).replace(/\s+/g, "\\s+")}(?![\\w-])`, "i");
// A repository's name worth looking for: one with a separator or of six letters and more — "api" or "infra" would refuse
// every lesson that says the word.
const distinctive = (name) => /[-_.]/.test(name) || name.length >= 6;

// { ok, reasons }: the lesson against the filters. people: names that must not appear (the roster's, the owner's);
// peopleIn(text): the roster's own matcher (first names, short forms) when there is one; repos: the owner's repository
// names; never: the owner's own list of words never to share (the employer, project code names). circle "team": only
// secrets, the personal and the people are refused.
export function checkLesson(text, { people = [], peopleIn = null, repos = [], never = [] } = {}, circle = "public") {
  const reasons = [];
  const t = String(text ?? "");
  if (!t.trim()) return { ok: false, reasons: ["empty"] };
  const pub = circle !== "team";
  if (t.length > 600) reasons.push("longer than 600 characters");
  for (const [re, why] of [...SECRETS, ...(pub ? PLACES : PERSONAL)]) if (re.test(t)) reasons.push(why);
  if (pub && ticketIn(t)) reasons.push("a ticket id");
  for (const name of people) if (name && name.trim().length >= 3 && wordRe(name).test(t)) reasons.push(`a person's name (${name})`);
  if (peopleIn) for (const key of peopleIn(t)) reasons.push(`a person (${key})`);
  if (pub) for (const repo of repos) if (repo && distinctive(repo) && wordRe(repo).test(t)) reasons.push(`a repository's name (${repo})`);
  if (pub) for (const word of never) if (word && word.trim().length >= 2 && wordRe(word).test(t)) reasons.push(`a word never to share (${word})`);
  return { ok: !reasons.length, reasons: [...new Set(reasons)] };
}

// Whether a topic's name may go out as a public tag — the tag is published as it is, so it passes the same filters as a
// lesson, and the owner's own names stay in: a repository's name, a project's prefix (the first part two or more
// repositories share: acme-*, orbit-*), a single-word repository. A single part of one repository's name is no hint
// (acme-postgres-to-sqlite says nothing against "Postgres"). What the rules let through, the model judges as public
// technology or not (lib/share.js judgeTopics): → { ok, why }.
export function publicTopicRule(name, filters = {}) {
  const check = checkLesson(name, filters);
  if (!check.ok) return { ok: false, why: check.reasons[0] };
  const tag = topicTag(name);
  const parts = (filters.repos ?? []).map((r) => r.toLowerCase().split(/[-_.]+/).filter(Boolean));
  if (parts.some((p) => topicTag(p.join("-")) === tag)) return { ok: false, why: "a repository's name" };
  const firsts = new Map();
  for (const p of parts) firsts.set(p[0], (firsts.get(p[0]) ?? 0) + 1);
  const words = tag.split("-");
  if (words.some((w) => w.length >= 3 && ((firsts.get(w) ?? 0) >= 2 || parts.some((p) => p.length === 1 && p[0] === w)))) return { ok: false, why: "a project's name (its repositories' prefix)" };
  return { ok: true, why: null };
}

// A topic as the swarm tags it: lower case, words joined by dashes ("Azure Functions" → "azure-functions").
export const topicTag = (name) => String(name ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
