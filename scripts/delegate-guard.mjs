// What an unattended agent run may not run in a shell (assistant/runs.js on Claude, assistant/agents/fence.js on
// ACP): a push goes only to an agent/ branch, nothing merges, releases or deploys, and the main checkout (when one is
// passed) stays untouched. The owner's user settings allow `git *`, so this guard is the real limit.

const GIT_PUSH = /\bgit(?:\.exe)?\b.*\bpush\b/i;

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
  config: (a) => a.some((w) => /^(--get|--get-all|--get-regexp|--list|-l)$/.test(w)) && !a.some((w) => /^(--unset|--unset-all|--add|--replace-all|--rename-section|--remove-section|-e|--edit)$/.test(w)),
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
// install or a build in the checkout, sed in place, an output redirected into a file.
const OTHER_WRITES = [
  /\[(System\.)?IO\.(File|Directory)\]::\s*(Write|Append|Create|Delete|Move|Copy|Replace|Encrypt|Decrypt|SetAttributes|OpenWrite)/i,
  /\s-OutFile\b/i,
  /\bwget(\.exe)?\b/i,
  /\bcurl(\.exe)?\b.*\s(-[a-zA-Z]*[oOTdDF]\b|--output\b|--remote-name\b|--data\b|--form\b|--upload-file\b|--dump-header\b)/,
  /\bcurl(\.exe)?\b.*\s(-X|--request)\s*['"]?(post|put|patch|delete)\b/i,
  /\b(Invoke-RestMethod|Invoke-WebRequest|irm|iwr)\b.*\s-Method\s+['"]?(post|put|patch|delete|merge)\b/i,
  /\b(npm|pnpm|yarn)(\.cmd)?\s+(install|i|ci|add|update|up|remove|rm|uninstall|link|run|exec|dlx)\b|\bnpx\b/i,
  /\b(pip3?|pipx|uv)\s+(install|uninstall|sync|add)\b/i,
  /\bdotnet(\.exe)?\s+(build|restore|publish|run|test|new|add|remove|tool|pack|clean)\b/i,
  /\bsed\b[^|]*\s(-[a-zA-Z]*i|--in-place)\b/,
  /(^|[^<>=!2-])>{1,2}(?!\s*(&|\$null|\/dev\/null|nul\b))/i,
];
export function strictWrites(segment) {
  const bare = segment.replace(/"[^"]*"|'[^']*'/g, '""');
  return FILE_WRITES.test(bare) || OWN_CODE_OR_ALIAS.test(segment) || OTHER_WRITES.some((r) => r.test(segment));
}

export function guard(command, mainCheckout = null, { readOnly = false } = {}) {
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
  for (const part of cmd.split(/&&|\|\||;|\r?\n|\|/)) {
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
    if (GIT_PUSH.test(s)) {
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
    if ((/^(az|swa|terraform|terragrunt|wrangler)(?:\.cmd|\.exe)?\s/i.test(s) && !IAC_OFFLINE.test(s)) || /\bfunc(?:\.exe)?\s+azure\b/i.test(s) || /\bnpx\s+(swa|wrangler)\b/i.test(s)) {
      return "no cloud CLIs or deployments; the pipeline deploys what the owner merges";
    }
  }
  return null;
}
