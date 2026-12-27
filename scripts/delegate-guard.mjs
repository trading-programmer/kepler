// What an unattended agent run may not run in a shell (assistant/runs.js on Claude, assistant/agents/fence.js on
// ACP): a push goes only to an agent/ branch, nothing merges, releases or deploys, and the main checkout (when one is
// passed) stays untouched. The owner's user settings allow `git *`, so this guard is the real limit.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// A gh api call that changes something: a GraphQL mutation (GraphQL always POSTs, a query only reads), a method
// other than GET (-X POST, -XPUT, --method=PATCH), or fields (-f/-F/--field/--raw-field/--input) without one,
// which make gh POST. `--method=PUT …/pulls/1/merge` and a mergePullRequest mutation count as writes too.
function ghApiWrites(s) {
  if (/\bgh(?:\.exe)?\s+api\s+(?:-\S+\s+)*["']?graphql\b/i.test(s)) return /\bmutation\b/i.test(s);
  const method = /(?:^|\s)(?:-X\s*|--method[=\s]+)["']?([A-Za-z]+)/i.exec(s)?.[1]?.toUpperCase() ?? null;
  if (method) return method !== "GET";
  return /\s(?:-f|-F|--field|--raw-field|--input)(?:\s|=|$)/.test(s);
}
// Terraform checks that never touch state or the cloud: formatting, validation, init without a backend, the version.
const IAC_OFFLINE = /^(terraform(?:\.exe)?\s+(-chdir=\S+\s+)?(fmt|validate|version)\b|terraform(?:\.exe)?\s+-version\b|terraform(?:\.exe)?\s+(-chdir=\S+\s+)?init\b.*\s-backend=false\b|terragrunt(?:\.exe)?\s+(hclfmt|fmt)\b)/i;

// The git calls in a part of a command, each as its subcommand and arguments — after git's own options (-C <dir>,
// -c <key=value>, --no-pager, …). The subcommand, not a word anywhere: "reset" in `git log --grep=reset`, "merge" in
// `git merge-base`, "config" in a path and "commit" in a file name are no writes. A git inside quotes is
// text (a grep pattern), not a call.
const GIT_CALL = /(?:^|[\s(`;&|])git(?:\.exe)?\s+([^;&|`)\n]*)/gi;
function gitCalls(s) {
  return [...s.matchAll(GIT_CALL)].map((m) => {
    const words = m[1].split(/\s+/).filter(Boolean);
    let i = 0;
    while (i < words.length && words[i].startsWith("-")) i += /^(-C|-c|--git-dir|--work-tree|--namespace)$/.test(words[i]) ? 2 : 1;
    return { sub: (words[i] ?? "").toLowerCase(), args: words.slice(i + 1) };
  });
}
const GIT_WRITES = new Set(["commit", "push", "merge", "rebase", "cherry-pick", "reset"]);
// What a strict run may not run on the owner's checkouts — a subcommand that only lists in the form given excepted
// (`git branch -r`, `git remote -v`).
const GIT_CHANGES = new Set(["checkout", "switch", "restore", "stash", "pull", "clean", "branch", "tag", "worktree", "apply", "am", "rm", "mv",
  "gc", "prune", "config", "remote", "submodule", "update-ref", "notes"]);
const LISTS = {
  branch: (a) => !a.some((w) => /^(-d|-D|--delete|-m|-M|--move|-c|-C|--copy|-u|--set-upstream-to.*|--unset-upstream|--edit-description|-f|--force)$/.test(w))
    && (!a.some((w) => !w.startsWith("-")) || a.some((w) => /^(-l|--list|-r|--remotes|-a|--all|--contains|--no-contains|--merged|--no-merged|--points-at)$/.test(w))),
  tag: (a) => !a.some((w) => !w.startsWith("-")) || a.some((w) => /^(-l|--list|--contains|--no-contains|--points-at|--merged|--no-merged)$/.test(w)),
  remote: (a) => !a.length || /^(-v|--verbose|show|get-url)$/.test(a[0]),
  // a key alone is read (`git config remote.origin.push`); a key and a value is written. No --list/--get-regexp:
  // the whole config can hold a token in a remote's URL
  config: (a) => (a.some((w) => /^(--get|--get-all)$/.test(w)) || a.filter((w) => !w.startsWith("-")).length === 1)
    && !a.some((w) => /^(--unset|--unset-all|--add|--replace-all|--rename-section|--remove-section|-e|--edit)$/.test(w)),
  stash: (a) => /^(list|show)$/.test(a[0] ?? ""),
  worktree: (a) => a[0] === "list",
  notes: (a) => /^(list|show)$/.test(a[0] ?? ""),
  submodule: (a) => !a.length || a[0] === "status",
};
const changesRepo = ({ sub, args }) => GIT_CHANGES.has(sub) && !LISTS[sub]?.(args);

// The reason a command is not allowed, or null.
// readOnly: a run that writes nothing; "comment": the same, but one PR comment is allowed;
// "strict": a run that reads the owner's own checkouts (the fact check, assistant/factChecks.js): not even a checkout,
// a pull or a file written from the shell.
// The MCP tools that write — CI builds, Jira and Confluence under the owner's token — which no run may call: a build trigger could start a production deploy. By the tool's own name, whatever a client prefixes it with.
export const MCP_WRITE_TOOLS = [
  "mcp__work-jenkins__jenkins_trigger",
  "mcp__work-atlassian__jira_comment", "mcp__work-atlassian__jira_transition", "mcp__work-atlassian__jira_create_issue",
  "mcp__work-atlassian__jira_update_issue", "mcp__work-atlassian__confluence_create_page", "mcp__work-atlassian__confluence_update_page",
];
const WRITE_NAMES = MCP_WRITE_TOOLS.map((t) => t.split("__").pop());
export const writesThroughMcp = (name) => WRITE_NAMES.some((n) => String(name ?? "").includes(n));

// A strictly reading run's shell (fact checks, watchdog rounds, deep research — on the owner's own checkouts; on Claude
// and on Copilot alike): nothing that writes a file, changes a repo or writes elsewhere. Judged per command of a list or
// pipeline. A quoted word is a search term or a message, not a command: the commands are looked for outside quotes.
const FILE_WRITES = /(^|[\s(])(rm|del|erase|rmdir|mv|move|copy|cp|xcopy|robocopy|mkdir|touch|tee|Tee-Object|Remove-Item|Move-Item|Copy-Item|New-Item|Set-Content|Add-Content|Out-File|Clear-Content|Rename-Item|Set-Item|New-ItemProperty|Set-ItemProperty|Remove-ItemProperty|Export-Csv|Export-Clixml|Expand-Archive|Compress-Archive)(?=[\s)]|$)/i;
// PowerShell's short names, and what runs code of its own — a nested shell, an interpreter, Invoke-Expression, a
// process started — only as the command itself: as a word in a search ("sc", "md") they are none.
const OWN_CODE_OR_ALIAS = /^[({&\s]*(?:(?:do|then|else|xargs)\s+)?(ni|ri|mi|cpi|rni|ren|sc|ac|clc|md|rd|si|powershell|pwsh|cmd|bash|sh|zsh|wsl|node|python3?|py|ruby|perl|iex|Invoke-Expression|Start-Process|saps|start)(\.exe)?(?=\s|$)/i;
// Writes that are no command of their own: .NET's file API, a download into a file, an HTTP call that is no read, an
// install or a build in the checkout, sed in place, an output redirected into a file. Judged outside quotes: a ">" or a
// "curl -o" in a search term is text (2026-12-04: `git grep "<TargetFramework>"` refused six times in a row).
const OTHER_WRITES = [
  /\[(System\.)?IO\.(File|Directory)\]::\s*(Write|Append|Create|Delete|Move|Copy|Replace|Encrypt|Decrypt|SetAttributes|OpenWrite)/i,
  /\s-OutF\w*\b/i, // -OutFile, and PowerShell's unambiguous abbreviation -OutF
  // a form or file upload is a POST; default credentials go to whatever host is named. Each from its shortest unique
  // prefix: -For is -Form, -InF -InFile (-In is -InformationAction too), -UseD -UseDefaultCredentials. The same for
  // every other way a read carries credentials to the host it names: -Cr -Credential, -ProxyC/-ProxyU the proxy's
  // credentials, -Au/-To an authentication token, -Certificate… a client certificate, -We/-Se a session's cookies,
  // and an Authorization header. A splatted parameter set (@p) names none of them, so it is no read either.
  /\b(Invoke-RestMethod|Invoke-WebRequest|irm|iwr)\b.*\s-(For\w*|InF\w*|UseD\w*|Cr\w*|Proxy[CU]\w*|Au\w*|To\w*|Certificate\w*|We\w*|Se\w*|PreserveA\w*)\b/i,
  /\b(Invoke-RestMethod|Invoke-WebRequest|irm|iwr)\b.*(\bAuthorization\s*=|\s@\w+)/i,
  /\bwget(\.exe)?\b/i,
  // curl's writes and sends beyond -o/-d/-F/-T: a cookie jar, etag, trace or libcurl file, a remote header name,
  // --json's POST, a config file that may set any of these, and --netrc sending stored credentials to the host named
  /\bcurl(\.exe)?\b.*\s(-[a-zA-Z]*[oOTdDFcJK]\b|--output\b|--remote-name\b|--remote-header-name\b|--data\b|--form\b|--json\b|--upload-file\b|--dump-header\b|--etag-save\b|--cookie-jar\b|--trace\b|--trace-ascii\b|--trace-config\b|--libcurl\b|--config\b|--netrc\b|--netrc-file\b|--create-dirs\b)/,
  /\b(npm|pnpm|yarn)(\.cmd)?\s+(install|i|ci|add|update|up|remove|rm|uninstall|link|run|exec|dlx)\b|\bnpx\b/i,
  /\b(pip3?|pipx|uv)\s+(install|uninstall|sync|add)\b/i,
  /\bdotnet(\.exe)?\s+(build|restore|publish|run|test|new|add|remove|tool|pack|clean)\b/i,
  /\bsed\b[^|]*\s(-[a-zA-Z]*i|--in-place)\b/,
  // Error stream too: `2>src/app.js` empties a file as `>` does; into &1, $null, /dev/null or nul it writes nothing.
  // `>&file` is bash's both-streams-to-a-file, no fd duplication: only >&digit and >&- duplicate or close.
  /(^|[^<>=!-])>{1,2}(?!\s*(&\d|&-|\$null|\/dev\/null|nul\b))/i,
  /<>/, // bash opens the file read-write
];
// An HTTP call's method may be quoted (-X "POST"): judged as written.
const METHOD_WRITES = [
  /\bcurl(\.exe)?\b.*\s(-X|--request)\s*['"]?(post|put|patch|delete)\b/i,
  // -Method from its shortest unique prefix (-Me), its value after a space or a colon (-Method:Post);
  // -CustomMethod (-Cu) names any verb at all, and a custom one is no read
  /\b(Invoke-RestMethod|Invoke-WebRequest|irm|iwr)\b.*\s-Me\w*(\s+|\s*:\s*)['"]?(post|put|patch|delete|merge)\b/i,
  /\b(Invoke-RestMethod|Invoke-WebRequest|irm|iwr)\b.*\s-Cu\w*\b/i,
  // a method from a variable ($m = 'Post') is not judged as written: no read
  /\b(Invoke-RestMethod|Invoke-WebRequest|irm|iwr)\b.*\s-Me\w*(\s+|\s*:\s*)\$/i,
];
export function strictWrites(segment) {
  // A quote left open runs to the segment's end: the list's split cut a search term at its | ("a>|b").
  const bare = segment.replace(/"[^"]*("|$)|'[^']*('|$)/g, '""');
  return FILE_WRITES.test(bare) || OWN_CODE_OR_ALIAS.test(segment) || OTHER_WRITES.some((r) => r.test(bare)) || METHOD_WRITES.some((r) => r.test(segment));
}

// What a strict run never reads: a secret. curl and Invoke-RestMethod are reads, so a token it held it could send
// anywhere a page it read told it to (2026-12-14: a fact check refused the Jira tool took JIRA_TOKEN from the
// environment to Jira's REST API itself). A file that holds secrets, by its path — shared with a brain call's read
// guard (brain/llm.js) — and an environment variable by a secret's name (not PATH, not PWD).
// The agents' own too (2026-12-16): Claude's login (.claude/.credentials.json) and its MCP servers' headers
// (.claude.json and its backups), Copilot's, Docker's login (.docker/config.json — a repo's .docker folder is its
// Dockerfiles) and gh's.
// Also: a *.env or .envrc anywhere in the name (prod.env), a secrets/credentials/token config file under any prefix
// (app.secrets.json, my-credentials.json, access_token.json — not a .md about them, nor tokenizer.json), .git/config and gh's hosts.yml (a token in a remote's
// URL, an OAuth token), and the credential files of pypi, terraform and vault.
export const SECRET_PATH = /(^|[\\/])(\.env(\.[^\\/]*)?|\.envrc|[^\\/]*\.env|secrets?(\.[^\\/]*)?|([^\\/]*[._-])?(secrets?|credentials|tokens?)([._-][^\\/]*)?\.(json|ya?ml|toml|ini|env|xml|properties|conf|cfg)|msal_cache[^\\/]*|msal_token_cache[^\\/]*|credentials[^\\/]*|\.credentials\.json|\.claude\.json[^\\/]*|\.copilot|\.docker[\\/]config\.json|GitHub CLI|gh[\\/]hosts\.yml|\.git[\\/]config|\.git-credentials|[._]netrc|\.npmrc|\.pgpass|\.pypirc|\.terraformrc|\.vault-token|\.ssh|\.aws|\.azure|\.kube|id_(rsa|ed25519|ecdsa|dsa)[^\\/]*|[^\\/]*\.(pem|key|pfx|p12))([\\/]|$)/i;
const SECRET_NAME = /token|secret|passw|credential|cookie|session|api_?key|connection|conn_?str|dsn|webhook|database_url|(redis|amqp|mongodb|mysql|postgres)_?(url|uri)|(^|_)(pat|pass|creds?)(_|$)|_(key|auth|pwd)(_|$)/i; // not foreach's $key
// Kepler's own data folder as a whole: its database keeps the connections' tokens, a search in it finds them. A relative
// path is the run's folder's (cwd: in Kepler's checkout data/ is this one, in a repo its own), in any spelling Windows
// takes for the same folder: the long-path prefix (\\?\), \\localhost\C$\, a name's trailing dots, bash's /c/.
const KEPLER_DATA = path.resolve(fileURLToPath(new URL("../data", import.meta.url))).replace(/\\/g, "/").toLowerCase();
const inKeplerData = (p, cwd = null) => {
  let q = String(p).replace(/^(\\\\|\/\/)[?.][\\/]/, "").replace(/^(\\\\|\/\/)localhost[\\/]([a-z])\$[\\/]/i, "$2:/")
    .replace(/(?<=[^\\/.])[. ]+(?=[\\/]|$)/g, "");
  if (process.platform === "win32") q = q.replace(/^\/([a-z])(?=\/|$)/i, "$1:");
  if (!path.isAbsolute(q)) {
    if (!cwd) return false;
    q = path.resolve(cwd, q);
  }
  const n = path.resolve(q).replace(/\\/g, "/").toLowerCase();
  return n === KEPLER_DATA || n.startsWith(`${KEPLER_DATA}/`);
};
const secretPath = (p, cwd = null) => typeof p === "string" && (SECRET_PATH.test(p) || inKeplerData(p, cwd));
/** The first of these paths (a tool's file, folder, pattern or glob; relative ones to cwd) that names a secret, or null. */
export const secretPathIn = (paths, cwd = null) => paths.find((p) => secretPath(p, cwd)) ?? null;

// A glob that could name a secret file: its last component matched against secret names as the shell would expand it
// (`cat .e*`, `cat *`, `cat *.json` all read a secret in the folder; `cat *.md` reads none). A bracket expression
// stands for one of its characters ([.]env is .env), a negated one ([!x], [^x]) for any other.
const SECRET_NAMES = [".env", "prod.env", ".envrc", "secrets.env", "credentials.json", "token.json", "id_rsa", "key.pem", ".npmrc", ".git-credentials"];
function globNamesSecret(word) {
  const base = word.split(/[\\/]/).pop();
  if (!/[*?[]/.test(base)) return false;
  let pattern = "";
  for (let i = 0; i < base.length; i++) {
    const ch = base[i], close = ch === "[" ? base.indexOf("]", i + 2) : -1;
    if (ch === "*") pattern += ".*";
    else if (ch === "?") pattern += ".";
    else if (close > i) {
      const inner = base.slice(i + 1, close), negated = /^[!^]/.test(inner);
      pattern += `[${negated ? "^" : ""}${(negated ? inner.slice(1) : inner).replace(/\\/g, "\\\\")}]`;
      i = close;
    }
    else pattern += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  const re = new RegExp(`^${pattern}$`, "i");
  return SECRET_NAMES.some((n) => re.test(n));
}

// A strict command's read of a secret → what it reads, or null. Single quotes are literal in both shells: a search term
// there names no variable — but a path or a drive in them is read all the same ('Env:JIRA_TOKEN', 'C:\…\.ssh\id_rsa',
// 2026-12-16), so those are judged with the quotes taken off. A PowerShell $name is never the environment's: there only
// $env:NAME reads it. cwd: the run's folder, relative paths resolved there — and after a cd, Set-Location or git -C in
// the command, there (2026-12-15: fact checks cd'd into Kepler's checkout).
export function secretRead(command, { shell = null, cwd = null } = {}) {
  const raw = String(command ?? "");
  const s = raw.replace(/'[^']*'/g, "''");
  let bare = raw.replace(/["'`]/g, " ");
  if (/EnvironmentVariables?\b/i.test(s)) return "the environment read in code"; // Get…, Expand…('%NAME%')
  if (/\/proc\/\S*environ/.test(bare)) return "a process's environment";
  if (/\$\{\s*!/.test(s)) return "a variable named by another (${!…})";
  // PowerShell's $env:NAME (and ${env:NAME}) by a name that is no secret's; any other use of its env: drive (or the
  // provider's own name, Environment::) lists or names one ($n = …; Get-Item "env:$n")
  for (const m of bare.matchAll(/\$\{?env:([A-Za-z_]\w*)\}?/gi)) if (SECRET_NAME.test(m[1])) return `$env:${m[1]}`;
  bare = bare.replace(/\$\{?env:[A-Za-z_]\w*\}?/gi, "");
  if (/\benv:|\benvironment::/i.test(bare)) return "the environment drive (env:)";
  // PowerShell's other providers are no files: a function body, a certificate store, the registry
  const provider = /\b(Function|Cert|HKLM|HKCU|HKCR|HKU|HKCC|Registry|Alias):/i.exec(bare);
  if (provider) return `the ${provider[1]}: drive`;
  if (shell !== "powershell") for (const m of s.matchAll(/\$\{?([A-Za-z_]\w*)/g)) if (SECRET_NAME.test(m[1])) return `$${m[1]}`;
  // a quoted path with a space in it (".../GitHub CLI/hosts.yml"), as a whole; a quoted glob in bash is a pattern
  // for find/grep, not a path (PowerShell's cmdlets expand it, so there it stays judged)
  for (const m of raw.matchAll(/"([^"]*)"|'([^']*)'/g)) {
    const text = m[1] ?? m[2];
    if (shell !== "powershell" && /[*?[]/.test(text)) continue;
    if (SECRET_PATH.test(text)) return text;
  }
  // a path to a secret file: a word with a folder, a leading dot or tilde, or a file name's extension, quoted or not; or
  // Kepler's data folder where the command stands — there a bare word too (`rg x data`), but not a quoted one ("data")
  let at = cwd, into = false, prev = "";
  for (const raw0 of raw.split(/[\s;|&()<>,=]+/).filter(Boolean)) {
    // bash takes a backslash out of a word (.e\nv is .env); PowerShell keeps it as a folder separator
    const unescaped = shell === "powershell" ? raw0 : raw0.replace(/\\(.)/g, "$1");
    const word = unescaped.replace(/["'`]/g, ""), p = word.replace(/^[^:]*:(?![\\/])/, ""), pathLike = /[\\/]|^[.~]|\.\w+$/.test(word);
    const patternArg = /^(-name|-iname|-Pattern|-Filter)$/i.test(prev); // a name pattern lists or searches, reads no file
    if (!patternArg && ((pathLike && SECRET_PATH.test(p)) || ((pathLike || word === raw0) && inKeplerData(p, at)))) return word;
    // a glob the shell expands to a secret file: unquoted in bash (quoted, it is a pattern for find/grep), either in
    // PowerShell, whose cmdlets expand a quoted wildcard too — but not as a search's own pattern argument
    const globbed = shell === "powershell" || word === raw0;
    if (globbed && !patternArg && !/^(--include|--exclude|--glob|-g)$/i.test(prev) && globNamesSecret(p)) return word;
    if (into) { at = path.isAbsolute(p) ? p : at && path.resolve(at, p); into = false; }
    else into = /^(cd|chdir|pushd|set-location|sl)$/i.test(word) || (word === "-C" && /^git(\.exe)?$/i.test(prev)); // not grep's -C 3
    prev = word;
  }
  return null;
}

// A strict run's shell as an allowlist (2026-12-03): the writes listed above missed what a read can be made to do —
// git's -c alias.x='!rm …', git grep -O, --output, find -delete, a command held in a variable, $(…), a cmdlet in a
// script block, a .Delete() on what Get-ChildItem returns. Every command of it — after ; && || | ( { and a newline, a
// loop's or condition's keyword taken off — must be one that reads. strictOutside(command) → the first piece that is
// none, or null.
const READ_COMMANDS = new Set([
  "rg", "grep", "egrep", "fgrep", "findstr", "cat", "head", "tail", "wc", "sort", "uniq", "cut", "tr", "nl", "tac", "comm", "column",
  "ls", "dir", "pwd", "cd", "pushd", "popd", "echo", "printf", "file", "stat", "du", "which", "where", "jq", "diff", "cmp", "basename",
  "dirname", "realpath", "test", "[", "true", "false", ":", "exit", "tree", "curl", "find", "sed", "xargs", "timeout", "terraform", "terragrunt", "git", "gh",
  "get-content", "gc", "type", "select-string", "sls", "get-childitem", "gci", "get-item", "gi", "get-itemproperty", "gp", "test-path",
  "resolve-path", "split-path", "join-path", "get-location", "gl", "set-location", "sl", "select-object", "select", "where-object", "?",
  "foreach-object", "%", "sort-object", "group-object", "group", "measure-object", "measure", "format-table", "ft", "format-list", "fl",
  "out-string", "out-null", "out-host", "convertfrom-json", "convertto-json", "convertfrom-csv", "get-date", "write-output", "write",
  "write-host", "get-filehash", "compare-object", "get-command", "gcm", "get-member", "gm", "get-unique", "select-xml",
  "invoke-restmethod", "irm", "invoke-webrequest", "iwr",
]);
const GIT_READS = new Set(["log", "show", "grep", "diff", "blame", "status", "rev-parse", "rev-list", "ls-files", "ls-tree", "cat-file", "ls-remote",
  "shortlog", "describe", "merge-base", "name-rev", "for-each-ref", "show-ref", "fetch", "whatchanged", "diff-tree", "range-diff",
  "cherry", "check-ignore", "check-attr", "count-objects", "version"]);
// A loop's or condition's keyword before a command, and the ones that stand alone (a block or a condition follows).
const KEYWORD_BEFORE = /^(if|elif|elseif|while|until|then|do|else|!)\s+/i;
const KEYWORD_ALONE = /^(if|elseif|else|fi|for|foreach|while|until|do|done|try|catch|finally|break|continue|@)$/i;
// After a value ($x, 'text', 42): PowerShell's operators only — `$c -rf src` runs $c in bash. -f is left out: `"rm" -f x`.
const PS_OP = /^(-[ci]?(eq|ne|gt|ge|lt|le|like|notlike|match|notmatch|contains|notcontains|in|notin|replace|split|join|and|or|xor|not|is|isnot|as|band|bor|bxor|shl|shr)|[-+*/%!]|\.\.)$/i;
// A value: a variable or its member, a member of what a bracket returned (`(Get-Content x).Count`), a quoted text, a
// number, a type or a static member — or a list of them ('a','b').
const VALUE = /^(\$[\w:]+(\.\w+|\[[^\]]*\])*(\+\+|--)?|(\.\w+|\[[^\]]*\])+|(['"])_*\5|\d[\w.]*|\[[\w.]+\](::\w+)?)$/;
// …or a piece of a string a PowerShell $(…) cut in two (`"_` before it, `__"` after).
const isValue = (w) => /^['"]?_*['"]?$/.test(w) || w.split(",").filter(Boolean).every((v) => VALUE.test(v));
// gh only where it reads (its writes the guard refuses for every run; these change a checkout or the owner's gh).
const GH_READS = /^(pr\s+(view|list|diff|checks|status)|issue\s+(view|list|status)|run\s+(view|list)|repo\s+view|release\s+(view|list)|workflow\s+(view|list)|search|api|status|browse\s+--no-browser)\b/i;
const ASSIGN = /^\$[\w:]+(\.\w+|\[[^\]]*\])*\s*[-+*/%]?=(?!=)\s*(.*)$/;
// .NET types a read may use, and the members that write, delete, start or download, whatever they are called on.
const SAFE_TYPE = /^(System\.)?(IO\.(File|Directory|Path)|Math|String|Regex|Text\.RegularExpressions\.Regex|DateTime|TimeSpan|Convert|Text\.Encoding|Environment|int|long|string|bool|datetime|regex|array|hashtable|pscustomobject)$/i;
const WRITE_MEMBER = /\.(Delete|MoveTo|CopyTo|Create\w*|AppendText|Open\w*|Write\w*|Append\w*|Kill|Start|Download\w*|Upload\w*|Invoke\w*|Encrypt|Decrypt|Set\w*|Remove\w*)\s*\(/i;

// The command with every quoted text blanked to "_" at the same length (a separator in a search term is none); null
// when a quote is left open. In bash a backslash escapes the next character outside single quotes, so \" opens no
// string and hides no separator (`echo \" ; rm …` runs rm); the escaped character is blanked with it. In PowerShell
// (ps) a $(…) in double quotes is code: kept as it is, its "$(" as "_(", so its commands are judged like any other.
function blankQuotes(cmd, ps = false) {
  let out = "", q = null, depth = 0;
  const subs = []; // the depths at which a $( in double quotes opened
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (q === "'") { out += ch === "'" ? ch : "_"; if (ch === "'") q = null; continue; }
    if (!ps && ch === "\\" && i + 1 < cmd.length && (q === null || '"$`\\\n'.includes(cmd[i + 1]))) { out += "\\_"; i++; continue; }
    if (q === '"') {
      if (ps && ch === "$" && cmd[i + 1] === "(") { out += "_("; i++; subs.push(depth++); q = null; continue; }
      out += ch === '"' ? ch : "_";
      if (ch === '"') q = null;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")" && --depth === subs.at(-1)) { subs.pop(); out += ch; q = '"'; continue; }
    out += ch;
    if (ch === '"' || ch === "'") q = ch;
  }
  return q || subs.length ? null : out;
}

function valueOnly(words) {
  let operand = false;
  for (const w of words) {
    if (PS_OP.test(w)) operand = true;
    else if (operand) operand = false;
    else return false;
  }
  return true;
}

// A variable first in a command is PowerShell's value, but bash runs what it holds: bash's own ($_ is the last argument,
// BASH_REMATCH a match, REPLY a read) and a for loop's are refused there — unless in a script block bash cannot parse
// (a `{ … }` without ; or a newline in it, as `% { $_.FullName }`).
const BASH_SET = /^(_|BASH\w*|REPLY|OPTARG|MAPFILE|COPROC\w*|READLINE\w*)$/;
// A bash variable set in the command (`R=billing-api; git -C $R log`): data, never the command (it joins the loop
// variables). Only a name no program reads: none of the environment's, and none a program looks for though unset — a
// pager, a diff driver, git's own, a loader's, the path.
const PROGRAM_READS = /^(GIT_|LD_|DYLD_|NODE_|SSH_|BASH|LESS|PYTHON|PERL|RUBY|JAVA_|DOTNET_|CURL_|RIPGREP_|XDG_|(HTTPS?|ALL|NO)_PROXY$|(MAN)?PAGER$|EDITOR$|VISUAL$|ENV$|IFS$|PS4$|PROMPT_COMMAND$|CDPATH$|PATH$|HOME$|SHELL$|TMPDIR$|TEMP$|TMP$)/i;
const inert = (name) => !PROGRAM_READS.test(name) && !Object.keys(process.env).some((k) => k.toUpperCase() === name.toUpperCase());
const BASH_ASSIGN = /^([A-Za-z_]\w*)=\S*(\s+|$)/;

// One command (blanked) and the same piece as written (for sed's script): the word it is refused by, or null.
// at: { loopVars, psBlock, ps } — the for loops' and assignments' variables of the whole command, whether this piece is
// in such a block, and whether the shell is PowerShell (where a variable first in a statement is a value, never run).
function commandOutside(seg, raw, at = {}) {
  let s = seg.trim(), r = raw.trim();
  for (let m; (m = KEYWORD_BEFORE.exec(s));) { s = s.slice(m[0].length); r = r.slice(m[0].length); }
  if (!s) return null;
  const loop = /^for\s+(\w+)\s+in\b/i.exec(s);
  if (loop) return !inert(loop[1]) ? `for ${loop[1]}` : /['"]/.test(s) ? "for … in with a quoted word" : null; // its words are data, its variable is set
  // bash's export: variables only (`export MSYS_NO_PATHCONV=1`), each a name no program reads
  if (/^export\s/.test(s)) {
    for (const w of s.split(/\s+/).slice(1)) { const name = w.split("=")[0]; if (!/^[A-Za-z_]\w*$/.test(name) || !inert(name)) return `export ${name}`; }
    return null;
  }
  for (let m; (m = BASH_ASSIGN.exec(s));) {
    if (!inert(m[1])) return `${m[1]}=`;
    s = s.slice(m[0].length); r = r.slice(m[0].length);
  }
  if (!s) return null;
  const held = /^\$(\w+)/.exec(s)?.[1];
  if (held && !at.ps && !at.psBlock && (BASH_SET.test(held) || at.loopVars?.has(held))) return `$${held}`;
  const assign = ASSIGN.exec(s);
  if (assign) {
    // PowerShell sets the environment itself: $env:GIT_PAGER='rm' is bash's refused assignment in other spelling
    const envSet = /^\$env:(\w+)/i.exec(s)?.[1];
    if (envSet && !inert(envSet)) return `$env:${envSet}=`;
    return assign[2] ? commandOutside(assign[2], r.slice(r.length - assign[2].length), { ...at, rhs: true }) : null;
  }
  const words = s.split(/\s+/), first = words[0], name = first.toLowerCase().replace(/\.exe$/, "");
  // PowerShell's operator after a bracket works on what it returned (`(Get-Content x) -join ','`): values, no command.
  if (at.ps && at.afterBracket && PS_OP.test(first)) return valueOnly(words) ? null : first;
  if (KEYWORD_ALONE.test(first) && (words.length === 1 || /^\d?</.test(words[1]))) return null; // `done < list` reads it
  // A quoted word or a variable first in a command is PowerShell's value but bash's program ("./deploy.sh", "$R"): a
  // value only in PowerShell, in a block bash cannot parse, or as what a PowerShell assignment gives ($r = "C:/x").
  if (!at.ps && !at.psBlock && !at.rhs && /^["'$]/.test(first)) return first;
  if (isValue(first)) return valueOnly(words.slice(1)) ? null : first;
  if (!READ_COMMANDS.has(name)) return first;
  const args = words.slice(1);
  switch (name) {
    case "git": {
      let i = 0;
      while (i < args.length && args[i].startsWith("-")) {
        if (/^(-c|--config-env|--exec-path)/.test(args[i])) return `git ${args[i]}`;
        i += /^(-C|--git-dir|--work-tree|--namespace)$/.test(args[i]) ? 2 : 1;
      }
      const sub = (args[i] ?? "").toLowerCase(), rest = args.slice(i + 1);
      if (!GIT_READS.has(sub) && !LISTS[sub]?.(rest)) return `git ${sub}`;
      // --textconv and cat-file --filters run a driver from the repo's config; fetch --recurse-submodules writes them
      const runs = rest.find((a) => /^(--output|--ext-diff|--textconv|--filters|--upload-pack|--exec)(=|$)/.test(a) || (sub === "grep" && /^(-O|--open-files-in-pager)/.test(a)) || (sub === "fetch" && (a === "-u" || /^--recurse-submodules/.test(a))));
      return runs ? `git ${sub} ${runs}` : null;
    }
    case "gh": {
      if (!GH_READS.test(args.join(" "))) return `gh ${args.slice(0, 2).join(" ")}`;
      // --hostname sends the owner's token to that host; --web opens a browser; --cache writes the answer to disk
      const bad = args.find((a) => /^(--hostname|--web|--cache)(=|$)/.test(a));
      return bad ? `gh ${bad}` : null;
    }
    case "find": return args.find((a) => /^-(delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/.test(a)) ?? null;
    // its streams into nothing or each other (2>/dev/null, 2>&1) as cat's and head's; into a file never
    case "sed": return /^sed\s+-n\s+(['"]?)([\d$]+(,[\d$]+)?p(;[\d$]+(,[\d$]+)?p)*|\/[^/]*\/(,\/[^/]*\/)?p)\1(\s+[^\s;|&<>]+)*(\s+[12*]?>\s*(&[12]|\/dev\/null|\$null|nul))*$/.test(r) ? null : "sed";
    case "sort": return args.find((a) => /^(-o|-T|--output|--compress-program|--temporary-directory)/.test(a)) ?? null; // a program, an output, a temp folder
    // --pre and --hostname-bin run a program; --hidden/--no-ignore/-u lift the ignore rules that keep .env unread;
    // --search-zip runs a decompressor on every archive
    case "rg": return args.find((a) => /^--(pre|hostname-bin)(=|$)/.test(a) || /^--(hidden|no-ignore\w*|search-zip|unrestricted)$/.test(a) || /^-[a-zA-Z]*u/.test(a)) ?? null;
    case "tree": return args.find((a) => /^(-o|--output)/.test(a)) ?? null; // -o writes the listing to a file
    case "file": return args.find((a) => /^(-[a-zA-Z]*C|--compile)/.test(a)) ?? null; // -C compiles a magic file to disk
    case "jq": return /(^|[^\w.-])env\b|\$ENV\b/.test(r) ? "jq env" : null; // jq's env/$ENV is the whole environment, tokens included
    case "printf": return args.includes("-v") ? "printf -v" : null; // bash: into a variable
    case "select": return args[1]?.toLowerCase() === "in" ? "select … in" : null; // bash's loop, not Select-Object
    case "uniq": return args.filter((a) => !a.startsWith("-")).length > 1 ? "uniq <in> <out>" : null;
    case "terraform": case "terragrunt": return /^\S+\s+(-chdir=\S+\s+)?(version|-version|validate)\b/i.test(s) ? null : name;
    case "foreach-object": case "%": return args.find((a) => !/^-(Process|Begin|End)$/i.test(a)) ?? null; // a block, never -MemberName
    case "xargs": { const i = args.findIndex((a) => !a.startsWith("-")); return i < 0 ? null : commandOutside(args.slice(i).join(" "), args.slice(i).join(" "), at); }
    case "timeout": { // the command it runs is judged: timeout [-s SIG] [-k N] DURATION command…
      let i = 0;
      while (i < args.length && args[i].startsWith("-")) i += /^(-s|-k|--signal|--kill-after)$/.test(args[i]) ? 2 : 1;
      if (!/^\d+(\.\d+)?[smhd]?$/.test(args[i] ?? "")) return "timeout";
      const rest = args.slice(i + 1).join(" ");
      return rest ? commandOutside(rest, rest, at) : null;
    }
    default: return null;
  }
}

// shell: "powershell", "bash", or null when unknown (judged as bash, the stricter): bash runs a $(…) wherever it stands,
// an argument's included, so there it is refused; PowerShell's in a string is judged as code.
export function strictOutside(command, { shell = null } = {}) {
  const cmd = String(command ?? ""), ps = shell === "powershell";
  if (cmd.includes("`")) return "`…`";
  if (!ps && cmd.includes("$(")) return "$(…)";
  let s = blankQuotes(cmd, ps);
  if (s === null) return "an open quote";
  if (/&/.test(s.replace(/&&|>&|&>/g, ""))) return "&";
  if (/\/dev\/(tcp|udp)\//.test(s)) return "/dev/tcp"; // bash's socket: a network read or send, no file
  for (const [, type] of s.matchAll(/\[([\w.]+)\]::/g)) if (!SAFE_TYPE.test(type)) return `[${type}]`;
  const member = WRITE_MEMBER.exec(s);
  if (member) return member[0].slice(0, -1);
  if (/\$\{[^}]*=/.test(s)) return "${…=…}"; // bash assigns in it
  // PowerShell's engine: its ExpandString runs a $(…) and reads a $env: that single quotes hid from the checks — by any
  // of its names ($global:, the variable: drive, quoted), so judged as written
  const engine = /\bExecutionContext\b|\bvariable:|\.(?:ExpandString|NewScriptBlock)\s*\(/i.exec(cmd);
  if (engine) return /ExecutionContext/i.test(engine[0]) ? "$ExecutionContext" : engine[0].replace(/\s*\($/, "");
  // ${name} is a variable, not a block; foreach's own variable is no command
  s = s.replace(/\$\{([^}]*)\}/g, (_, v) => `$${v}  `).replace(/(\bforeach\s*\(\s*)(\$\w+\s+in)(?=\s)/gi, (_, a, b) => a + " ".repeat(b.length));
  const loopVars = new Set([...s.matchAll(/\bfor\s+(\w+)\s+in\b|(?:^|[;&|\n({]\s*|\s)([A-Za-z_]\w*)=/gi)].map((m) => m[1] ?? m[2]));
  const close = new Map(), open = [];
  for (const m of s.matchAll(/[{}]/g)) if (m[0] === "{") open.push(m.index); else if (open.length) close.set(open.pop(), m.index);
  const blocks = [];
  let at = 0, prev = "";
  for (const m of [...s.matchAll(/&&|\|\||[;\n|(){}]/g), { index: s.length, 0: "" }]) {
    const top = blocks.at(-1);
    const psBlock = top !== undefined && close.has(top) && !/;|\n|&&|\|\|/.test(s.slice(top + 1, close.get(top)));
    // A bracket right after a word is a call's arguments or foreach's condition (ReadAllText("a"), foreach ($f in $x)):
    // values, and in bash a syntax error, nothing run. One opening a command is bash's subshell, judged as any.
    const opener = at > 0 && s[at - 1] === "(" ? s.slice(0, at - 1) : null;
    const rhs = opener !== null && (/[\w\]]$/.test(opener) || /\b(foreach|elseif|switch)\s*$/i.test(opener));
    const off = commandOutside(s.slice(at, m.index), cmd.slice(at, m.index), { loopVars, psBlock, ps, rhs, afterBracket: prev === ")" });
    if (off) return off;
    if (m[0] === "{") blocks.push(m.index); else if (m[0] === "}") blocks.pop();
    at = m.index + m[0].length;
    prev = m[0];
  }
  return null;
}

// A recursive content read (2026-12-18): secretRead judges named paths, but a walk reads files nobody named —
// `grep -r token .` reads the checkout's .env, `find ~ -type f | xargs cat` everything, `Get-ChildItem -Recurse |
// Get-Content` the same in PowerShell. The rule: a walk that reads content must be filtered — by tracked/ignore
// rules (git grep, rg: their --no-index/--untracked/--hidden spellings lift the filter and are refused) or by a
// name pattern that cannot name a secret (grep --include='*.cs', find -name '*.cs', -Filter *.cs). An unfiltered
// walk is refused, and a walk's root stays in the run's folder (cwd, the folder the repos live under) or in a
// checkout of its own (an atlas group under another root): `rg token ~/.config` is no checkout search, and rg's
// ignore filter vouches for nothing outside one. Listing names alone (find, Get-ChildItem -Recurse, ls -R) stays a
// read; it is the reader behind the enumeration that is judged.
const CONTENT_READERS = new Set(["cat", "head", "tail", "grep", "egrep", "fgrep", "sed", "jq", "get-content", "gc", "type", "select-string", "sls"]);
const safeNamePattern = (p) => typeof p === "string" && p !== "" && !globNamesSecret(p) && !SECRET_PATH.test(p);
const unquote = (w) => w.replace(/^['"]|['"]$/g, "");
// The words of a segment as written, quoted text kept (a pattern is judged): blanked and raw share their offsets.
function segmentWords(blank, raw) {
  return [...blank.matchAll(/\S+/g)].map((m) => unquote(raw.slice(m.index, m.index + m[0].length)));
}
function expandHome(w) {
  const home = os.homedir();
  if (w === "~" || w === "$HOME" || w === "$env:USERPROFILE" || w === "%USERPROFILE%") return home;
  return w.replace(/^~(?=[\\/])/, home).replace(/^\$HOME(?=[\\/])/, home).replace(/^\$env:USERPROFILE(?=[\\/])/i, home);
}
const foldCase = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
function insideDir(p, dir) {
  const f = foldCase(path.resolve(p)), d = foldCase(path.resolve(dir));
  return f === d || f.startsWith(d + path.sep);
}
// A walk's root outside the run's folder and outside any checkout: the home folder or a filesystem root always
// (a walk of everything), a variable never (its value is not judged here — a named secret in it secretRead caught).
function walkOutside(root, at, cwd) {
  // the home folder's spellings first: $HOME and $env:USERPROFILE are no variable left unjudged
  const named = root && expandHome(root);
  if (!named || named.includes("$")) return false;
  const resolved = path.resolve(at ?? cwd ?? process.cwd(), named.replace(/[*?[\]].*$/, "") || ".");
  const home = os.homedir();
  if (foldCase(resolved) === foldCase(home) || resolved === path.parse(resolved).root) return true;
  if (!cwd || insideDir(resolved, cwd)) return false;
  for (let d = resolved; ; d = path.dirname(d)) { // a checkout of its own (an atlas group under another root)
    if (fs.existsSync(path.join(d, ".git"))) return false;
    if (d === path.dirname(d) || foldCase(d) === foldCase(home)) return true;
  }
}
// Positional words and the values of the flags that take one, for a search command's operands.
function operands(args, valueFlags) {
  const positional = [], values = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i], eq = /^--?([\w-]+)=(.*)$/.exec(a);
    if (eq && valueFlags.has(eq[1].toLowerCase())) (values[eq[1].toLowerCase()] ??= []).push(unquote(eq[2]));
    else if (/^-/.test(a) && a !== "-" && valueFlags.has(a.replace(/^-+/, "").toLowerCase())) (values[a.replace(/^-+/, "").toLowerCase()] ??= []).push(unquote(args[++i] ?? ""));
    else if (!/^-/.test(a) || a === "-") positional.push(a);
  }
  return { positional, values };
}

export function recursiveRead(command, { shell = null, cwd = null } = {}) {
  const cmd = String(command ?? ""), ps = shell === "powershell";
  const blank = blankQuotes(cmd, ps) ?? cmd;
  let at = cwd, pending = null; // an enumeration a later reader would consume: { filtered, roots }
  const segments = [];
  let from = 0;
  for (const m of blank.matchAll(/&&|\|\||;|\r?\n|\|/g)) { segments.push([blank.slice(from, m.index), cmd.slice(from, m.index)]); from = m.index + m[0].length; }
  segments.push([blank.slice(from), cmd.slice(from)]);

  // One segment's words → a refusal, or null; sets pending/at as it goes. xargs/timeout judge what they run.
  function judgeSegment(words) {
    let w = [...words];
    while (w.length && KEYWORD_BEFORE.test(`${w[0]} `)) w = w.slice(1);
    while (w.length && /^[A-Za-z_]\w*=/.test(w[0])) w = w.slice(1);
    // PowerShell's assignment ($f = Get-ChildItem -Recurse): what it enumerates a later reader of $f consumes
    if (ps && w.length > 2 && /^\$\w+$/.test(w[0]) && w[1] === "=") w = w.slice(2);
    if (!w.length) return null;
    const name = w[0].toLowerCase().replace(/\.exe$/, ""), args = w.slice(1);
    if (name === "cd" || name === "chdir" || name === "pushd" || name === "set-location" || name === "sl") {
      const dir = args.find((a) => !a.startsWith("-"));
      if (dir && !dir.includes("$")) at = path.resolve(at ?? cwd ?? process.cwd(), expandHome(dir));
      return null;
    }
    if (name === "timeout" || name === "xargs") {
      let i = 0;
      while (i < args.length && args[i].startsWith("-")) i += /^(-s|-k|--signal|--kill-after|-I|-n|-P|-d|-E|-a|--replace|--max-args|--max-procs|--delimiter|--eof|--arg-file)$/.test(args[i]) ? 2 : 1;
      if (name === "timeout" && /^\d+(\.\d+)?[smhd]?$/.test(args[i] ?? "")) i++;
      const inner = args.slice(i);
      if (!inner.length) return null;
      if (name === "xargs" && pending && CONTENT_READERS.has(inner[0].toLowerCase().replace(/\.exe$/, ""))) {
        const bad = consumeEnumeration();
        if (bad) return bad;
      }
      return judgeSegment(inner);
    }
    // An enumeration: find, a recursive or plain listing, git's untracked list. Filtered by a name pattern that
    // cannot name a secret, or by tracked/ignore rules (git ls-files, rg --files), a reader behind it may read.
    if (name === "find") {
      const roots = [], patterns = [];
      for (let i = 0; i < args.length; i++) {
        if (/^-(name|iname|path|ipath)$/.test(args[i])) patterns.push(args[++i]);
        else if (!args[i].startsWith("-") && !patterns.length && !args.slice(0, i).some((a) => a.startsWith("-"))) roots.push(args[i]);
      }
      pending = { filtered: patterns.length > 0 && patterns.every(safeNamePattern), roots: roots.length ? roots : ["."] };
      return null;
    }
    if ((name === "get-childitem" || name === "gci" || name === "dir" || (name === "ls" && ps))) {
      const { positional, values } = operands(args, new Set(["path", "literalpath", "filter", "include", "exclude", "depth", "attributes"]));
      const patterns = [...(values.filter ?? []), ...(values.include ?? []).flatMap((v) => v.split(","))];
      const roots = [...(values.path ?? []), ...(values.literalpath ?? []), ...positional];
      pending = { filtered: patterns.length > 0 && patterns.every(safeNamePattern), roots: roots.length ? roots : ["."] };
      // the same segment reading what it lists: Get-Content (Get-ChildItem -Recurse)
      return null;
    }
    if (name === "ls" && !ps) {
      const { positional } = operands(args, new Set());
      pending = { filtered: positional.length > 0 && positional.every((p) => /[*?[]/.test(p) && safeNamePattern(p)), roots: positional.length ? positional : ["."] };
      return null;
    }
    if (name === "git") {
      let i = 0, gitDir = null;
      while (i < args.length && args[i].startsWith("-")) { if (args[i] === "-C") gitDir = args[i + 1]; i += /^(-C|--git-dir|--work-tree|--namespace)$/.test(args[i]) ? 2 : 1; }
      const sub = (args[i] ?? "").toLowerCase(), rest = args.slice(i + 1);
      if (sub === "grep" && rest.some((a) => /^--(no-index|untracked|no-exclude-standard)(=|$)/.test(a))) return "git grep --no-index";
      if (sub === "ls-files") {
        if (rest.some((a) => /^--(others|ignored)(=|$)/.test(a))) return "git ls-files --others";
        pending = { filtered: true, roots: [gitDir ?? "."] };
      }
      return null;
    }
    if (name === "grep" || name === "egrep" || name === "fgrep") {
      const recursive = args.some((a, i) => /^--(recursive|directories=recurse)$/.test(a) || /^-[a-zA-Z]*[rR]/.test(a)
        || (/^(--directories|-d)$/.test(a) && args[i + 1] === "recurse"));
      if (recursive) {
        const { positional, values } = operands(args, new Set(["include", "exclude", "exclude-dir", "e", "f", "m", "a", "b", "c", "d", "context", "max-count"]));
        const includes = values.include ?? [];
        if (!includes.length || !includes.every(safeNamePattern)) return `${name} -r`;
        const roots = positional.slice(values.e || values.f ? 0 : 1);
        if ((roots.length ? roots : ["."]).some((r) => walkOutside(r, at, cwd))) return `${name} -r outside the run's folder`;
        return null;
      }
    }
    if (name === "findstr" && args.some((a) => /^\/s$/i.test(a))) {
      const files = args.filter((a) => !a.startsWith("/"));
      const patterns = files.slice(1);
      if (!patterns.length || !patterns.every((p) => /[*?[]/.test(p) && safeNamePattern(p))) return "findstr /s";
      if (patterns.some((p) => walkOutside(p, at, cwd))) return "findstr /s outside the run's folder";
      return null;
    }
    if (name === "rg") {
      if (args.some((a) => /^(-[a-zA-Z]*L|--follow)$/.test(a))) return "rg --follow";
      const { positional, values } = operands(args, new Set(["e", "regexp", "f", "file", "g", "glob", "iglob", "t", "type", "type-not", "a", "b", "c", "m", "max-count", "max-depth", "max-filesize", "j", "threads", "encoding", "replace", "ignore-file", "pre", "hostname-bin"]));
      const globs = [...(values.g ?? []), ...(values.glob ?? []), ...(values.iglob ?? [])];
      if (globs.some((g) => !g.startsWith("!") && !safeNamePattern(g.replace(/^\*\*\//, "")))) return "rg --glob";
      const files = args.some((a) => a === "--files");
      const roots = positional.slice(values.e || values.regexp || values.f || values.file || files ? 0 : 1);
      if ((roots.length ? roots : ["."]).some((r) => walkOutside(r, at, cwd))) return "rg outside the run's folder";
      if (files) pending = { filtered: true, roots: roots.length ? roots : ["."] };
      return null;
    }
    if (name === "diff" && args.some((a) => /^--recursive$/.test(a) || /^-[a-zA-Z]*[rR]/.test(a))) return "diff -r";
    if ((name === "select-string" || name === "sls") && args.some((a) => /^-(r|rec\w*)$/i.test(a))) return "Select-String -Recurse";
    // A script block reading each enumerated file: % { Get-Content $_.FullName }, or .NET's [IO.File]::ReadAll…($_)
    if ((name === "%" || name === "foreach-object") && pending
      && args.some((a) => CONTENT_READERS.has(a.toLowerCase()) || /\[(System\.)?IO\.File\]::(Read|Open)/i.test(a))) return consumeEnumeration();
    // A reader consuming an enumeration: no named file of its own, or a variable for one.
    if (pending && CONTENT_READERS.has(name)) {
      const { positional, values } = operands(args, new Set(["path", "literalpath", "pattern", "n", "context", "include", "exclude"]));
      const named = [...(values.path ?? []), ...(values.literalpath ?? []),
        ...positional.slice(name === "grep" || name === "egrep" || name === "fgrep" || name === "select-string" || name === "sls" || name === "sed" || name === "jq" ? 1 : 0)]
        .filter((p) => p !== "-" && !p.startsWith("$"));
      if (!named.length) return consumeEnumeration();
    }
    return null;
  }
  function consumeEnumeration() {
    const e = pending;
    pending = null;
    if (!e.filtered) return "a walk that reads every file it finds";
    if (e.roots.some((r) => walkOutside(r, at, cwd))) return "a walk outside the run's folder";
    return null;
  }

  for (const [blankSeg, rawSeg] of segments) {
    const words = segmentWords(blankSeg, rawSeg).map((w) => w.replace(/^[({]+/, "").replace(/[)}]+$/, ""));
    // An enumeration and its reader in one segment: Get-Content (Get-ChildItem -Recurse), % { Get-Content $_ }
    const enumAt = words.findIndex((w) => /^(find|get-childitem|gci)$/i.test(w));
    if (enumAt >= 0 && words.some((w, i) => i !== enumAt && CONTENT_READERS.has(w.toLowerCase()))) {
      const bad = judgeSegment(words.slice(enumAt));
      if (bad) return bad;
      const consumed = consumeEnumeration();
      if (consumed) return consumed;
      continue;
    }
    const bad = judgeSegment(words);
    if (bad) return bad;
  }
  return null;
}

// shell: the shell the command runs in ("powershell" or "bash"), for a strict run's allowlist; null judges it as bash.
// cwd: the run's folder, where a strict command's relative paths are (its secret check).
export function guard(command, mainCheckout = null, { readOnly = false, shell = null, cwd = null } = {}) {
  const cmd = String(command ?? "");
  if (mainCheckout) {
    const main = mainCheckout.replace(/[\\/]+$/, "").replace(/[\\/]/g, "[\\\\/]").replace(/[.*+?^${}()|]/g, "\\$&");
    if (new RegExp(`${main}(?![\\w-])`, "i").test(cmd)) return "work in your own worktree only; the main checkout is the owner's";
  }
  // Paid evals (dotnet run --project eval) spend the owner's own API money on
  // every run — only with their yes, asked with a deck card.
  if (/\bdotnet(?:\.exe)?\s+run\b[^|;&\n]*\beval\b/i.test(cmd) || (/\bcd\s+["']?[^\s"';&|]*\beval\b/i.test(cmd) && /\bdotnet(?:\.exe)?\s+run\b/i.test(cmd))) {
    return "no paid evals: every run costs the owner real money; ask first with handoff_card";
  }
  // A run's commits carry no AI attribution, whichever agent writes them (Copilot adds a trailer by default).
  // The whole command: a heredoc message puts the trailer on a line of its own.
  if (/\bgit(?:\.exe)?\b[^\n]*\bcommit\b/i.test(cmd) && /co-authored-by|--trailer\b|generated with/i.test(cmd)) {
    return "no AI attribution in commits: no Co-authored-by or other trailers";
  }
  if (readOnly === "strict") {
    const secret = secretRead(cmd, { shell, cwd });
    if (secret) return `this run reads the owner's own checkouts, never a secret: ${secret} — read tickets and pages with the Jira and Confluence tools`;
    const walk = recursiveRead(cmd, { shell, cwd });
    if (walk) return `this run reads the owner's own checkouts, never a secret: ${walk} reads files nobody named, secrets included — search with rg or git grep, or name a pattern no secret matches (--include='*.cs', -name '*.cs', -Filter *.cs)`;
    const off = strictOutside(cmd, { shell });
    if (off) return `this run reads the owner's own checkouts: ${off} is no read it may run — read with git log, git show, git grep, rg, Get-Content, Select-String`;
  }
  // Split where the shell splits, judged as written: a | in a search term is no pipe (2026-12-12: `git grep -E
  // "a|<TargetFramework>"` cut there read the `>` as a redirect).
  const blank = blankQuotes(cmd, shell === "powershell") ?? cmd, parts = [];
  let from = 0;
  for (const m of blank.matchAll(/&&|\|\||;|\r?\n|\|/g)) { parts.push(cmd.slice(from, m.index)); from = m.index + m[0].length; }
  parts.push(cmd.slice(from));
  for (const part of parts) {
    const s = part.trim();
    const prComment = readOnly === "comment" && /\bgh(?:\.exe)?\s+pr\s+comment\b/i.test(s);
    const git = gitCalls(s);
    if (readOnly && (git.some((g) => GIT_WRITES.has(g.sub))
      || (!prComment && /\bgh(?:\.exe)?\s+(pr|issue)\s+(create|comment|review|edit|close|merge|ready)\b/i.test(s)))) {
      return "this run only reads: no commits, pushes or PR and issue writes — report in your final message";
    }
    if (readOnly === "strict" && (git.some(changesRepo) || strictWrites(s))) {
      return "this run reads the owner's own checkouts: nothing that changes a repo or a file — read with git show, git log, git grep";
    }
    if (git.some((g) => g.sub === "push")) { // the subcommand, not the word: `git config remote.origin.push` reads
      // Its output redirected (2>&1, *>&1, >push.log) is still the same push: the redirect is no ref.
      const words = s.replace(/\s[*\d]?>.*$/, "").split(/\s+/);
      const after = words.slice(words.findIndex((w) => /^push$/i.test(w)) + 1);
      // A rebased agent branch goes with --force-with-lease (it refuses to overwrite commits it
      // has not seen); a bare force, a +refspec, deletes and bulk pushes never.
      if (after.some((w) => (/^(--force.*|-f|--delete|-d|--mirror|--all|--tags|--prune)$/.test(w) && !/^--force-with-lease(=.*)?$/.test(w)) || w.startsWith("+"))) {
        return "no force, delete or bulk pushes (a rebased agent branch goes with --force-with-lease)";
      }
      const refs = after.filter((w) => !w.startsWith("-"));
      if (refs.length !== 2 || refs[0] !== "origin" || !/^agent\/[\w./-]+$/.test(refs[1])) {
        return "push only an agent branch, explicitly: git push -u origin agent/<name>";
      }
    }
    if (/\bgh(?:\.exe)?\s+pr\s+(merge|ready|close|reopen|edit\s+.*--base)\b/i.test(s)) return "merging and un-drafting PRs is the owner's call";
    if (/\bgh(?:\.exe)?\s+(release|workflow\s+(run|enable|disable)|repo\s+(delete|edit|rename|archive)|secret|variable|ruleset)\b/i.test(s)) {
      return "no releases, workflow runs or repository settings";
    }
    if (/\bgh(?:\.exe)?\s+api\b/i.test(s) && ghApiWrites(s)) return "no GitHub API writes";
  }
  // Cloud CLIs, judged on the command with its quoted text blanked and split there: "func azure" in a search term is
  // text, and a | inside one is no pipe (2026-12-11: `git grep -E "zip|func azure"` was refused as a deployment).
  for (const part of (blankQuotes(cmd, shell === "powershell") ?? cmd).split(/&&|\|\||;|\r?\n|\|/)) {
    const s = part.trim();
    if ((/^(az|swa|terraform|terragrunt|wrangler)(?:\.cmd|\.exe)?\s/i.test(s) && !IAC_OFFLINE.test(s)) || /\bfunc(?:\.exe)?\s+azure\b/i.test(s) || /\bnpx\s+(swa|wrangler)\b/i.test(s)) {
      return "no cloud CLIs or deployments; the pipeline deploys what the owner merges";
    }
  }
  return null;
}
