// The hard filters a lesson passes before it leaves the machine — after the model generalised it, never instead of it.
// Pure: what to look for comes in (the people, the repositories, the words never to share, the deny list built from the
// owner's world); a single hit refuses the lesson, with every reason found. Strict on purpose: a lesson refused costs
// nothing, one let through is public for good. Two circles: public (every filter) and the team (the owner's own team
// relay: project names, repositories, tickets and links may stay — secrets, e-mail addresses, people and home folders
// never). Every check reads the text normalised first.
import { lessonTags } from "./nostr.js";

// What every check reads: compatibility forms folded (NFKC: full-width letters, ligatures), the invisible format
// characters gone (zero-width spaces and joiners, the soft hyphen, direction marks), every Unicode hyphen and dash a
// plain "-". A zero-width space hid a host from every pattern, a non-breaking hyphen a ticket id.
export const normalise = (text) => String(text ?? "").normalize("NFKC").replace(/\p{Cf}/gu, "")
  .replace(/[‐-―−⸺⸻﹘﹣－]/g, "-");

// Secrets, in the shapes the common scanners know (gitleaks' rules in spirit): keys and tokens by their prefixes,
// private keys, JWTs, connection strings, assignments of a password or a secret, and long runs that can only be a key,
// a hash or an ID.
const SECRETS = [
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/, "a GitHub token"],
  [/\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}\b/, "an API key"],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/, "an AWS key"],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/, "a Google key"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/, "a Slack token"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "a private key"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/, "a JWT"],
  // Whatever follows the key: a line break inside the value hid it from a rule on its length.
  [/\b(?:AccountKey|SharedAccessKey|SharedAccessSignature|Password|Pwd)\s*=\s*\S/i, "a connection string's secret"],
  [/[?&]sig=[A-Za-z0-9%/+=]{20,}/, "a SAS signature"],
  // Entra ID's client secrets: three characters, a digit, "Q~", the rest.
  [/[A-Za-z0-9_.~-]{3}\dQ~[A-Za-z0-9_.~-]{20,}/, "a client secret"],
  // A placeholder (${{ secrets.X }}, <token>, {key}) is no value.
  [/\b(?:password|passwd|passwort|kennwort|pw|pwd|secret|geheimnis|token|api[_-]?key|client[_-]?secret|access[_-]?key)\s*[:=]\s*["'`]?(?![$<{%])[^\s"'`]{3,}/i, "an assigned secret"],
  // In words ("the password is Sommer2026!", "das Passwort lautet …"): a value with a digit or a sign in it — "the
  // password is stored in a vault" says nothing.
  [/\b(?:password|passwort|kennwort|pw|pwd)\s+(?:is|was|ist|war|lautet|=|:)\s+["'`]?(?![$<{%])(?=\S*[\d!@#$%^&*?+])\S{4,}/i, "a password in words"],
  [/(?<![A-Za-z0-9])[A-Fa-f0-9]{32,}(?![A-Za-z0-9])/, "a long hex string (a key, a hash or an ID)"],
  // Base64 of 32 characters and more: mixed case with a digit, or padded — a long identifier has no digit in it
  // (ServerCertificateValidationCallback).
  [/(?<![A-Za-z0-9+/])(?=[A-Za-z0-9+/]*\d)(?=[A-Za-z0-9+/]*[a-z])(?=[A-Za-z0-9+/]*[A-Z])[A-Za-z0-9+/]{32,}={0,2}(?![A-Za-z0-9+/=])|(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{30,}={1,2}(?![A-Za-z0-9+/=])/,
    "a base64 string (a key or a token)"],
];
// What points at a person in either circle: a q-number (a personal id some companies use), a user's handle — an initial
// and a name (@j.doe), one with a digit or an underscore (@jdoe42); "@types/node", "@Override", "@app.route" and a
// decorator called ("@functools.lru_cache(") are none.
const PEOPLE_IDS = [
  [/\b[Qq][A-Za-z]{0,2}\d{5,7}\b/, "a personal id (a q-number)"],
  [/(?<![\w@.])@(?:[A-Za-z]{1,2}\.[A-Za-z][\w.-]*|[A-Za-z][\w.-]*[\d_][\w.-]*)(?![\w.(-])/, "a user's handle"],
];

// The private IPv4 ranges (10/8, 172.16/12, 192.168/16, 100.64/10): an address written as one number in hex is one of
// them — an HRESULT (0x80070005) has the same shape and is none.
const PRIVATE_V4 = [[0x0A000000, 8], [0xAC100000, 12], [0xC0A80000, 16], [0x64400000, 10]];
const privateV4 = (n) => PRIVATE_V4.some(([base, bits]) => n >>> (32 - bits) === base >>> (32 - bits));
const hexAddress = (t) => [...t.matchAll(/\b0x([0-9a-f]{8})\b/gi)].some((m) => privateV4(parseInt(m[1], 16)));
// Top-level domains, the cloud's included (a resource's name stands before .chinacloudapi.cn), and the names internal
// networks end in. Not .info or .home: logger.info and user.home are code.
const TLDS = "com|net|org|io|dev|app|cloud|de|eu|uk|co|ch|at|fr|nl|it|es|se|pl|cn|jp|kr|us|ca|au|be|dk|fi|no|cz|pt|ie|biz|xyz|tech|online|site"
  + "|internal|local|localdomain|lan|corp|intra|intern|intranet";
// What points at a place, a machine or a person.
const PLACES = [
  [/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/, "an e-mail address"],
  [/\b(?:https?|ftp|wss?|ssh|git):\/\/\S+/i, "a URL"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/, "an IP address"],
  // Masked (10.20.x.y) or in hex (0x0A000001).
  [/(?<![\w.])\d{1,3}\.\d{1,3}\.(?:\d{1,3}|[a-z*])\.(?:\d{1,3}|[a-z*])(?![\w.])/i, "an IP address"],
  [hexAddress, "an IP address"],
  [/(?<![\w.])\d{1,3}(?:\.\d{1,3}){1,3}\/\d{1,2}(?![\w./])/, "an IP address range"],
  [/\b(?:[A-Fa-f0-9]{1,4}:){4,7}[A-Fa-f0-9]{1,4}\b/, "an IPv6 address"],
  // Compressed (fe80::1): a digit in it — "std::vector" and "Foo::Bar" are code.
  [/(?<![\w:])(?=[0-9a-f:]*\d)(?:[0-9a-f]{1,4}:){1,7}:(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?(?![\w:])/i, "an IPv6 address"],
  // A number of nine digits and more: an account, an ID, an address written as one number (167772161).
  [/(?<![\d.,])\d{9,}(?![\d,]|\.\d)/, "a long number (an ID, an account or an address)"],
  [new RegExp(`\\b[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.(?:${TLDS})\\b`, "i"), "a host name"],
  // A Kubernetes service (name.namespace.svc).
  [/\b[a-z0-9-]+\.[a-z0-9-]+\.svc\b/i, "a host name"],
  // A machine by its name and number: acme-jenkins01, shop-sql02, jenkins01.
  [/\b[a-z][a-z0-9]*(?:-[a-z0-9]+)*-[a-z]{2,}\d{2,}\b|\b[a-z]{3,}0\d\b/i, "a machine's name (a name and a number)"],
  // After any character that is no letter or digit: a backtick, a colon, a bracket.
  [/(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s"'`)<>|]*|\\\\[\w.-]+\\[^\s"'`)<>|]+/, "a Windows path"],
  [/(?<![\w.~-])\/(?:home|Users|root|var\/www|srv|opt\/[\w.-]+)\/[^\s"'`)<>]+/, "a home or server path"],
  // An Azure resource's path names its subscription and group; a placeholder ({id}, <rg>) is a general lesson.
  [/(?:^|[^\w])\/subscriptions\/(?![{<\s])[^\s/]+|\bresourceGroups\/(?![{<\s])[^\s/]+/i, "an Azure resource path"],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i, "a GUID"],
];
// What points at a person even inside the team: an address, a user's home folder (its name is the user's).
const PERSONAL = [
  [/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/, "an e-mail address"],
  [/(?:[A-Za-z]:\\Users\\|\/(?:home|Users)\/)[^\s\\/"')]+/i, "a user's home folder"],
];
const hit = (test, t) => (typeof test === "function" ? test(t) : test.test(t));

// A ticket id ("PROJ-1234") in any case, with any hyphen (the text is normalised) or a space, a key with an underscore
// (MY_PROJ-12); a service desk's numbers (INC0012345) and Azure Boards' (AB#1234). Not the public names in that shape an
// engineering lesson says: UTF-8, SHA-256, RFC 7231 or RFC-7231, a CVE — nor a year after a lower-case word
// (visual-studio-2022). KB and ARM are no such names: KB-4711 and ARM-12 are some project's tickets.
const PUBLIC_IDS = new Set(["UTF", "SHA", "RFC", "ISO", "CVE", "CWE", "PEP", "ES", "ECMA", "IEEE", "TLS", "SSL", "HTTP", "AES", "RSA", "MD", "IPV", "X", "BASE", "UCS", "WIN", "GPT", "NIP", "BIP", "EIP", "JSR"]);
// Before a number after a space ("HTTP 404", "SQL 2019") a few more public names stand.
const SPACED_IDS = new Set([...PUBLIC_IDS, "SQL", "API", "SDK", "JDK", "JRE", "NET", "IE", "OS", "PHP", "HTML", "CSS", "IEC", "DIN", "EN", "NIST", "WCAG", "USB", "DDR", "PCI", "CPU", "GPU", "AWS", "GCP"]);
const TICKETS = [
  [/(?<![A-Za-z0-9_])([A-Z][A-Z0-9_]{1,19})-\d{1,6}(?![A-Za-z0-9])/g, PUBLIC_IDS],
  [/(?<![A-Za-z0-9_])([A-Za-z][A-Za-z0-9_]{1,19})-(?!(?:19|20)\d\d(?!\d))\d{3,6}(?![A-Za-z0-9])/g, PUBLIC_IDS],
  [/(?<![A-Za-z0-9_])([A-Z][A-Z0-9_]{1,19}) \d{2,6}(?![A-Za-z0-9]|\.\d)/g, SPACED_IDS],
];
const SERVICE_DESK = /\b(?:INC|CHG|RITM|REQ|PRB|PRBTASK|SCTASK|CTASK|TASK)\d{5,}\b|(?<![A-Za-z0-9])[A-Za-z]{1,10}#\d{2,}\b/i;
const ticketIn = (t) => SERVICE_DESK.test(t)
  || TICKETS.some(([re, known]) => [...t.matchAll(re)].some((m) => !known.has(m[1].toUpperCase().replace(/\d+$/, ""))));

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// A name as a whole word or run of words, case aside ("billing-service", "Jonas Weber").
const wordRe = (name) => new RegExp(`(?<![\\w-])${escapeRe(name.trim()).replace(/\s+/g, "\\s+")}(?![\\w-])`, "i");
// A repository's name worth looking for: one with a separator or of six letters and more — "api" or "infra" would refuse
// every lesson that says the word.
const distinctive = (name) => /[-_.]/.test(name) || name.length >= 6;

// ── the deny list: the names of the owner's world no public lesson may contain ──
// A name's humps apart ("CaseService" → "Case Service", "ACMEGroup" → "ACME Group"), for the words in it.
const humps = (s) => String(s).replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, "$1 $2").replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2");
// A term as the deny list keeps and matches it: normalised, lower case, every run of anything but letters and digits one
// space ("acme-backend", "Acme.Backend" and "acme_backend" are "acme backend").
const termForm = (s) => normalise(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
// A person's name as the deny list matches it: case kept (a first name may be a common word), diacritics aside.
const nameForm = (s) => normalise(s).normalize("NFD").replace(/\p{M}/gu, "");
// Words too common to stand for anything of the owner's: parts of repository and unit names, plain words a Jira key or
// a topic can be, and public technology a project's name may start with.
const STOP = new Set(`a an the and or of in on at to for by with from into is it as be do go if no so up we us me my ok am id all any can one two
  get set put run key top use new old not but end out off
  api apis app apps web www ui ux front frontend back backend end infra infrastructure ops devops dev prod production test tests testing qa
  stage staging core common shared lib libs library service services svc function functions func router routing gateway server servers
  client clients data db database docs doc documentation migration migrations tool tools tooling util utils helper helpers script scripts
  config configs configuration deploy deployment deployments pipeline pipelines ci cd build builds cloud platform monitoring monitor
  logging log logs auth admin portal mobile worker workers job jobs queue cache storage network networking security module modules
  template templates example examples sample samples demo legacy main master poc ai ml bot bots agent agents cli sdk plugin plugins
  extension extensions site website mail email notification notifications report reports reporting dashboard dashboards search sync
  integration integrations internal external public private global local settings setup assets static resources base kit hub manager
  management engine runtime unit e2e mock mocks fixture fixtures spec specs src source bin obj dist tmp temp v1 v2 v3 apm
  azure aws gcp terraform kubernetes k8s helm docker node python java dotnet net react angular vue grafana prometheus kafka redis
  postgres postgresql mysql mongo sql nginx github gitlab jenkins ansible`.split(/\s+/).filter(Boolean));

// The deny list from its sources (server.js reads them once per round): repositories — their names, a prefix two or more
// share, a single repository's first part unless it is public technology — the atlas's units (whole names of three parts
// and more: Acme.Billing.CaseService; its units are also folders and file stems — git, share, people — and two-part ones
// are as often public names: HttpClient), the owner's topics judged internal, the Jira projects the net knows, the
// roster's people (first and last names one by one), the owner (names, surname, aliases) and the hosts in the settings.
// The employer's and the client's names are the owner's "Never share" list, never this code's. Common words never (STOP).
// publicTags: the tags judged public technology. → { terms, names }: terms lower case and matched as substrings from six
// characters (as words below), names matched by their case as words.
export function denyList({ repos = [], units = [], internal = [], ticketKeys = [], people = [], owner = null, hosts = [], publicTags = new Set() } = {}) {
  const terms = new Set(), names = new Set();
  const term = (s) => {
    const t = termForm(s);
    if (t.length >= 2 && !t.split(" ").every((w) => STOP.has(w))) terms.add(t);
  };
  const partsOf = (s) => termForm(humps(s)).split(" ").filter(Boolean);
  // A prefix two or more repositories share is a project's; a single repository's first part counts unless it is public
  // technology (terraform-modules says nothing against Terraform).
  const repoParts = repos.map(partsOf), firsts = new Map();
  for (const p of repoParts) if (p.length > 1) firsts.set(p[0], (firsts.get(p[0]) ?? 0) + 1);
  for (const p of repoParts) {
    if (!p.length) continue;
    term(p.join(" "));
    if (p.length > 1 && (firsts.get(p[0]) >= 2 || !publicTags.has(p[0]))) term(p[0]);
  }
  // What the atlas adds to a unit's name stands in parentheses: "(terraform)", "(root)" are no words of the code's.
  for (const p of units.map((u) => partsOf(String(u).replace(/\([^)]*\)/g, " ")))) if (p.length >= 3) term(p.join(" "));
  for (const name of [...internal, ...ticketKeys]) term(partsOf(name).join(" "));
  const nameWords = (full) => normalise(full).trim().split(/\s+/).filter((w) => /^\p{Lu}\p{L}+$/u.test(w));
  for (const full of people) for (const w of nameWords(full)) names.add(nameForm(w));
  if (owner?.name) {
    const words = nameWords(owner.name);
    for (const w of words) names.add(nameForm(w));
    // The owner's surname in any case: a login, a mail's local part, a folder (j.doe).
    if (words.length > 1) term(words.at(-1));
    for (const alias of owner.aliases ?? []) {
      const [local, domain] = String(alias).split("@");
      term(local);
      if (domain) term(domain);
    }
  }
  for (const host of hosts) {
    term(host);
    const labels = String(host).toLowerCase().split(".");
    if (labels.length > 2) term(labels.slice(-2).join("."));
  }
  return { terms: [...terms], names: [...names] };
}

// The host names in settings and the environment: every value that is a URL, by its host — not a loopback's, not an
// address (the address patterns refuse those).
export function hostsIn(...roots) {
  const out = new Set(), seen = new Set();
  const walk = (v) => {
    if (typeof v === "string") {
      for (const m of v.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi)) {
        let host;
        try { host = new URL(m[0]).hostname.toLowerCase(); } catch { continue; } // shaped like a URL, none
        if (host.includes(".") && !/^[\d.]+$|^\[/.test(host) && !/(^|\.)localhost$/.test(host)) out.add(host);
      }
    } else if (v && typeof v === "object" && !seen.has(v)) {
      seen.add(v);
      for (const x of Object.values(v)) walk(x);
    }
  };
  roots.forEach(walk);
  return [...out];
}

// The deny list's hits in a normalised text. Terms: from six characters as a part of any word ("stacmecorpprod" holds
// "acmecorp"), shorter ones as a word of their own (also a compound's: "ACMEGroup", "kv-acme-prod") — as a substring "nova"
// is in "innovation" and "pact" in "impact", several words with or without what
// stands between them ("acme-backend", "AcmeBackend") — under four letters in all, only as those words. Names: as words,
// by their case. The team keeps its own names: only people count there.
function denyHits(t, { terms = [], names = [] }, pub, label = "an internal name") {
  const reasons = [];
  if (pub) {
    const flat = ` ${termForm(t)} `, squashed = flat.replace(/ /g, ""), words = new Set([...flat.split(" "), ...termForm(humps(t)).split(" ")]);
    for (const term of terms) {
      const joined = term.replace(/ /g, "");
      const found = term.includes(" ") ? (joined.length >= 4 ? squashed.includes(joined) : flat.includes(` ${term} `)) : term.length >= 6 ? flat.includes(term) : words.has(term);
      if (found) reasons.push(`${label} (${term})`);
    }
  }
  const own = new Set(nameForm(humps(t)).match(/\p{L}+/gu) ?? []);
  for (const name of names) if (own.has(name)) reasons.push(`a person's name (${name})`);
  return reasons;
}

// { ok, reasons }: the lesson against the filters, normalised first. people: names that must not appear (the roster's,
// the owner's); peopleIn(text): the roster's own matcher (first names, short forms) when there is one; repos: the
// owner's repository names; never: the owner's own list of words never to share (the employer, project code names);
// deny: the deny list (denyList). circle "team": only secrets, the personal and the people are refused.
export function checkLesson(text, { people = [], peopleIn = null, repos = [], never = [], deny = null } = {}, circle = "public") {
  const reasons = [];
  const t = normalise(text);
  if (!t.trim()) return { ok: false, reasons: ["empty"] };
  const pub = circle !== "team";
  if (t.length > 600) reasons.push("longer than 600 characters");
  for (const [test, why] of [...SECRETS, ...PEOPLE_IDS, ...(pub ? PLACES : PERSONAL)]) if (hit(test, t)) reasons.push(why);
  if (pub && ticketIn(t)) reasons.push("a ticket id");
  for (const name of people) if (name && name.trim().length >= 3 && wordRe(name).test(t)) reasons.push(`a person's name (${name})`);
  if (peopleIn) for (const key of peopleIn(t)) reasons.push(`a person (${key})`);
  if (pub) for (const repo of repos) if (repo && distinctive(repo) && wordRe(repo).test(t)) reasons.push(`a repository's name (${repo})`);
  // The owner's own words, matched as the deny list is: with or without what stands between their words ("Acme Corp",
  // "acme-corp", "AcmeCorp"), inside a longer word from six characters.
  if (pub) reasons.push(...denyHits(t, { terms: never.filter((w) => w && w.trim().length >= 2).map(termForm) }, pub, "a word never to share"));
  if (deny) reasons.push(...denyHits(t, deny, pub));
  return { ok: !reasons.length, reasons: [...new Set(reasons)] };
}

// Whether a topic's name may go out as a public tag — the tag is published as it is, so it passes the same filters as a
// lesson, and the owner's own names stay in: a repository's name, a project's prefix (the first part two or more
// repositories share: acme-*, orbit-*), a single-word repository. A single part of one repository's name is no hint
// (acme-postgres-to-sqlite says nothing against "Postgres"). The repositories' rules first: their reason says more than a
// filter's. What the rules let through, the model judges as public technology or not (lib/share.js judgeTopics):
// → { ok, why }.
export function publicTopicRule(name, filters = {}) {
  const tag = topicTag(name);
  const parts = (filters.repos ?? []).map((r) => r.toLowerCase().split(/[-_.]+/).filter(Boolean));
  if (parts.some((p) => topicTag(p.join("-")) === tag)) return { ok: false, why: "a repository's name" };
  const firsts = new Map();
  for (const p of parts) firsts.set(p[0], (firsts.get(p[0]) ?? 0) + 1);
  const words = tag.split("-");
  if (words.some((w) => w.length >= 3 && ((firsts.get(w) ?? 0) >= 2 || parts.some((p) => p.length === 1 && p[0] === w)))) return { ok: false, why: "a project's name (its repositories' prefix)" };
  const check = checkLesson(name, filters);
  if (!check.ok) return { ok: false, why: check.reasons[0] };
  return { ok: true, why: null };
}

// ── what goes out: the event's fields ──
const TOPIC_FORM = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// "<product> <version>": a product's name (up to four words) and a version number, nothing else.
const VERSION = /^(\.?[A-Za-z][\w.+#-]*(?: [A-Za-z][\w.+#-]*){0,3}) v?\d+(?:\.(?:\d+|x|\*))*(?:-[0-9A-Za-z.]+)?$/;

// The version a lesson's v tag may carry: a public product's name and its version ("Terraform 1.9", "Azure Functions
// 4.x") — the product judged public technology and no name of the owner's (in the team: any product its filters let
// through) — passing every filter; else none. filters.verdict(tag): the model's verdict on a topic (true: public).
export function versionTag(version, filters = {}, circle = "public") {
  const v = normalise(version).trim().replace(/\s+/g, " ");
  const m = v.length <= 40 ? VERSION.exec(v) : null;
  if (!m || !checkLesson(v, filters, circle).ok) return null;
  if (circle === "team") return v;
  if (typeof filters.verdict !== "function") throw new Error("versionTag: the topics' verdicts are missing");
  return filters.verdict(topicTag(m[1])) === true && publicTopicRule(m[1], filters).ok ? v : null;
}

// The one check of an event's fields as they would be signed — when a lesson is queued for the owner's OK, and again
// right before it is signed: its text (normalised already: what is checked is what is signed), its tags exactly as
// Kepler writes them (its d the text's hash, the circle's label, one to eight topics, at most a version), each topic
// (publicly: no name of the owner's and judged public technology), the version (a public product's). filters.verdict is
// required for the public circle. → { ok, reasons }.
export function checkEvent({ circle, label, content, tags }, filters = {}) {
  if (circle !== "public" && circle !== "team") throw new Error(`checkEvent: no circle "${circle}"`);
  if (circle === "public" && typeof filters.verdict !== "function") throw new Error("checkEvent: the topics' verdicts are missing");
  const reasons = [...checkLesson(content, filters, circle).reasons];
  if (content !== normalise(content)) reasons.push("invisible or look-alike characters");
  const topics = tags.filter((x) => x[0] === "t").map((x) => x[1]), versions = tags.filter((x) => x[0] === "v").map((x) => x[1]);
  if (versions.length > 1 || JSON.stringify(tags) !== JSON.stringify(lessonTags({ text: content, topics, version: versions[0] ?? null }, label))) reasons.push("tags not as Kepler writes them");
  if (!topics.length || topics.length > 8) reasons.push("no topic, or more than eight");
  for (const tag of topics) {
    if (typeof tag !== "string" || tag.length > 40 || !TOPIC_FORM.test(tag)) { reasons.push(`a topic not in Kepler's form (${tag})`); continue; }
    if (circle === "team") { for (const why of checkLesson(tag, filters, "team").reasons) reasons.push(`topic ${tag}: ${why}`); continue; }
    const rule = publicTopicRule(tag, filters);
    if (!rule.ok) reasons.push(`topic ${tag}: ${rule.why}`);
    else if (filters.verdict(tag) !== true) reasons.push(`topic ${tag}: not judged public technology`);
  }
  if (versions.length && versionTag(versions[0], filters, circle) !== versions[0]) reasons.push(`a version tag that is no public product's version (${versions[0]})`);
  return { ok: !reasons.length, reasons: [...new Set(reasons)] };
}

// A topic as the swarm tags it: lower case, words joined by dashes ("Azure Functions" → "azure-functions").
export const topicTag = (name) => String(name ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
