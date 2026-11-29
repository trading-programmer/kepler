// Git: the orbit's Git station, a repo manager with sync jobs. Every repo under the workspace's repo folders on the
// left — its branch, how far from its upstream, its uncommitted files, how its sync went —; the one picked in the
// middle — its branches (checkout, new, delete, on the remote too), history, changes, stashes and its sync (switches,
// the log, Restore) —; what was picked in it on the right. Fetch, Pull and Push in the head. Kepler does the git (git/
// in its repo, /api/git); this page asks through the host (orbit:git → orbit:gitReply, by req). Its style:
// media/git.css.
//
// mountGit({ root, post, active }): root the station's element (a .gx); post(message) to the host; active() whether it
// shows. It returns { render, receive(reply), escape() }.
function mountGit({ root, post, active }) {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ICON = {
    branch: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="4.5" cy="3.5" r="1.7"/><circle cx="4.5" cy="12.5" r="1.7"/><circle cx="11.5" cy="5.5" r="1.7"/><path d="M4.5 5.2v5.6M11.5 7.2c0 2.6-3.5 2.3-6 4"/></svg>',
    cur: '<svg width="13" height="13" viewBox="0 0 16 16"><circle cx="8" cy="8" r="4.5" fill="currentColor"/></svg>',
    remote: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M4.5 12.5h7a3 3 0 0 0 .4-6 4 4 0 0 0-7.7-.9A3.4 3.4 0 0 0 4.5 12.5z"/></svg>',
    box: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M2.5 5.5h11v8h-11zM2 2.5h12v3H2zM6.5 8h3"/></svg>',
    folder: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M2 4.5h4l1.5 1.5H14v6.5H2z"/></svg>',
    tag: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M2.5 2.5h5.5l5.5 5.5-5.5 5.5-5.5-5.5z"/><circle cx="5.5" cy="5.5" r="1"/></svg>',
  };
  const keep = { get: (k) => { try { return localStorage.getItem(`kepler.git.${k}`); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(`kepler.git.${k}`, v); } catch { /* not kept */ } } };
  const ago = (iso) => {
    const ms = Date.now() - Date.parse(iso);
    if (!iso || !(ms >= 0)) return "";
    const m = Math.round(ms / 60_000);
    return m < 1 ? "now" : m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
  };
  const hhmm = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const day = (iso) => { const d = new Date(iso); return d.toDateString() === new Date().toDateString() ? hhmm(iso) : `${d.toLocaleDateString([], { day: "2-digit", month: "2-digit" })} ${hhmm(iso)}`; };
  const ab = (a, b) => (a || b ? `<span class="gx-ab">${a ? `<span class="up">↑${a}</span>` : ""}${a && b ? " " : ""}${b ? `<span class="down">↓${b}</span>` : ""}</span>` : "");
  const hostOf = (url) => /^[a-z]+:\/\/(?:[^@/]+@)?([^/:]+)/i.exec(url ?? "")?.[1] ?? /^(?:[^@/]+@)?([^:/]{2,}):/.exec(url ?? "")?.[1] ?? "";

  // ── the host: a call to /api/git/…, answered by its req ──
  let seq = 0;
  const pending = new Map();
  const call = (method, path, body) => new Promise((ok, fail) => { const req = ++seq; pending.set(req, { ok, fail }); post({ type: "orbit:git", req, method, path, body }); });
  const q = (path, params) => `${path}?${new URLSearchParams(params)}`;

  // ── what the station holds ──
  let repos = null, syncInfo = null, picked = keep.get("repo"), repo = null, tab = "branches", sel = null, cmp = null, events = null, listErr = null;
  let reading = false; // Kepler reads repos' lines behind its answer: ask again soon
  let cleaning = false; // Clean up gone: the check under way
  // History: the commits as loaded (key: of which repo, ref, search, first-parent), the commit picked, the file
  // picked in it, that file's diff.
  let hist = { key: null, ref: keep.get("histRef") || "HEAD", q: "", firstParent: false, commits: [], more: false, loading: false, error: null };
  let commitSel = null, commitData = null, fileSel = null, diffData = null, histTimer = null;
  // Changes: the working tree and the index as last read, the file picked (its side: unstaged, staged,
  // conflict), its diff and its hunks' text (a hunk goes back to Kepler as the page saw it), the message being written
  // per repo, Amend.
  let chg = null, chgSel = null, chgDiff = null, chgHunks = [], amend = false;
  const drafts = new Map();
  // Stashes: the list, the stash picked, its files, the file picked and its diff.
  let stashList = null, stashSel = null, stashFiles = null, stashFile = null, stashDiffData = null;
  const folded = new Set((() => { try { return JSON.parse(keep.get("folded") ?? "[]"); } catch { return []; } })());
  let filter = "", chip = "all", busy = null, toast = null, toastTimer = null, modal = null, built = false;
  const painted = new WeakMap();
  const paint = (el, html) => { if (painted.get(el) === html) return; painted.set(el, html); el.innerHTML = html; };

  function build() {
    root.innerHTML = `<aside class="gx-repos" aria-label="Repositories">
        <div class="gx-rhead"><h2>Repositories</h2><input type="search" data-filter placeholder="Filter repos…" aria-label="Filter repos"><div class="gx-chips" role="group" aria-label="Show"></div></div>
        <div class="gx-rlist" role="listbox" aria-label="Repositories"></div><div class="gx-syncbar"></div></aside>
      <main class="gx-main"><div class="gx-top"></div><div class="gx-pane"></div><div class="gx-wide" hidden></div></main>
      <aside class="gx-detail" aria-label="Details"><div class="gx-dhead"></div><div class="gx-dbody"></div></aside>
      <div class="gx-toast" role="status" hidden></div><div class="gx-modal" hidden></div>`;
    root.querySelector("[data-filter]").addEventListener("input", (e) => { filter = e.target.value.trim().toLowerCase(); drawRepos(); });
    root.addEventListener("click", onClick);
    root.addEventListener("change", onChange);
    root.addEventListener("input", (e) => {
      if (e.target.matches("[data-msg]")) { drafts.set(picked, e.target.value); return; }
      if (!e.target.matches("[data-hq]")) return;
      clearTimeout(histTimer);
      const v = e.target.value.trim();
      histTimer = setTimeout(() => { if (v === hist.q) return; hist.q = v; leaveCommit(); drawDetail(); loadHistory(true); }, 400);
    });
    el(".gx-pane").addEventListener("scroll", (e) => {
      const p = e.currentTarget;
      if (tab === "history" && hist.more && !hist.loading && p.scrollTop + p.clientHeight > p.scrollHeight - 600) loadHistory(false);
    });
    root.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !modal && e.target.closest("[data-repo], [data-branch], [data-rbranch], [data-commit], [data-file-diff], [data-chg], [data-stash], [data-stash-file]") && !e.target.matches("textarea, input")) e.target.click();
      if (e.key === "Enter" && modal && e.target.matches(".gx-modal input:not([type=checkbox])")) el(".gx-modal [data-yes]").click();
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && e.target.matches("[data-msg]")) { e.preventDefault(); doCommit(false); }
    });
    // n p: the next and the previous file of the diff shown wide — from anywhere while the station shows (a step's
    // repaint takes the focus off its button).
    document.addEventListener("keydown", (e) => {
      if ((e.key !== "n" && e.key !== "p") || e.ctrlKey || e.metaKey || e.altKey || modal || !active() || !wideOf() || e.target.matches?.("textarea, input, select")) return;
      e.preventDefault();
      wideStep(e.key === "n" ? 1 : -1);
    });
    built = true;
  }
  const el = (sel_) => root.querySelector(sel_);

  // ── the repo list ──
  const needsYou = (r) => r.conflicts || r.operation || r.error || r.sync?.lastState === "left" || r.sync?.lastState === "error";
  const CHIPS = [["all", "All", () => true], ["changes", "Changes", (r) => r.dirty || r.conflicts], ["behind", "Behind", (r) => r.behind], ["needs", "Needs you", needsYou]];
  function drawRepos() {
    if (!repos) { paint(el(".gx-rlist"), `<div class="gx-empty">${listErr ? esc(listErr) : '<span class="gx-spin"></span> Reading the repos…'}</div>`); return; }
    paint(el(".gx-chips"), CHIPS.map(([k, label, f]) => `<button type="button" data-chip="${k}" aria-pressed="${chip === k}">${label} ${repos.filter(f).length}</button>`).join(""));
    const want = CHIPS.find((c) => c[0] === chip)[2];
    const shown = repos.filter((r) => want(r) && (!filter || r.name.toLowerCase().includes(filter) || r.group.toLowerCase().includes(filter)));
    // A group folds, kept so; folded, its head still says what waits in it. A filter's matches show
    // whatever is folded.
    let html = "", group = null;
    for (const r of shown) {
      if (r.group !== group) {
        group = r.group;
        const mine = shown.filter((x) => x.group === group), folded_ = folded.has(group) && !filter;
        const sum = (k) => mine.reduce((n, x) => n + (x[k] || 0), 0);
        const hint = folded_ ? `${ab(0, sum("behind"))}${sum("dirty") ? `<span class="gx-flag dirty">●${sum("dirty")}</span>` : ""}${sum("conflicts") || mine.some(needsYou) ? '<span class="gx-flag conf">⚠</span>' : ""}` : "";
        html += `<button type="button" class="gx-rgroup" data-group="${esc(group)}" aria-expanded="${!folded_}"><svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M3 2l4 3-4 3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg><span class="gx-kicker">${esc(group)}</span><span class="n">${mine.length}</span><span class="hint">${hint}</span></button>`;
      }
      if (folded.has(r.group) && !filter) continue;
      const st = !r.sync?.enabled ? "off" : r.error ? "error" : r.sync?.lastState ?? "none";
      const why = r.error ?? (r.operation ? `a ${r.operation} is under way` : r.sync?.lastNote ?? (r.sync?.lastRunAt ? `synced ${ago(r.sync.lastRunAt)} ago` : "not synced yet"));
      const flags = (r.dirty ? `<span class="gx-flag dirty" title="${r.dirty} changed (tracked)">●${r.dirty}</span>` : "") + (r.conflicts ? `<span class="gx-flag conf" title="${r.conflicts} conflicted">⚠${r.conflicts}</span>` : "");
      html += `<div class="gx-repo" role="option" tabindex="0" aria-selected="${r.path === picked}" data-repo="${esc(r.path)}" title="${esc(why)}">
        <span class="gx-dot ${st}"></span><span class="nm">${esc(r.name)}</span><span class="side">${ab(r.ahead, r.behind)}<span class="gx-flags">${flags}</span></span>
        <span class="br">${esc(r.operation ? `${r.operation}…` : r.branch ?? (r.sha ? `detached ${r.sha.slice(0, 7)}` : r.error ? "unreadable" : "no commits"))}</span></div>`;
    }
    paint(el(".gx-rlist"), html || '<div class="gx-empty">No repo matches.</div>');
    const s = syncInfo;
    const last = repos.map((r) => r.sync?.lastRunAt).filter(Boolean).sort().pop();
    const pr = s?.progress;
    paint(el(".gx-syncbar"), !s ? "" : `<div class="row"><span><b>Sync</b> · ${s.enabled ? `every ${s.intervalMinutes} min` : "off"}${last ? ` · last ${hhmm(last)}` : ""}</span>
      <button type="button" data-act="sync-all" ${pr ? "disabled" : ""} title="Sync every repo now">${pr ? '<span class="gx-spin"></span> Syncing' : "Run now"}</button></div>
      ${pr ? `<div class="gx-bar" title="${pr.done} of ${pr.total}"><i style="width:${Math.round((pr.done / Math.max(1, pr.total)) * 100)}%"></i></div>` : ""}
      <div style="color:var(--dim);font:500 10.5px var(--mono)">A repo whose host does not answer waits for it</div>`);
  }

  // ── the repo ──
  const cur = () => repo?.branches.find((b) => b.current) ?? null;
  const markOf = (name) => repo?.marks.find((m) => m.branch === name) ?? null;
  function drawTop() {
    const top = el(".gx-top");
    if (!picked) { paint(top, ""); return; }
    const line = repos?.find((r) => r.path === picked);
    if (!repo) { paint(top, `<div class="gx-head"><div class="gx-title"><h3>${esc(line?.name ?? picked)}</h3><div class="gx-path">${esc(picked)}</div></div></div>`); return; }
    const b = cur(), origin = repo.remotes.find((r) => r.name === "origin");
    const shown = b ? b.name : repo.sha ? `detached ${repo.sha.slice(0, 7)}` : "no commits yet";
    const loud = repo.marks.find((m) => m.kind === "conflict" || m.kind === "dirty");
    const op = (name, label, n, cls = "") => `<button type="button" data-op="${name}" ${busy ? "disabled" : ""}>${busy === name ? '<span class="gx-spin"></span> ' : ""}${label}${n ? ` <span class="gx-n ${cls}">${n}</span>` : ""}</button>`;
    paint(top, `<div class="gx-head">
        <div class="gx-title"><h3>${esc(repo.name)}</h3><div class="gx-path">${esc(repo.path)}${origin ? ` · origin ${esc(hostOf(origin.url))}` : " · no remote"}${repo.fetchedAt ? ` · fetched ${ago(repo.fetchedAt)} ago` : ""}</div></div>
        <span class="gx-cur" title="${esc(b?.upstream ? `${b.name} → ${b.upstream}` : shown)}">${ICON.branch}<span class="n">${esc(shown)}</span>${ab(repo.ahead, repo.behind)}</span>
        <div class="gx-acts">${op("fetch", "Fetch")}${op("pull", "Pull", repo.behind)}${op("push", "Push", repo.ahead, "up")}</div></div>
      ${repo.operation ? `<div class="gx-banner"><span><b>A ${esc(repo.operation)} is under way</b>${repo.conflicts ? ` · ${repo.conflicts} file${repo.conflicts === 1 ? "" : "s"} in conflict: resolve ${repo.conflicts === 1 ? "it" : "them"} (Resolve… opens VS Code's merge editor), stage with ✓, then Continue` : ": Continue to finish it"} — the sync leaves the repo alone meanwhile.</span>
        ${repo.conflicts ? `<button type="button" data-act="resolve-first" title="The first file in conflict in VS Code's merge editor">Resolve…</button><button type="button" data-act="show-conflicts">Show conflicts</button>` : ""}<button type="button" class="gx-pri" data-act="op" data-how="continue" ${busy ? "disabled" : ""}>Continue</button>${repo.operation === "rebase" || repo.operation === "cherry-pick" ? `<button type="button" data-act="op" data-how="skip" ${busy ? "disabled" : ""}>Skip</button>` : ""}<button type="button" class="gx-danger" data-act="op" data-how="abort" ${busy ? "disabled" : ""}>Abort</button></div>` : ""}
      ${!repo.operation && loud ? `<div class="gx-banner"><span><b>The sync left ${esc(loud.branch)} as it is:</b> ${esc(loud.detail)}.</span><button type="button" data-pick-branch="${esc(loud.branch)}">Show</button></div>` : ""}
      <div class="gx-tabs" role="tablist">
        <button type="button" role="tab" data-tab="branches" aria-selected="${tab === "branches"}">Branches<span class="c">${repo.branches.length}</span></button>
        <button type="button" role="tab" data-tab="changes" aria-selected="${tab === "changes"}">Changes${chg ? (() => { const n = chg.staged.length + chg.unstaged.length + chg.conflicts.length; return n ? `<span class="c${chg.conflicts.length ? " warn" : ""}">${n}</span>` : ""; })() : ""}</button>
        <button type="button" role="tab" data-tab="history" aria-selected="${tab === "history"}">History</button>
        <button type="button" role="tab" data-tab="stashes" aria-selected="${tab === "stashes"}">Stashes${stashList?.length ? `<span class="c">${stashList.length}</span>` : ""}</button>
        <button type="button" role="tab" data-tab="sync" aria-selected="${tab === "sync"}">Sync${repo.marks.some((m) => m.kind !== "gone") ? '<span class="c warn">!</span>' : ""}</button>
      </div>`);
  }

  function branchesHTML() {
    const local = repo.branches.map((b) => {
      const m = markOf(b.name);
      const pills = (m ? `<span class="gx-pill ${m.kind === "gone" ? "bad" : "warn"}" title="${esc(m.detail)}">${m.kind === "gone" ? "remote gone" : m.kind === "dirty" ? "waits" : "conflict"}</span>` : b.gone ? '<span class="gx-pill bad" title="Its remote branch is gone">remote gone</span>' : "")
        + (b.worktree ? `<span class="gx-pill" title="Checked out in ${esc(b.worktree)}">worktree</span>` : "");
      return `<div class="gx-bn${b.current ? " cur" : ""}" tabindex="0" data-branch="${esc(b.name)}" aria-selected="${sel?.kind === "local" && sel.name === b.name}">
        <span class="ic">${b.current ? ICON.cur : ICON.branch}</span>
        <span class="nm">${esc(b.name)}${b.upstream ? `<span class="up-name">→ ${esc(b.upstream)}</span>` : '<span class="up-name">no upstream</span>'}</span>
        <span class="meta">${pills}${ab(b.ahead, b.behind)}<span class="gx-when">${esc(ago(b.when))}</span></span>
        <span class="hov">${b.current || b.worktree ? "" : `<button type="button" data-act="checkout" data-ref="${esc(b.name)}">Checkout</button><button type="button" data-act="merge" data-ref="${esc(b.name)}" title="Merge ${esc(b.name)} into the checked-out branch">Merge</button><button type="button" data-act="rebase" data-ref="${esc(b.name)}" title="Rebase the checked-out branch onto ${esc(b.name)}">Rebase</button>`}${b.current && b.upstream && b.behind ? `<button type="button" data-act="merge" data-ref="${esc(b.upstream)}" title="Merge ${esc(b.upstream)} into it">Merge upstream</button>` : ""}<button type="button" data-act="new-branch" data-from="${esc(b.name)}" title="A new branch from here">Branch…</button>${b.current || b.worktree ? "" : `<button type="button" class="gx-ghost gx-danger" data-act="delete" data-name="${esc(b.name)}" title="Delete ${esc(b.name)}">✕</button>`}</span></div>`;
    }).join("");
    const remote = repo.remotes.map((rm) => `<div class="gx-sec gx-indent"><span class="gx-kicker">${esc(rm.name)} · ${rm.branches.length}</span></div>` + rm.branches.map((b) => `<div class="gx-bn gx-indent" tabindex="0" data-rbranch="${esc(`${rm.name}/${b.name}`)}" aria-selected="${sel?.kind === "remote" && sel.name === `${rm.name}/${b.name}`}">
        <span class="ic">${ICON.remote}</span><span class="nm">${esc(rm.name)}/${esc(b.name)}</span><span class="meta"><span class="gx-when">${esc(ago(b.when))}</span></span>
        <span class="hov"><button type="button" data-act="checkout" data-ref="${esc(`${rm.name}/${b.name}`)}" title="Check out as a local branch tracking it">Check out</button><button type="button" data-act="merge" data-ref="${esc(`${rm.name}/${b.name}`)}" title="Merge it into the checked-out branch">Merge</button><button type="button" class="gx-ghost gx-danger" data-act="delete-remote" data-remote="${esc(rm.name)}" data-name="${esc(b.name)}" title="Delete on ${esc(rm.name)}">✕</button></span></div>`).join("")).join("");
    const tags = repo.tags.slice().reverse().map((t) => `<div class="gx-bn"><span class="ic">${ICON.tag}</span><span class="nm">${esc(t.name)}</span><span class="meta"><span class="gx-when">${esc(t.sha.slice(0, 7))}</span></span>
      <span class="hov"><button type="button" data-act="tag-push" data-name="${esc(t.name)}" title="Push it to origin">Push</button><button type="button" class="gx-ghost gx-danger" data-act="tag-delete" data-name="${esc(t.name)}" title="Delete it (here, or on origin too)">✕</button></span></div>`).join("");
    // Clean up gone (git/cleanup.js): the local branches whose remote is gone and that nothing holds; the list comes first.
    const gone = repo.branches.filter((b) => b.gone && !b.current && !b.worktree).length;
    const cleanB = gone ? `<button type="button" class="gx-ghost" data-act="cleanup" ${cleaning || busy ? "disabled" : ""} title="Delete the local branches whose remote is gone and whose changes are all in a main line — you see the list first">${cleaning ? '<span class="gx-spin"></span> Checking' : `Clean up gone (${gone})`}</button>` : "";
    return `<div class="gx-sec"><span class="gx-kicker">Local · ${repo.branches.length}</span>${cleanB}<button type="button" class="gx-ghost" data-act="new-branch">＋ New branch</button></div>${local || '<div class="gx-empty">No local branch.</div>'}
      ${worktreesHTML()}
      <div class="gx-sec"><span class="gx-kicker">Remote</span></div>${remote || '<div class="gx-empty">No remote.</div>'}
      <div class="gx-sec"><span class="gx-kicker">Tags · ${repo.tags.length}</span><button type="button" class="gx-ghost" data-act="tag-new">＋ Tag</button></div>${tags}`;
  }

  // The repo's worktrees (git/worktrees.js): where each is, its branch — or that the branch is gone —, its folder gone,
  // locked. Prune drops the ones whose folder is gone; Remove deletes one's folder.
  function worktreesHTML() {
    const wts = repo.worktrees ?? [];
    if (!wts.length) return "";
    const lost = wts.filter((w) => w.prunable !== null && w.locked === null).length;
    const row = (w) => {
      const what = w.branch ? (w.branchGone ? `<span class="gx-pill bad" title="${esc(w.branch)} no longer exists">branch gone</span> <span class="up-name">${esc(w.branch)}</span>` : `<span class="up-name">${esc(w.branch)}</span>`)
        : w.bare ? '<span class="up-name">bare</span>' : `<span class="up-name">detached ${esc((w.head ?? "").slice(0, 7))}</span>`;
      const pills = (w.prunable !== null ? `<span class="gx-pill warn" title="${esc(w.prunable || "its folder is gone")}">folder gone</span>` : "")
        + (w.locked !== null ? `<span class="gx-pill" title="${esc(w.locked || "locked")}">locked</span>` : "");
      const acts = (w.locked !== null ? `<button type="button" data-act="wt-unlock" data-wt="${esc(w.path)}" title="${esc(w.locked || "locked")}">Unlock</button>` : "")
        + (w.locked === null && w.prunable === null ? `<button type="button" class="gx-ghost gx-danger" data-act="wt-remove" data-wt="${esc(w.path)}" title="Delete this worktree's folder">Remove…</button>` : "");
      return `<div class="gx-bn gx-wt" title="${esc(w.path)}"><span class="ic">${ICON.folder}</span><span class="nm">${esc(w.path)} ${what}</span><span class="meta">${pills}</span><span class="hov">${pills}${acts}</span></div>`;
    };
    return `<div class="gx-sec"><span class="gx-kicker">Worktrees · ${wts.length}</span>${lost ? `<button type="button" class="gx-ghost" data-act="wt-prune" ${busy ? "disabled" : ""} title="Drop the worktrees whose folder is gone — git's bookkeeping only, nothing on disk">Prune missing (${lost})</button>` : ""}</div>${wts.map(row).join("")}`;
  }

  const sw = (on, attrs) => `<button type="button" class="gx-switch" role="switch" aria-checked="${!!on}" ${attrs}></button>`;
  const EVERY = [5, 15, 30, 60, 240, 1440];
  const evLine = (e) => {
    const restore = e.kind === "deleted" ? ` <button type="button" class="gx-ghost" data-act="restore" data-event="${e.id}" title="The branch back at ${esc(e.sha?.slice(0, 7))}">Restore</button>` : "";
    return `<li class="${esc(e.kind)}">${e.branch ? `<span class="b">${esc(e.branch)}</span> ` : ""}${esc(e.detail ?? e.kind)}${e.kind === "deleted" ? ` · was ${esc(e.sha?.slice(0, 7))}` : ""}${restore}</li>`;
  };
  function syncHTML() {
    const s = syncInfo ?? {}, rs = repo.sync;
    const runs = [];
    for (const e of events ?? []) { const last = runs[runs.length - 1]; if (last?.at === e.runAt) last.list.push(e); else runs.push({ at: e.runAt, list: [e] }); }
    const marks = repo.marks;
    return `<div class="gx-sync">
      <div class="gx-card"><h4><span>This repo's sync</span><button type="button" data-act="sync-repo" ${s.progress ? "disabled" : ""}>Sync now</button></h4>
        <div class="gx-opt"><span class="lbl">Sync ${esc(repo.name)}</span><span class="ctl">${sw(rs.enabled, 'data-repo-sync="enabled"')}</span><span class="hint">${rs.lastRunAt ? `Last run ${day(rs.lastRunAt)}${rs.lastNote ? `: ${esc(rs.lastNote)}` : ""}.` : "Not synced yet."} Off: only when you press Fetch or Pull.</span></div>
        <div class="gx-opt"><span class="lbl">Interval</span><span class="ctl"><select data-repo-interval><option value="">As all repos (${s.intervalMinutes ?? 30} min)</option>${EVERY.map((m) => `<option value="${m}" ${rs.intervalMinutes === m ? "selected" : ""}>${m < 60 ? `${m} min` : `${m / 60} h`}</option>`).join("")}</select></span><span class="hint">A repo whose host does not answer waits for it.</span></div>
        ${marks.length ? `<div><div class="gx-kicker" style="margin-bottom:4px">Left as they are</div><ul style="margin:0;padding-left:16px;font-size:12px;color:var(--amber)">${marks.map((m) => `<li><b>${esc(m.branch)}</b>: ${esc(m.detail)}</li>`).join("")}</ul></div>` : ""}
      </div>
      <div class="gx-card"><h4><span>What a sync does — every repo</span></h4>
        <div class="gx-opt"><span class="lbl">Sync the repos</span><span class="ctl">${sw(s.enabled, 'data-setting="enabled"')}</span><span class="hint">Off: no repo syncs on its own; Run now still does.</span></div>
        <div class="gx-opt"><span class="lbl">Every</span><span class="ctl"><select data-setting-interval>${EVERY.map((m) => `<option value="${m}" ${s.intervalMinutes === m ? "selected" : ""}>${m < 60 ? `${m} min` : `${m / 60} h`}</option>`).join("")}</select></span><span class="hint">Unless a repo has its own interval.</span></div>
        <div class="gx-opt"><span class="lbl">Fetch every remote, prune gone branches</span><span class="ctl">${sw(s.prune, 'data-setting="prune"')}</span><span class="hint">origin/x disappears once x is deleted on the remote.</span></div>
        <div class="gx-opt"><span class="lbl">Fast-forward local branches</span><span class="ctl">${sw(s.fastForward, 'data-setting="fastForward"')}</span><span class="hint">Also the ones not checked out — their working tree is not touched.</span></div>
        <div class="gx-opt"><span class="lbl">Merge diverged branches</span><span class="ctl">${sw(s.mergeDiverged, 'data-setting="mergeDiverged"')}</span><span class="hint">Like git pull. A conflict leaves the branch as it is and marks it; the checked-out one waits while your uncommitted files are in the way.</span></div>
        <div class="gx-opt"><span class="lbl">Delete local branches whose remote is gone</span><span class="ctl">${sw(s.deleteGone, 'data-setting="deleteGone"')}</span><span class="hint">Only when every commit is in the default branch; otherwise kept and marked. A deleted branch's SHA stays in the log — Restore brings it back.</span></div>
      </div>
      <div class="gx-card"><h4><span>What the sync did here</span></h4>
        ${events == null ? '<div class="gx-empty"><span class="gx-spin"></span></div>' : runs.length ? runs.map((r) => `<div class="gx-run"><time>${day(r.at)}</time><ul>${r.list.map(evLine).join("")}</ul></div>`).join("") : '<div class="gx-empty">Nothing yet: a run that changes nothing writes nothing.</div>'}
      </div></div>`;
  }
  function drawPane() {
    const pane = el(".gx-pane");
    if (!picked) { paint(pane, '<div class="gx-empty">Pick a repo.</div>'); return; }
    if (!repo) { paint(pane, '<div class="gx-empty"><span class="gx-spin"></span> Reading the repo…</div>'); return; }
    const a = document.activeElement, typing = a?.matches?.("[data-hq], [data-msg]") && pane.contains(a) ? [a.matches("[data-msg]") ? "[data-msg]" : "[data-hq]", a.selectionStart, a.selectionEnd, a.scrollTop] : null;
    paint(pane, tab === "sync" ? syncHTML() : tab === "history" ? historyHTML() : tab === "changes" ? changesHTML() : tab === "stashes" ? stashesHTML() : branchesHTML());
    if (typing && !pane.contains(document.activeElement)) { const i = pane.querySelector(typing[0]); i?.focus(); i?.setSelectionRange(typing[1], typing[2]); if (i) i.scrollTop = typing[3]; }
  }

  // ── History: the commits with their graph — each commit takes the lane that waits for it (its child's), its first
  // parent goes on there, other parents open lanes of their own; a search is a plain list ──
  const COLORS = ["#7CC8FF", "#B79CFF", "#5FD7A0", "#FFB86B", "#FF8FB1", "#8FE3E8", "#E8D98F"];
  const LANE = 12, ROW = 28, MAX_LANES = 14;
  function lanes(commits) {
    const open = [], rows = [];
    for (const c of commits) {
      let lane = open.indexOf(c.sha);
      if (lane < 0) { lane = open.indexOf(null); if (lane < 0) lane = open.length; open[lane] = c.sha; }
      const before = open.slice();
      for (let i = 0; i < open.length; i++) if (open[i] === c.sha && i !== lane) open[i] = null; // lanes merging here end
      open[lane] = c.parents[0] ?? null;
      const joins = [];
      for (const p of c.parents.slice(1)) {
        let l = open.indexOf(p);
        if (l < 0) { l = open.indexOf(null); if (l < 0) l = open.length; open[l] = p; }
        joins.push(l);
      }
      while (open.length && open[open.length - 1] === null) open.pop();
      rows.push({ lane, before, after: open.slice(), joins });
    }
    return rows;
  }
  function graphSVG(r, c, width) {
    const x = (l) => 7 + Math.min(l, MAX_LANES) * LANE, mid = ROW / 2, col = (l) => COLORS[l % COLORS.length];
    let p = "";
    r.before.forEach((s, l) => {
      if (!s) return;
      if (s === c.sha) p += l === r.lane ? `<path d="M${x(l)} 0V${mid}" stroke="${col(l)}"/>` : `<path d="M${x(l)} 0C${x(l)} ${mid} ${x(r.lane)} ${mid / 2} ${x(r.lane)} ${mid}" stroke="${col(l)}"/>`;
      else if (r.after[l] === s) p += `<path d="M${x(l)} 0V${ROW}" stroke="${col(l)}"/>`;
    });
    if (r.after[r.lane]) p += `<path d="M${x(r.lane)} ${mid}V${ROW}" stroke="${col(r.lane)}"/>`;
    for (const j of r.joins) p += `<path d="M${x(r.lane)} ${mid}C${x(j)} ${mid} ${x(j)} ${mid} ${x(j)} ${ROW}" stroke="${col(j)}"/>`;
    r.after.forEach((s, l) => { if (s && l !== r.lane && !r.joins.includes(l) && r.before[l] !== s) p += `<path d="M${x(l)} ${mid}V${ROW}" stroke="${col(l)}"/>`; });
    const merge = c.parents.length > 1;
    p += `<circle cx="${x(r.lane)}" cy="${mid}" r="${merge ? 3.5 : 4}" fill="${merge ? "var(--sunk)" : col(r.lane)}" stroke="${col(r.lane)}" stroke-width="2"/>`;
    return `<svg width="${width}" height="${ROW}" fill="none" stroke-width="2" aria-hidden="true">${p}</svg>`;
  }
  const refChip = (r) => `<span class="gx-ref ${r.kind}" title="${esc(r.kind === "head" ? `${r.name} (checked out)` : r.name)}">${esc(r.name)}</span>`;
  // A row's refs: three at most, the rest a count (its title names them) — the message stays readable.
  const refChips = (refs) => refs.slice(0, 3).map(refChip).join("") + (refs.length > 3 ? `<span class="gx-ref more" title="${esc(refs.slice(3).map((r) => r.name).join(", "))}">+${refs.length - 3}</span>` : "");
  function historyHTML() {
    const branches = repo.branches.map((b) => `<option value="${esc(b.name)}" ${hist.ref === b.name ? "selected" : ""}>${esc(b.name)}</option>`).join("");
    const bar = `<div class="gx-hbar"><input type="search" data-hq placeholder="Search messages, authors, SHAs…" value="${esc(hist.q)}" aria-label="Search the history">
      <select data-href aria-label="Which commits"><option value="HEAD" ${hist.ref === "HEAD" ? "selected" : ""}>Current branch</option><option value="all" ${hist.ref === "all" ? "selected" : ""}>All branches</option><optgroup label="Branch">${branches}</optgroup></select>
      <button type="button" class="gx-ghost" data-act="first-parent" aria-pressed="${hist.firstParent}" title="Only the first parent of each merge: the branch's own line">First parent</button>
      <button type="button" class="gx-ghost" data-act="hist-reload" title="Read the history again">↻</button></div>`;
    if (hist.error) return `${bar}<div class="gx-empty">${esc(hist.error)}</div>`;
    if (!hist.commits.length) return `${bar}<div class="gx-empty">${hist.loading ? '<span class="gx-spin"></span> Reading the history…' : hist.q ? "No commit matches." : "No commits."}</div>`;
    const search = !!hist.q;
    const rows = search ? null : lanes(hist.commits);
    const width = search ? 0 : 14 + Math.min(MAX_LANES, Math.max(1, ...rows.map((r) => Math.max(r.before.length, r.after.length)))) * LANE;
    const list = hist.commits.map((c, i) => `<div class="gx-commit" tabindex="0" data-commit="${c.sha}" aria-selected="${c.sha === commitSel}">
        ${search ? "" : graphSVG(rows[i], c, width)}<span class="msg">${refChips(c.refs)}<span class="s">${esc(c.subject)}</span></span>
        <span class="au" title="${esc(c.email)}">${esc(c.author)}</span><span class="dt" title="${esc(day(c.at))}">${esc(ago(c.at))}</span><span class="sha">${c.sha.slice(0, 7)}</span></div>`).join("");
    return `${bar}<div class="gx-hist" style="--gw:${width}px">${list}</div>${hist.loading ? '<div class="gx-empty"><span class="gx-spin"></span></div>' : hist.more ? '<button type="button" class="gx-ghost gx-more" data-act="hist-more">More…</button>' : ""}`;
  }

  // A unified diff as git wrote it, read: per hunk its head and its rows — a context line, git's note ("No newline at end
  // of file"), or a change: the removed lines and the added ones after them. A change of as many added as removed has
  // each pair's common start and end plain, the middle lit.
  const NO_TEXT = '<div class="gx-empty">No changes in the text (a mode change, or only renamed).</div>';
  function readPatch(patch) {
    const lines = String(patch).split("\n"), hunks = [];
    let i = lines.findIndex((l) => l.startsWith("@@"));
    if (i < 0) return null;
    let o = 0, n = 0, h = null, chg_ = null;
    const lightPairs = (dels, adds) => {
      if (dels.length === adds.length) dels.forEach((d, k) => {
        const a = d.text, b = adds[k].text;
        let s = 0; while (s < a.length && s < b.length && a[s] === b[s]) s++;
        let e = 0; while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
        const lit = (t) => (s + e < t.length && s + e > 0 ? `${esc(t.slice(0, s))}<span class="w">${esc(t.slice(s, t.length - e))}</span>${esc(t.slice(t.length - e))}` : esc(t));
        d.html = lit(a); adds[k].html = lit(b);
      });
    };
    const end = () => { if (chg_) { lightPairs(chg_.dels, chg_.adds); chg_ = null; } };
    const change = () => { if (!chg_) h.rows.push(chg_ = { dels: [], adds: [] }); return chg_; };
    for (; i < lines.length; i++) {
      const l = lines[i];
      if (l.startsWith("@@")) {
        end();
        const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(l);
        o = Number(m?.[1] ?? 0); n = Number(m?.[2] ?? 0);
        hunks.push(h = { head: l, rows: [] });
      } else if (l.startsWith("-")) { if (chg_?.adds.length) end(); change().dels.push({ no: o++, text: l.slice(1) }); }
      else if (l.startsWith("+")) change().adds.push({ no: n++, text: l.slice(1) });
      else if (l.startsWith(" ")) { end(); h.rows.push({ ctx: true, o: o++, n: n++, text: l.slice(1) }); }
      else if (l.startsWith("\\")) { end(); h.rows.push({ note: l.slice(2) }); }
    }
    end();
    return hunks;
  }
  // Unified: hunk heads, old and new line numbers, the removed lines over the added ones.
  function diffHTML(patch, hunkButtons = null) {
    const hunks = readPatch(patch);
    if (!hunks) return NO_TEXT;
    const out = [];
    const row = (kind, a, b, text) => out.push(`<div class="l ${kind}"><i>${a ?? ""}</i><i>${b ?? ""}</i><code>${text}</code></div>`);
    hunks.forEach((h, k) => {
      out.push(`<div class="hunk"><span>${esc(h.head)}</span>${hunkButtons ? hunkButtons(k) : ""}</div>`);
      for (const r of h.rows) {
        if (r.ctx) row("", r.o, r.n, esc(r.text));
        else if (r.note != null) out.push(`<div class="hunk">${esc(r.note)}</div>`);
        else { for (const d of r.dels) row("del", d.no, null, d.html ?? esc(d.text)); for (const a of r.adds) row("add", null, a.no, a.html ?? esc(a.text)); }
      }
    });
    return `<div class="gx-diff">${out.join("")}</div>`;
  }
  // Split: the old file on the left, the new one on the right, a change's removed and added lines side by side; long
  // lines wrap, so neither side hides behind a scroll.
  function splitHTML(patch) {
    const hunks = readPatch(patch);
    if (!hunks) return NO_TEXT;
    const side = (cls, x) => (x ? `<i class="${cls}">${x.no}</i><code class="${cls}">${x.html ?? esc(x.text)}</code>` : '<i class="gap"></i><code class="gap"></code>');
    const out = [];
    for (const h of hunks) {
      out.push(`<div class="hunk"><span>${esc(h.head)}</span></div>`);
      for (const r of h.rows) {
        if (r.ctx) out.push(`<div class="s"><i>${r.o}</i><code>${esc(r.text)}</code><i>${r.n}</i><code>${esc(r.text)}</code></div>`);
        else if (r.note != null) out.push(`<div class="hunk">${esc(r.note)}</div>`);
        else for (let k = 0; k < Math.max(r.dels.length, r.adds.length); k++) out.push(`<div class="s">${side("del", r.dels[k])}${side("add", r.adds[k])}</div>`);
      }
    }
    return `<div class="gx-diff split">${out.join("")}</div>`;
  }

  // ── a file's diff, wide in the middle (the 400 px column on the right is too narrow for a diff): over the list it
  // came from, which keeps its scroll underneath; the commit's or the stash's files stay on
  // the right. ‹ › and n p step through them, ← and Esc go back. Split where the middle has the room, else Unified. ──
  let diffMode = keep.get("diffMode") === "unified" ? "unified" : "split";
  function wideOf() {
    if (commitSel && fileSel && commitData) return { files: commitData.files, file: fileSel, data: diffData };
    if (tab === "stashes" && stashSel && stashFile && stashFiles) return { files: stashFiles, file: stashFile, data: stashDiffData };
    return null;
  }
  function drawWide() {
    const box = el(".gx-wide"), w = wideOf();
    box.hidden = !w;
    if (!w) { paint(box, ""); return; }
    const at = w.files.findIndex((f) => f.path === w.file), f = w.files[at], slash = w.file.lastIndexOf("/");
    const room = el(".gx-main").clientWidth >= 720, split = room && diffMode === "split", d = w.data;
    const body = !d || d.file !== w.file ? '<div class="gx-empty"><span class="gx-spin"></span></div>'
      : d.error ? `<div class="gx-empty">${esc(d.error)}</div>`
      : d.large ? `<div class="gx-empty">Too large to show here (${Math.round(d.size / 1000)} kB of diff).</div>`
      : d.binary ? '<div class="gx-empty">A binary file.</div>' : split ? splitHTML(d.patch) : diffHTML(d.patch);
    paint(box, `<div class="gx-wbar">
        <button type="button" class="gx-ghost" data-act="wide-back" title="Back to the list (Esc)">← ${tab === "history" ? "History" : tab === "stashes" ? "Stashes" : "Branches"}</button>
        <span class="gx-wfile" title="${esc(f?.oldPath ? `${f.oldPath} → ${w.file}` : w.file)}">${f ? `<span class="st ${esc(f.status)}">${esc(f.status)}</span>` : ""}<span class="dir">${esc(w.file.slice(0, slash + 1))}</span>${esc(w.file.slice(slash + 1))}${f?.oldPath ? `<span class="dir"> ← ${esc(f.oldPath)}</span>` : ""}</span>
        ${f && !f.binary && f.add != null ? `<span class="lines"><span class="a">+${f.add}</span> <span class="d">−${f.del}</span></span>` : ""}
        <span class="gx-wnav"><button type="button" class="gx-ghost" data-act="wide-step" data-step="-1" ${at > 0 ? "" : "disabled"} title="Previous file (p)">‹</button><span>${at + 1} / ${w.files.length}</span><button type="button" class="gx-ghost" data-act="wide-step" data-step="1" ${at >= 0 && at < w.files.length - 1 ? "" : "disabled"} title="Next file (n)">›</button></span>
        ${room ? `<span class="gx-seg" role="group" aria-label="Diff layout"><button type="button" class="gx-ghost" data-act="wide-mode" data-mode="split" aria-pressed="${split}">Split</button><button type="button" class="gx-ghost" data-act="wide-mode" data-mode="unified" aria-pressed="${!split}">Unified</button></span>` : ""}
      </div><div class="gx-wbody">${body}</div>`);
  }
  // The next or the previous file: its diff wide, its row on the right in sight.
  function wideStep(step) {
    const w = wideOf();
    const f = w?.files[w.files.findIndex((x) => x.path === w.file) + step];
    if (!f) return;
    if (commitSel) loadDiff(f.path, f.oldPath ?? null); else pickStashFile(f.path);
    root.querySelector('.gx-dbody .gx-file[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }
  function closeWide() {
    if (commitSel && fileSel) { fileSel = null; diffData = null; } else { stashFile = null; stashDiffData = null; }
    drawDetail();
  }

  // ── the detail: the branch picked, beside its upstream; else the repo ──
  function drawDetail() {
    drawWide();
    const head = el(".gx-dhead"), body = el(".gx-dbody");
    if (!repo) { paint(head, ""); paint(body, ""); return; }
    if (commitSel) { drawCommit(head, body); return; }
    if (tab === "changes") { drawChange(head, body); return; }
    if (tab === "stashes") { drawStash(head, body); return; }
    const mini = (c) => `<div class="gx-mini" tabindex="0" data-commit="${esc(c.sha)}" title="${esc(c.sha)}"><span class="s">${esc(c.subject)}</span><span class="m">${esc(c.short)} · ${esc(c.author)} · ${esc(ago(c.at))} ago</span></div>`;
    if (tab === "history") sel = null; // the History's right side is its commits'
    const lists = (aName, bName) => !cmp ? '<div class="gx-empty"><span class="gx-spin"></span></div>'
      : `<div class="gx-kicker" style="margin:6px 6px 2px">Only on ${esc(aName)} (${cmp.onlyA.length}${cmp.onlyA.length === 50 ? "+" : ""})</div>${cmp.onlyA.map(mini).join("") || '<div class="gx-empty">Nothing.</div>'}
         <div class="gx-kicker" style="margin:12px 6px 2px">Only on ${esc(bName)} (${cmp.onlyB.length}${cmp.onlyB.length === 50 ? "+" : ""})</div>${cmp.onlyB.map(mini).join("") || '<div class="gx-empty">Nothing.</div>'}`;
    if (sel?.kind === "local") {
      const b = repo.branches.find((x) => x.name === sel.name);
      if (!b) { sel = null; return drawDetail(); }
      const m = markOf(b.name);
      paint(head, `<div class="subj">${esc(b.name)}</div>
        <div class="meta">${b.upstream ? `<span>→ ${esc(b.upstream)}</span>` : "<span>no upstream</span>"}${ab(b.ahead, b.behind)}<span>${esc(b.sha.slice(0, 7))}</span><span>${esc(ago(b.when))} ago</span></div>
        ${m ? `<div class="body" style="color:var(--amber)">${esc(m.detail)}.</div>` : ""}${b.worktree ? `<div class="body">Checked out in ${esc(b.worktree)}: the sync leaves it to that worktree.</div>` : ""}
        <div class="acts">${b.current || b.worktree ? "" : `<button type="button" data-act="checkout" data-ref="${esc(b.name)}">Checkout</button><button type="button" data-act="merge" data-ref="${esc(b.name)}">Merge into current</button><button type="button" data-act="rebase" data-ref="${esc(b.name)}">Rebase current onto it</button>`}${b.current && b.upstream && b.behind && !b.gone ? `<button type="button" class="gx-pri" data-act="merge" data-ref="${esc(b.upstream)}">Merge upstream</button><button type="button" data-act="rebase" data-ref="${esc(b.upstream)}">Rebase onto upstream</button>` : ""}<button type="button" data-act="new-branch" data-from="${esc(b.name)}">New branch from here…</button>${b.current || b.worktree ? "" : `<button type="button" class="gx-danger" data-act="delete" data-name="${esc(b.name)}">Delete…</button>`}</div>`);
      paint(body, b.upstream && !b.gone ? lists(b.name, b.upstream) : `<div class="gx-empty">${b.gone ? "Its remote branch is gone." : "No upstream to compare with."} Its last commit: ${esc(b.subject)} (${esc(b.author)}).</div>`);
      return;
    }
    if (sel?.kind === "remote") {
      const local = cur();
      paint(head, `<div class="subj">${esc(sel.name)}</div><div class="meta"><span>remote branch</span></div>
        <div class="acts"><button type="button" data-act="checkout" data-ref="${esc(sel.name)}">Check out as local</button><button type="button" data-act="new-branch" data-from="${esc(sel.name)}">New branch from here…</button></div>`);
      paint(body, local ? lists(sel.name, local.name) : "");
      return;
    }
    const origin = repo.remotes.find((r) => r.name === "origin");
    paint(head, `<div class="subj">${esc(repo.name)}</div><div class="meta"><span>${repo.branches.length} branches</span><span>${repo.tags.length} tags</span>${repo.dirty ? `<span style="color:var(--amber)">${repo.dirty} uncommitted</span>` : ""}</div>`);
    paint(body, `<dl class="gx-kv"><dt>Path</dt><dd>${esc(repo.path)}</dd>${repo.remotes.map((r) => `<dt>${esc(r.name)}</dt><dd>${esc(r.url)}</dd>`).join("")}
      <dt>Fetched</dt><dd>${repo.fetchedAt ? `${day(repo.fetchedAt)} (${ago(repo.fetchedAt)} ago)` : "never"}</dd>
      <dt>Sync</dt><dd>${repo.sync.enabled ? (repo.sync.lastRunAt ? `${day(repo.sync.lastRunAt)} · ${esc(repo.sync.lastState ?? "")}${repo.sync.lastNote ? `: ${esc(repo.sync.lastNote)}` : ""}` : "not yet") : "off for this repo"}</dd></dl>
      ${origin ? "" : '<div class="gx-empty">No origin: the sync skips this repo.</div>'}<div class="gx-empty">${tab === "history" ? "Pick a commit to see its files and their diff." : "Pick a branch to see it beside its upstream."}</div>`);
  }

  // A commit up close: its message, who and when, its parents (a click goes there), its files against its first parent —
  // the file picked shows its diff wide in the middle (drawWide). From the History, or from a branch's commits (← back to
  // the branch).
  const STATUS = { A: "added", M: "modified", D: "deleted", R: "renamed", C: "copied", T: "type changed" };
  function drawCommit(head, body) {
    const c = commitData;
    const back = tab !== "history" ? `<div><button type="button" class="gx-ghost" data-act="commit-back">← ${sel ? esc(sel.name) : "back"}</button></div>` : "";
    if (!c) { paint(head, `${back}<div class="gx-empty"><span class="gx-spin"></span></div>`); paint(body, ""); return; }
    paint(head, `${back}<div class="csubj">${esc(c.subject)}</div>
      <div class="meta"><span title="${esc(c.sha)}">${c.sha.slice(0, 10)}</span><span title="${esc(c.email)}">${esc(c.author)}</span><span title="${esc(day(c.at))}">${esc(ago(c.at))} ago</span>${c.committer !== c.author ? `<span>committed by ${esc(c.committer)}</span>` : ""}</div>
      ${c.refs.length ? `<div class="refs">${c.refs.map(refChip).join("")}</div>` : ""}
      ${c.body ? `<div class="cbody">${esc(c.body)}</div>` : ""}
      <div class="meta">${c.parents.length ? `${c.parents.length > 1 ? "parents" : "parent"} ${c.parents.map((p) => `<button type="button" class="gx-link" data-commit="${p}">${p.slice(0, 7)}</button>`).join(" ")}` : "the first commit"}</div>
      <div class="acts"><button type="button" data-act="cherry-pick" data-sha="${c.sha}" title="Its change onto the checked-out branch">Cherry-pick</button><button type="button" data-act="revert" data-sha="${c.sha}" title="A new commit that undoes it">Revert</button><button type="button" data-act="reset" data-sha="${c.sha}" title="The checked-out branch set to it">Reset to here…</button><button type="button" data-act="tag-new" data-sha="${c.sha}">Tag…</button><button type="button" data-act="detach" data-sha="${c.sha}" title="It checked out alone (a detached HEAD)">Checkout</button><button type="button" data-act="new-branch" data-from="${c.sha}">New branch here…</button><button type="button" data-act="copy" data-text="${c.sha}">Copy SHA</button></div>`);
    const adds = c.files.reduce((s, f) => s + (f.add ?? 0), 0), dels = c.files.reduce((s, f) => s + (f.del ?? 0), 0);
    const files = c.files.map((f) => {
      const slash = f.path.lastIndexOf("/");
      return `<div class="gx-file" tabindex="0" data-file-diff="${esc(f.path)}" data-old="${esc(f.oldPath ?? "")}" aria-selected="${f.path === fileSel}" title="${esc(f.oldPath ? `${f.oldPath} → ${f.path}` : f.path)}">
        <span class="st ${f.status}" title="${STATUS[f.status] ?? f.status}">${f.status}</span><span class="fn"><span class="dir">${esc(f.path.slice(0, slash + 1))}</span>${esc(f.path.slice(slash + 1))}</span>
        <span class="lines">${f.binary ? "binary" : `<span class="a">+${f.add ?? 0}</span> <span class="d">−${f.del ?? 0}</span>`}</span></div>`;
    }).join("");
    paint(body, `<div class="gx-kicker" style="margin:4px 6px 2px">${c.files.length} file${c.files.length === 1 ? "" : "s"} · +${adds} −${dels}${c.parents.length > 1 ? ` · as ${c.parents[0].slice(0, 7)} saw it come in` : ""}</div>
      <div class="gx-files">${files || '<div class="gx-empty">No file changed.</div>'}</div>`);
  }

  // ── Changes (a staging view): what is unstaged and staged, conflicts first; the message; the file picked
  // on the right with its hunks — each staged, unstaged or discarded on its own ──
  const STATUS_NAME = { M: "modified", A: "added", D: "deleted", R: "renamed", C: "copied", T: "type changed", "?": "untracked", U: "conflict" };
  function changeRow(f, side) {
    const slash = f.path.replace(/\/$/, "").lastIndexOf("/");
    const lines = f.status === "?" ? "" : f.binary ? "binary" : f.add != null ? `<span class="a">+${f.add}</span> <span class="d">−${f.del}</span>` : "";
    const acts = side === "staged" ? `<button type="button" class="gx-ghost" data-act="unstage" data-file="${esc(f.path)}" title="Unstage">−</button>`
      : side === "conflict" ? `<button type="button" class="gx-ghost" data-act="merge-editor" data-file="${esc(f.path)}" title="Resolve in VS Code's merge editor">Resolve…</button><button type="button" class="gx-ghost" data-act="stage" data-file="${esc(f.path)}" title="Mark as resolved (stage it)">✓</button>`
      : `<button type="button" class="gx-ghost gx-danger" data-act="discard" data-file="${esc(f.path)}" data-status="${esc(f.status)}" title="Discard (asks first)">↺</button><button type="button" class="gx-ghost" data-act="stage" data-file="${esc(f.path)}" title="Stage">＋</button>`;
    return `<div class="gx-file gx-chg" tabindex="0" data-chg="${esc(f.path)}" data-side="${side}" data-status="${esc(f.status)}" aria-selected="${chgSel?.path === f.path && chgSel.side === side}" title="${esc(f.oldPath ? `${f.oldPath} → ${f.path}` : f.path)}">
      <span class="st ${f.status === "?" ? "U" : esc(f.status)}" title="${STATUS_NAME[f.status] ?? f.status}">${f.status === "?" ? "U" : esc(f.status)}</span>
      <span class="fn"><span class="dir">${esc(f.path.slice(0, slash + 1))}</span>${esc(f.path.slice(slash + 1))}</span><span class="lines">${lines}</span><span class="hov">${acts}</span></div>`;
  }
  function changesHTML() {
    if (!chg) return '<div class="gx-empty"><span class="gx-spin"></span> Reading the changes…</div>';
    const sec = (title, list, side, act) => `<div class="gx-fsec"><div class="fh"><span class="gx-kicker">${title} · ${list.length}</span>${act && list.length ? act : ""}</div>${list.map((f) => changeRow(f, side)).join("") || '<div class="gx-empty">Nothing.</div>'}</div>`;
    const can = chg.staged.length || amend;
    const draft = drafts.get(picked) ?? "";
    return `<div class="gx-changes">
      ${chg.conflicts.length ? sec("Conflicts", chg.conflicts, "conflict", "") : ""}
      ${sec("Unstaged", chg.unstaged, "unstaged", '<button type="button" class="gx-ghost" data-act="stage-all">Stage all</button>')}
      ${sec("Staged", chg.staged, "staged", '<button type="button" class="gx-ghost" data-act="unstage-all">Unstage all</button>')}
      <div class="gx-commitbox">
        <textarea data-msg placeholder="Commit message (Ctrl+Enter commits)" spellcheck="true">${esc(draft)}</textarea>
        <div class="row"><label><input type="checkbox" data-amend ${amend ? "checked" : ""}> Amend the last commit</label><span class="who">on ${esc(chg.branch ?? "a detached HEAD")}</span></div>
        <div class="row"><span style="flex:1"></span><button type="button" data-act="commit" ${can && !busy ? "" : "disabled"}>${busy === "commit" ? '<span class="gx-spin"></span> ' : ""}Commit</button><button type="button" class="gx-pri" data-act="commit-push" ${can && !busy && chg.branch ? "" : "disabled"}>${busy === "commit-push" ? '<span class="gx-spin"></span> ' : ""}Commit &amp; Push</button></div>
      </div></div>`;
  }
  function drawChange(head, body) {
    if (!chgSel) {
      paint(head, `<div class="subj">${esc(repo.name)}</div><div class="meta"><span>${chg ? `${chg.unstaged.length} unstaged · ${chg.staged.length} staged` : ""}</span></div>`);
      paint(body, '<div class="gx-empty">Pick a file to see its diff; stage, unstage or discard it — or a single hunk of it.</div>');
      return;
    }
    const f = chgSel, untracked = f.status === "?", folder = untracked && f.path.endsWith("/");
    const where = f.side === "staged" ? "staged: the index against HEAD" : f.side === "conflict" ? "in conflict" : untracked ? "untracked" : "the working tree against the index";
    const acts = f.side === "staged" ? `<button type="button" data-act="unstage" data-file="${esc(f.path)}">Unstage file</button>`
      : `${f.side === "conflict" ? `<button type="button" class="gx-pri" data-act="merge-editor" data-file="${esc(f.path)}">Resolve in merge editor</button>` : ""}<button type="button" data-act="stage" data-file="${esc(f.path)}">${f.side === "conflict" ? "Mark resolved" : "Stage file"}</button>${f.side === "conflict" ? "" : `<button type="button" class="gx-danger" data-act="discard" data-file="${esc(f.path)}" data-status="${esc(f.status)}">Discard…</button>`}`;
    paint(head, `<div class="subj">${esc(f.path)}</div><div class="meta"><span>${where}</span><span>${STATUS_NAME[f.status] ?? f.status}</span></div>
      <div class="acts">${acts}${folder ? "" : `<button type="button" data-act="open" data-file="${esc(f.path.replace(/\/$/, ""))}">Open in VS Code</button>`}</div>`);
    const buttons = f.side === "conflict" || untracked ? null : (i) => f.side === "staged"
      ? `<button type="button" class="gx-ghost" data-act="hunk" data-hunk="${i}" data-how="unstage">Unstage hunk</button>`
      : `<button type="button" class="gx-ghost" data-act="hunk" data-hunk="${i}" data-how="stage">Stage hunk</button><button type="button" class="gx-ghost gx-danger" data-act="hunk" data-hunk="${i}" data-how="discard">Discard hunk</button>`;
    const d = chgDiff;
    paint(body, !d || d.file !== f.path ? '<div class="gx-empty"><span class="gx-spin"></span></div>'
      : d.error ? `<div class="gx-empty">${esc(d.error)}</div>`
      : d.folder ? '<div class="gx-empty">An untracked folder: staged or discarded whole.</div>'
      : d.large ? `<div class="gx-empty">Too large to show here (${Math.round(d.size / 1000)} kB of diff).</div>`
      : d.binary ? '<div class="gx-empty">A binary file.</div>' : diffHTML(d.patch, buttons));
  }
  // A diff's hunks as Kepler cuts them (git/changes.js hunksOf): the text a hunk goes back with.
  function hunkTexts(patch) {
    const lines = String(patch).split("\n"), start = lines.findIndex((l) => l.startsWith("@@")), out = [];
    if (start < 0) return out;
    for (const l of lines.slice(start)) { if (l.startsWith("@@")) out.push([l]); else if (out.length) out[out.length - 1].push(l); }
    for (const h of out) while (h.length > 1 && h[h.length - 1] === "") h.pop();
    return out.map((h) => h.join("\n"));
  }
  async function loadChanges() {
    if (!picked) return;
    const want = picked;
    try {
      const c = await call("GET", q("/git/changes", { path: want }));
      if (picked !== want) return;
      chg = c;
      if (chgSel) {
        const still = (chgSel.side === "staged" ? c.staged : chgSel.side === "conflict" ? c.conflicts : c.unstaged).find((x) => x.path === chgSel.path);
        if (still) { chgSel = { ...still, side: chgSel.side }; loadChangeDiff(); } else { chgSel = null; chgDiff = null; }
      }
    } catch (e) { if (picked === want) say(e.message, "bad"); }
    draw();
  }
  async function loadChangeDiff() {
    const f = chgSel;
    if (!f) return;
    try {
      const d = await call("GET", q("/git/changes/diff", { path: picked, file: f.path, ...(f.side === "staged" ? { staged: "1" } : {}), ...(f.status === "?" ? { untracked: "1" } : {}) }));
      if (chgSel !== f) return;
      chgDiff = d; chgHunks = d.patch ? hunkTexts(d.patch) : [];
    } catch (e) { if (chgSel === f) chgDiff = { file: f.path, error: e.message }; }
    drawDetail();
  }
  // A change made: the changes, the repo's line and the list read again.
  const changed = () => Promise.all([loadChanges(), loadRepo()]);
  async function changeOp(name, path, body, done) {
    if (busy) return;
    busy = name; drawPane();
    try { const r = await call("POST", path, { path: picked, ...body }); if (done) say(typeof done === "function" ? done(r) : done); return r; }
    catch (e) { say(e.message, "bad"); throw e; }
    finally { busy = null; await changed(); }
  }
  function doCommit(andPush) {
    const message = (root.querySelector("[data-msg]")?.value ?? drafts.get(picked) ?? "").trim();
    if (!message) { say("A commit needs a message", "bad"); root.querySelector("[data-msg]")?.focus(); return; }
    const was = picked;
    changeOp(andPush ? "commit-push" : "commit", "/git/changes/commit", { message, amend, push: andPush }, (r) => `${amend ? "Amended" : "Committed"} ${r.sha.slice(0, 7)}${andPush ? " and pushed" : ""}`)
      .then(() => { drafts.delete(was); amend = false; drawPane(); }).catch(() => {});
  }

  // ── Stashes: each with its message and age; picked, its files and a file's diff; apply, pop, drop ──
  function stashesHTML() {
    const head = `<div class="gx-sec"><span class="gx-kicker">Stashes · ${stashList?.length ?? "…"}</span><button type="button" class="gx-ghost" data-act="stash-new" ${busy ? "disabled" : ""}>＋ Stash changes…</button></div>`;
    if (!stashList) return `${head}<div class="gx-empty"><span class="gx-spin"></span></div>`;
    if (!stashList.length) return `${head}<div class="gx-empty">No stash.</div>`;
    return head + stashList.map((s) => `<div class="gx-bn gx-stash" tabindex="0" data-stash="${esc(s.ref)}" aria-selected="${stashSel === s.ref}">
      <span class="ic">${ICON.box}</span><span class="nm"><code>${esc(s.ref)}</code> ${esc(s.subject)}</span><span class="meta"><span class="gx-when">${esc(ago(s.at))}</span></span>
      <span class="hov"><button type="button" data-act="stash-apply" data-ref="${esc(s.ref)}">Apply</button><button type="button" data-act="stash-pop" data-ref="${esc(s.ref)}">Pop</button><button type="button" class="gx-ghost gx-danger" data-act="stash-drop" data-ref="${esc(s.ref)}" title="Drop it">✕</button></span></div>`).join("");
  }
  function drawStash(head, body) {
    const s = stashList?.find((x) => x.ref === stashSel);
    if (!s) { paint(head, `<div class="subj">${esc(repo.name)}</div>`); paint(body, '<div class="gx-empty">Pick a stash to see what it holds.</div>'); return; }
    paint(head, `<div class="subj">${esc(s.subject)}</div><div class="meta"><span>${esc(s.ref)}</span><span>${esc(s.sha.slice(0, 10))}</span><span>${esc(ago(s.at))} ago</span></div>
      <div class="acts"><button type="button" data-act="stash-apply" data-ref="${esc(s.ref)}">Apply</button><button type="button" class="gx-pri" data-act="stash-pop" data-ref="${esc(s.ref)}">Pop</button><button type="button" class="gx-danger" data-act="stash-drop" data-ref="${esc(s.ref)}">Drop…</button></div>`);
    if (!stashFiles) { paint(body, '<div class="gx-empty"><span class="gx-spin"></span></div>'); return; }
    const files = stashFiles.map((f) => { const slash = f.path.lastIndexOf("/"); return `<div class="gx-file" tabindex="0" data-stash-file="${esc(f.path)}" aria-selected="${f.path === stashFile}">
      <span class="st ${esc(f.status)}">${esc(f.status)}</span><span class="fn"><span class="dir">${esc(f.path.slice(0, slash + 1))}</span>${esc(f.path.slice(slash + 1))}</span><span class="lines">${f.binary ? "binary" : f.add != null ? `<span class="a">+${f.add}</span> <span class="d">−${f.del}</span>` : ""}</span></div>`; }).join("");
    paint(body, `<div class="gx-kicker" style="margin:4px 6px 2px">${stashFiles.length} file${stashFiles.length === 1 ? "" : "s"}</div><div class="gx-files">${files}</div>`);
  }
  async function loadStashes() {
    if (!picked) return;
    const want = picked;
    try { const r = await call("GET", q("/git/stashes", { path: want })); if (picked !== want) return; stashList = r.stashes; if (stashSel && !stashList.some((s) => s.ref === stashSel)) { stashSel = null; stashFiles = null; } }
    catch (e) { say(e.message, "bad"); }
    draw();
  }
  async function pickStash(ref) {
    stashSel = ref; stashFiles = null; stashFile = null; stashDiffData = null; draw();
    try { const r = await call("GET", q("/git/stash/files", { path: picked, ref })); if (stashSel === ref) stashFiles = r.files; }
    catch (e) { if (stashSel === ref) { stashFiles = []; say(e.message, "bad"); } }
    drawDetail();
  }
  async function pickStashFile(file) {
    const ref = stashSel;
    stashFile = file; stashDiffData = null; drawDetail();
    try { const d = await call("GET", q("/git/stash/diff", { path: picked, ref, file })); if (stashSel === ref && stashFile === file) stashDiffData = d; }
    catch (e) { if (stashFile === file) stashDiffData = { file, error: e.message }; }
    drawDetail();
  }
  // A merge, rebase, cherry-pick, revert or the operation's next step done: said; met a conflict: said, and Changes
  // shows the files to resolve.
  function opDone(r, what) {
    if (r?.done) { say(`${what}: done`); return; }
    if (r?.conflicts) {
      say(`${what}: ${r.conflicts.length} file${r.conflicts.length === 1 ? "" : "s"} in conflict — resolve them in Changes, then Continue`, "bad", 12000);
      tab = "changes"; leaveCommit(); loadChanges(); draw();
    }
  }

  function draw() { if (!built) build(); drawRepos(); drawTop(); drawPane(); drawDetail(); drawToast(); drawModal(); }

  // ── loading ──
  async function loadList() {
    try { const r = await call("GET", "/git/repos"); repos = r.repos; syncInfo = r.sync; listErr = null; reading = r.reading || r.repos.some((x) => x.pending); }
    catch (e) { listErr = `The repos could not be read: ${e.message}`; }
    if (picked && repos && !repos.some((r) => r.path === picked)) picked = null;
    if (!picked && repos?.length) picked = repos[0].path;
    draw();
  }
  // One read at a time: an ask while one runs is answered by one more read after it (a large repo's detail takes
  // seconds, and asks that came meanwhile would pile up).
  let repoLoading = null, repoAgain = false;
  function loadRepo() {
    if (!picked) return Promise.resolve();
    if (repoLoading) { repoAgain = true; return repoLoading; }
    repoLoading = (async () => {
      const want = picked;
      try {
        const r = await call("GET", q("/git/repo", { path: want }));
        if (picked !== want) return;
        repo = r;
        if (sel) loadCompare();
      } catch (e) { if (picked === want) say(`${e.message}`, "bad"); }
      draw();
    })().finally(() => { repoLoading = null; if (repoAgain) { repoAgain = false; loadRepo(); } });
    return repoLoading;
  }
  async function loadEvents() {
    if (!picked) return;
    const want = picked;
    try { const r = await call("GET", q("/git/sync", { path: want, limit: 150 })); if (picked === want) { events = r.events; syncInfo = { ...syncInfo, ...r.settings, progress: r.progress }; } }
    catch (e) { say(e.message, "bad"); }
    draw();
  }
  async function loadCompare() {
    if (!repo || !sel) return;
    const b = sel.kind === "local" ? repo.branches.find((x) => x.name === sel.name) : null;
    const [a, other] = sel.kind === "local" ? [b?.name, b?.upstream] : [sel.name, cur()?.name];
    if (!a || !other || (b && b.gone)) { cmp = null; return; }
    const key = `${picked}|${a}|${other}`;
    try { const r = await call("GET", q("/git/compare", { path: picked, a, b: other })); if (key === `${picked}|${sel?.kind === "local" ? sel.name : sel?.name}|${other}`) cmp = r; }
    catch (e) { cmp = { onlyA: [], onlyB: [] }; say(e.message, "bad"); }
    drawDetail();
  }
  const refresh = () => Promise.all([loadList(), loadRepo(), tab === "sync" ? loadEvents() : null]);

  // The History a page at a time (reset: from the top, for what the filter says now); a load for another filter that
  // comes back late is dropped.
  const histKey = () => `${picked}|${hist.ref}|${hist.q}|${hist.firstParent}`;
  async function loadHistory(reset) {
    if (!picked || (hist.loading && !reset)) return;
    const key = histKey();
    if (reset) { hist.commits = []; hist.more = false; hist.error = null; }
    hist.key = key; hist.loading = true; drawPane();
    try {
      const r = await call("GET", q("/git/log", { path: picked, ref: hist.ref, q: hist.q, firstParent: hist.firstParent ? "1" : "0", skip: hist.commits.length, limit: 300 }));
      if (hist.key !== key) return;
      hist.commits = hist.commits.concat(r.commits); hist.more = r.more;
    } catch (e) { if (hist.key === key) hist.error = e.message; }
    finally { if (hist.key === key) { hist.loading = false; drawPane(); } }
  }
  // The commit picked: marked in the list where it is (no repaint of a long history), up close on the right. Its diff
  // waits for a file's click: shown wide, it would cover the list being clicked through.
  async function loadCommit(sha) {
    commitSel = sha; commitData = null; fileSel = null; diffData = null;
    for (const r of root.querySelectorAll('.gx-commit[aria-selected="true"]')) r.setAttribute("aria-selected", "false");
    root.querySelector(`.gx-commit[data-commit="${sha}"]`)?.setAttribute("aria-selected", "true");
    drawDetail();
    try {
      const c = await call("GET", q("/git/commit", { path: picked, sha }));
      if (commitSel !== sha) return;
      commitData = c;
    } catch (e) { if (commitSel === sha) { commitSel = null; say(e.message, "bad"); } }
    drawDetail();
  }
  async function loadDiff(file, oldPath) {
    const sha = commitSel;
    fileSel = file; diffData = null; drawDetail();
    try { const d = await call("GET", q("/git/commit/diff", { path: picked, sha, file, ...(oldPath ? { oldPath } : {}) })); if (commitSel === sha && fileSel === file) diffData = d; }
    catch (e) { if (commitSel === sha && fileSel === file) diffData = { file, error: e.message }; }
    drawDetail();
  }
  const leaveCommit = () => { commitSel = null; commitData = null; fileSel = null; diffData = null; };

  function pickRepo(path) {
    if (path === picked) return;
    picked = path; keep.set("repo", path);
    repo = null; sel = null; cmp = null; events = null;
    leaveCommit();
    hist = { ...hist, key: null, ref: hist.ref === "all" ? "all" : "HEAD", commits: [], more: false, loading: false, error: null };
    draw();
    loadRepo();
    if (tab === "sync") loadEvents();
    if (tab === "history") loadHistory(true);
    chg = null; chgSel = null; chgDiff = null; chgHunks = []; amend = false;
    stashList = null; stashSel = null; stashFiles = null; stashFile = null; stashDiffData = null;
    if (tab === "stashes") loadStashes();
    if (tab === "changes") loadChanges();
  }

  // ── what the station says ──
  function say(text, kind = "ok", ms = kind === "bad" ? 9000 : 3500) {
    toast = { text, kind };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast = null; drawToast(); }, ms);
    drawToast();
  }
  function drawToast() {
    const t = el(".gx-toast");
    if (!t) return;
    t.hidden = !toast;
    if (toast) { t.className = `gx-toast ${toast.kind}`; t.textContent = toast.text; }
  }
  // A question before something that cannot be taken back, or a new branch's name.
  function ask(m) { modal = m; drawModal(); setTimeout(() => el(".gx-modal input, .gx-modal [data-yes]")?.focus(), 0); }
  function closeModal() { modal = null; drawModal(); }
  function drawModal() {
    const box = el(".gx-modal");
    if (!box) return;
    box.hidden = !modal;
    if (!modal) { box.innerHTML = ""; return; }
    if (box.dataset.for === modal.id) return;
    box.dataset.for = modal.id;
    box.innerHTML = `<div role="dialog" aria-modal="true" aria-label="${esc(modal.title)}"${modal.wide ? ' class="wide"' : ""}><h4>${esc(modal.title)}</h4>${modal.text ? `<p>${modal.text}</p>` : ""}${modal.form ?? ""}
      <div class="row"><button type="button" data-no>Cancel</button><button type="button" class="${modal.danger ? "gx-danger" : "gx-pri"}" data-yes>${esc(modal.yes)}</button></div></div>`;
  }

  // An operation on the picked repo: its button busy, git's word on a refusal, everything read again after.
  async function run(name, method, path, body, done) {
    if (busy) return;
    busy = name; drawTop();
    try { const r = await call(method, path, { path: picked, ...body }); if (done) say(typeof done === "function" ? done(r) : done); return r; }
    catch (e) { say(e.message, "bad"); throw e; }
    finally { busy = null; await Promise.all([loadRepo(), loadList()]); }
  }

  let modalSeq = 0;
  function onClick(e) {
    const t = e.target;
    if (modal) {
      if (t.closest("[data-no]") || t === el(".gx-modal")) { closeModal(); return; }
      // Its fields are read before it goes (closing empties it); a question it asks next stays open.
      if (t.closest("[data-yes]")) { const m = modal, box = el(".gx-modal"); modal = null; m.onYes(box); if (!modal) drawModal(); return; }
      return;
    }
    const groupB = t.closest("[data-group]");
    if (groupB) {
      const k = groupB.dataset.group;
      if (folded.has(k)) folded.delete(k); else folded.add(k);
      keep.set("folded", JSON.stringify([...folded]));
      drawRepos();
      return;
    }
    const chipB = t.closest("[data-chip]");
    if (chipB) { chip = chipB.dataset.chip; drawRepos(); return; }
    const opB = t.closest("[data-op]");
    if (opB) {
      const op = opB.dataset.op;
      run(op, "POST", `/git/${op}`, {}, { fetch: "Fetched every remote", pull: "Pulled", push: "Pushed" }[op]).catch(() => {});
      return;
    }
    const act = t.closest("[data-act]");
    if (act) { doAct(act.dataset.act, act.dataset); return; }
    const cm = t.closest("[data-commit]");
    if (cm) { loadCommit(cm.dataset.commit); return; }
    const fd = t.closest("[data-file-diff]");
    if (fd) { for (const x of root.querySelectorAll('.gx-file[aria-selected="true"]')) x.setAttribute("aria-selected", "false"); fd.setAttribute("aria-selected", "true"); loadDiff(fd.dataset.fileDiff, fd.dataset.old || null); return; }
    const sb = t.closest("[data-stash]");
    if (sb) { pickStash(sb.dataset.stash); return; }
    const sf = t.closest("[data-stash-file]");
    if (sf) { pickStashFile(sf.dataset.stashFile); return; }
    const cf = t.closest("[data-chg]");
    if (cf) {
      const list = !chg ? [] : cf.dataset.side === "staged" ? chg.staged : cf.dataset.side === "conflict" ? chg.conflicts : chg.unstaged;
      const file = list.find((x) => x.path === cf.dataset.chg);
      if (!file) return;
      chgSel = { ...file, side: cf.dataset.side }; chgDiff = null; chgHunks = [];
      for (const x of root.querySelectorAll('.gx-chg[aria-selected="true"]')) x.setAttribute("aria-selected", "false");
      cf.setAttribute("aria-selected", "true");
      drawDetail(); loadChangeDiff();
      return;
    }
    const pb = t.closest("[data-pick-branch]");
    if (pb) { tab = "branches"; sel = { kind: "local", name: pb.dataset.pickBranch }; cmp = null; draw(); loadCompare(); return; }
    const tabB = t.closest("[data-tab]");
    if (tabB) {
      const was = tab;
      tab = tabB.dataset.tab;
      if (was !== tab) leaveCommit();
      draw();
      if (tab === "sync") loadEvents();
      if (tab === "history" && hist.key !== histKey()) loadHistory(true);
      if (tab === "changes") loadChanges();
      if (tab === "stashes") loadStashes();
      return;
    }
    const repoB = t.closest("[data-repo]");
    if (repoB) { pickRepo(repoB.dataset.repo); return; }
    const sw_ = t.closest("[data-setting], [data-repo-sync]");
    if (sw_) {
      const on = sw_.getAttribute("aria-checked") !== "true";
      sw_.setAttribute("aria-checked", String(on));
      if (sw_.dataset.setting) saveSettings({ [sw_.dataset.setting]: on });
      else repoSetting({ enabled: on });
      return;
    }
    const br = t.closest("[data-branch], [data-rbranch]");
    if (br) {
      sel = br.dataset.branch ? { kind: "local", name: br.dataset.branch } : { kind: "remote", name: br.dataset.rbranch };
      cmp = null; drawPane(); drawDetail(); loadCompare();
    }
  }
  function onChange(e) {
    if (e.target.matches("[data-amend]")) {
      amend = e.target.checked;
      if (amend && !(drafts.get(picked) ?? "").trim() && chg?.headMessage) drafts.set(picked, chg.headMessage);
      drawPane();
      return;
    }
    if (e.target.matches("[data-href]")) { hist.ref = e.target.value; keep.set("histRef", hist.ref === "all" ? "all" : "HEAD"); leaveCommit(); drawDetail(); loadHistory(true); return; }
    if (e.target.matches("[data-repo-interval]")) repoSetting({ intervalMinutes: e.target.value ? Number(e.target.value) : null });
    if (e.target.matches("[data-setting-interval]")) saveSettings({ intervalMinutes: Number(e.target.value) });
  }
  async function saveSettings(patch) {
    try { const s = await call("PUT", "/git/sync/settings", patch); syncInfo = { ...syncInfo, ...s }; say("Saved for every repo"); }
    catch (e) { say(e.message, "bad"); }
    draw();
  }
  async function repoSetting(patch) {
    try { repo.sync = await call("PUT", "/git/sync/repo", { path: picked, ...patch }); const line = repos?.find((r) => r.path === picked); if (line) line.sync = repo.sync; say("Saved for this repo"); }
    catch (e) { say(e.message, "bad"); }
    draw();
  }

  function doAct(act, d) {
    const cur_ = cur()?.name ?? "the detached HEAD";
    if (act === "merge") {
      ask({ id: `m${++modalSeq}`, title: `Merge ${d.ref} into ${cur_}?`, yes: "Merge", form: '<label class="inline"><input type="checkbox" data-noff> Always a merge commit (--no-ff)</label>',
        text: "A conflict leaves the merge under way: resolve it in Changes, then Continue — or Abort.",
        onYes: (box) => run("merge", "POST", "/git/merge", { ref: d.ref, noFf: !!box.querySelector("[data-noff]")?.checked }).then((r) => opDone(r, `Merge of ${d.ref}`)).catch(() => {}) });
      return;
    }
    if (act === "rebase") {
      ask({ id: `m${++modalSeq}`, title: `Rebase ${cur_} onto ${d.ref}?`, yes: "Rebase", danger: true,
        text: `${esc(cur_)}'s own commits are made again on top of ${esc(d.ref)}: new SHAs — pushed before, it needs a force push. A conflict leaves the rebase under way.`,
        onYes: () => run("rebase", "POST", "/git/rebase", { onto: d.ref }).then((r) => opDone(r, `Rebase onto ${d.ref}`)).catch(() => {}) });
      return;
    }
    if (act === "cherry-pick" || act === "revert") {
      const pick = act === "cherry-pick";
      ask({ id: `m${++modalSeq}`, title: `${pick ? "Cherry-pick" : "Revert"} ${d.sha.slice(0, 7)}?`, yes: pick ? "Cherry-pick" : "Revert",
        text: pick ? `Its change is made again on ${esc(cur_)} as a new commit.` : `A new commit on ${esc(cur_)} undoes it.`,
        onYes: () => run(act, "POST", `/git/${act}`, { sha: d.sha }).then((r) => opDone(r, `${pick ? "Cherry-pick" : "Revert"} of ${d.sha.slice(0, 7)}`)).catch(() => {}) });
      return;
    }
    if (act === "reset") {
      ask({ id: `m${++modalSeq}`, title: `Reset ${cur_} to ${d.sha.slice(0, 7)}?`, yes: "Reset", danger: true,
        form: `<label class="inline"><input type="radio" name="gx-reset" value="soft"> Soft — the changes since stay staged</label><label class="inline"><input type="radio" name="gx-reset" value="mixed" checked> Mixed — they stay in the working tree</label><label class="inline"><input type="radio" name="gx-reset" value="hard"> Hard — they are gone (uncommitted work too)</label>`,
        text: "The HEAD it leaves is kept in the sync's log and in git's reflog.",
        onYes: (box) => { const mode = box.querySelector('input[name="gx-reset"]:checked')?.value ?? "mixed"; run("reset", "POST", "/git/reset", { sha: d.sha, mode }, (r) => `Reset --${mode} (HEAD was ${r.before.slice(0, 7)})`).catch(() => {}); } });
      return;
    }
    if (act === "detach") {
      ask({ id: `m${++modalSeq}`, title: `Check out ${d.sha.slice(0, 7)} alone?`, yes: "Checkout", text: "A detached HEAD: commits made there belong to no branch until you make one.",
        onYes: () => run("detach", "POST", "/git/detach", { sha: d.sha }, `Checked out ${d.sha.slice(0, 7)}`).catch(() => {}) });
      return;
    }
    if (act === "op") {
      const go = () => run("op", "POST", "/git/operation", { action: d.how }).then((r) => { if (d.how === "abort") say("Aborted"); else opDone(r, d.how === "skip" ? "Skipped" : "Continued"); if (!r.operation) loadChanges(); }).catch(() => {});
      if (d.how !== "abort") { go(); return; }
      ask({ id: `m${++modalSeq}`, title: `Abort the ${repo.operation}?`, yes: "Abort", danger: true, text: "The repo goes back to where it was before it; what you resolved so far is lost.", onYes: go });
      return;
    }
    if (act === "show-conflicts") { tab = "changes"; leaveCommit(); draw(); loadChanges(); return; }
    // Resolve: VS Code's merge editor for the file —
    // from the banner the first in conflict, Changes open beside it; ✓ stages it once it is resolved.
    if (act === "merge-editor") { post({ type: "orbit:gitMerge", repo: picked, path: `${picked}/${d.file}` }); say(`${d.file}: the merge editor opens in VS Code`); return; }
    if (act === "resolve-first") {
      tab = "changes"; leaveCommit(); draw();
      loadChanges().then(() => { const f = chg?.conflicts[0]; if (f) doAct("merge-editor", { file: f.path }); else say("No file in conflict any more"); });
      return;
    }
    if (act === "tag-new") {
      ask({ id: `m${++modalSeq}`, title: `A tag at ${d.sha ? d.sha.slice(0, 7) : "HEAD"}`, yes: "Create", form: '<label>Name<input data-tname placeholder="v1.2.3" spellcheck="false"></label><label>Message (makes it annotated)<input data-tmsg spellcheck="true"></label>',
        onYes: (box) => { const name = box.querySelector("[data-tname]").value.trim(); if (!name) { say("A tag needs a name", "bad"); return; } run("tag", "POST", "/git/tag", { name, sha: d.sha || null, message: box.querySelector("[data-tmsg]").value }, `Tagged ${name}`).catch(() => {}); } });
      return;
    }
    if (act === "tag-push") { run("tag-push", "POST", "/git/tag/push", { name: d.name }, `Pushed ${d.name}`).catch(() => {}); return; }
    if (act === "tag-delete") {
      ask({ id: `m${++modalSeq}`, title: `Delete the tag ${d.name}?`, yes: "Delete", danger: true, form: '<label class="inline"><input type="checkbox" data-remote-too> On origin too</label>',
        onYes: (box) => { const remote = !!box.querySelector("[data-remote-too]")?.checked; (remote ? run("tag-push", "POST", "/git/tag/push", { name: d.name, delete: true }) : Promise.resolve()).then(() => run("tag-delete", "POST", "/git/tag/delete", { name: d.name }, `Deleted ${d.name}${remote ? " here and on origin" : ""}`)).catch(() => {}); } });
      return;
    }
    if (act === "stash-new") {
      ask({ id: `m${++modalSeq}`, title: "Stash the changes", yes: "Stash", form: '<label>Message<input data-smsg spellcheck="true" placeholder="what it is"></label><label class="inline"><input type="checkbox" data-suntracked> Untracked files too</label>',
        onYes: (box) => run("stash", "POST", "/git/stash", { message: box.querySelector("[data-smsg]").value, untracked: !!box.querySelector("[data-suntracked]")?.checked }, "Stashed").then(loadStashes).catch(() => {}) });
      return;
    }
    if (act === "stash-apply" || act === "stash-pop") {
      const pop = act === "stash-pop";
      run("stash-apply", "POST", "/git/stash/apply", { ref: d.ref, pop }).then((r) => {
        if (r.conflicts.length) { say(`${r.conflicts.length} file${r.conflicts.length === 1 ? "" : "s"} in conflict${r.kept ? " — the stash is kept" : ""}: resolve in Changes`, "bad", 12000); tab = "changes"; loadChanges(); }
        else say(pop ? `Popped ${d.ref}` : `Applied ${d.ref}`);
        stashSel = null; stashFiles = null; loadStashes();
      }).catch(() => {});
      return;
    }
    if (act === "stash-drop") {
      ask({ id: `m${++modalSeq}`, title: `Drop ${d.ref}?`, yes: "Drop", danger: true, text: "Its SHA stays in the sync's log.",
        onYes: () => run("stash-drop", "POST", "/git/stash/drop", { ref: d.ref }, `Dropped ${d.ref}`).then(() => { stashSel = null; stashFiles = null; loadStashes(); }).catch(() => {}) });
      return;
    }
    if (act === "stage" || act === "unstage") { changeOp(act, `/git/changes/${act}`, { files: [d.file] }).catch(() => {}); return; }
    if (act === "stage-all" || act === "unstage-all") { changeOp(act, `/git/changes/${act.slice(0, -4)}`, { all: true }).catch(() => {}); return; }
    if (act === "discard") {
      const untracked = d.status === "?";
      ask({ id: `m${++modalSeq}`, title: `Discard ${d.file}?`, yes: untracked ? "Delete it" : "Discard", danger: true,
        text: untracked ? `It was never committed: ${d.file.endsWith("/") ? "the folder and everything in it are" : "it is"} deleted for good.` : "Your changes to it in the working tree are lost; what is staged stays.",
        onYes: () => changeOp("discard", "/git/changes/discard", { files: [d.file] }, untracked ? `Deleted ${d.file}` : `Discarded the changes to ${d.file}`).catch(() => {}) });
      return;
    }
    if (act === "hunk") {
      const i = Number(d.hunk), text = chgHunks[i], file = chgSel?.path;
      if (!file || text == null) return;
      const go = () => changeOp("hunk", "/git/changes/hunk", { file, action: d.how, index: i, text }, { stage: "Hunk staged", unstage: "Hunk unstaged", discard: "Hunk discarded" }[d.how]).catch(() => {});
      if (d.how !== "discard") { go(); return; }
      ask({ id: `m${++modalSeq}`, title: "Discard this hunk?", yes: "Discard", danger: true, text: `Its change to ${esc(file)} in the working tree is lost.`, onYes: go });
      return;
    }
    if (act === "commit" || act === "commit-push") { doCommit(act === "commit-push"); return; }
    if (act === "first-parent") { hist.firstParent = !hist.firstParent; loadHistory(true); return; }
    if (act === "hist-reload") { loadHistory(true); return; }
    if (act === "hist-more") { loadHistory(false); return; }
    if (act === "commit-back") { leaveCommit(); drawDetail(); return; }
    if (act === "wide-back") { closeWide(); return; }
    if (act === "wide-step") { wideStep(Number(d.step)); return; }
    if (act === "wide-mode") { diffMode = d.mode; keep.set("diffMode", diffMode); drawWide(); return; }
    if (act === "copy") { post({ type: "orbit:gitCopy", text: d.text }); say(`Copied ${d.text.slice(0, 10)}`); return; }
    if (act === "open") { post({ type: "orbit:gitOpen", path: `${picked}/${d.file}`, line: Number(d.line) || null }); return; }
    if (act === "checkout") { run("checkout", "POST", "/git/checkout", { ref: d.ref }, `Checked out ${d.ref}`).catch(() => {}); return; }
    if (act === "new-branch") {
      const from = d.from || cur()?.name || "HEAD";
      ask({ id: `m${++modalSeq}`, title: "New branch", yes: "Create", form: `<label>Name<input data-name placeholder="feature/PROJ-123-…" spellcheck="false"></label><label>From<input data-from value="${esc(from)}" spellcheck="false"></label><label class="inline"><input type="checkbox" data-switch checked> Check it out</label>`,
        onYes: (box) => {
          const name = box.querySelector("[data-name]").value.trim(), fromV = box.querySelector("[data-from]").value.trim();
          if (!name) { say("A branch needs a name", "bad"); return; }
          run("branch", "POST", "/git/branch", { name, from: fromV, checkout: box.querySelector("[data-switch]").checked }, `Created ${name}`).catch(() => {});
        } });
      return;
    }
    if (act === "delete") {
      const b = repo.branches.find((x) => x.name === d.name);
      ask({ id: `m${++modalSeq}`, title: `Delete ${d.name}?`, yes: "Delete", danger: true,
        text: `Its last commit stays reachable${b?.upstream && !b.gone ? ` on ${esc(b.upstream)}` : ""} only if it is merged somewhere; git refuses otherwise and asks again.`,
        onYes: () => run("delete", "POST", "/git/branch/delete", { name: d.name }, (r) => `Deleted ${r.branch} (was ${r.sha.slice(0, 7)})`).then(() => { if (sel?.name === d.name) sel = null; }).catch((e) => {
          if (!e.body?.unmerged) return;
          ask({ id: `m${++modalSeq}`, title: `${d.name} is not merged`, yes: "Delete anyway", danger: true,
            text: `${esc(d.name)} has commits that are in no other branch. Deleted anyway, they are left only in the reflog (about 90 days).`,
            onYes: () => run("delete", "POST", "/git/branch/delete", { name: d.name, force: true }, (r) => `Deleted ${r.branch} (was ${r.sha.slice(0, 7)})`).then(() => { if (sel?.name === d.name) sel = null; }).catch(() => {}) });
        }) });
      return;
    }
    if (act === "delete-remote") {
      ask({ id: `m${++modalSeq}`, title: `Delete ${d.remote}/${d.name} on the remote?`, yes: "Delete on the remote", danger: true,
        text: `The branch goes for everyone who works with ${esc(d.remote)}. Its commits stay wherever else they are.`,
        onYes: () => run("delete-remote", "POST", "/git/remote-branch/delete", { remote: d.remote, name: d.name }, `Deleted ${d.remote}/${d.name}`).then(() => { sel = null; }).catch(() => {}) });
      return;
    }
    if (act === "wt-prune") { run("wt-prune", "POST", "/git/worktree/prune", {}, (r) => r.pruned.length ? `Dropped ${r.pruned.length} worktree${r.pruned.length === 1 ? "" : "s"} whose folder was gone` : "Nothing to prune").catch(() => {}); return; }
    if (act === "wt-unlock") { run("wt-unlock", "POST", "/git/worktree/unlock", { worktree: d.wt }, "Unlocked").catch(() => {}); return; }
    if (act === "wt-remove") {
      const w = (repo.worktrees ?? []).find((x) => x.path === d.wt);
      ask({ id: `m${++modalSeq}`, title: "Remove this worktree?", yes: "Remove", danger: true,
        text: `Its folder <b>${esc(d.wt)}</b> is deleted${w?.branch && !w.branchGone ? `; the branch ${esc(w.branch)} stays` : ""}. Git refuses when uncommitted or untracked files are there — you are asked again then.`,
        onYes: () => run("wt-remove", "POST", "/git/worktree/remove", { worktree: d.wt }, "Removed the worktree").catch((e) => {
          if (!e.body?.dirty) return;
          ask({ id: `m${++modalSeq}`, title: "Files would be lost", yes: "Remove anyway", danger: true,
            text: `${esc(e.message)}. Removed anyway, they are gone — they were never committed.`,
            onYes: () => run("wt-remove", "POST", "/git/worktree/remove", { worktree: d.wt, force: true }, "Removed the worktree and its uncommitted files").catch(() => {}) });
        }) });
      return;
    }
    if (act === "cleanup") {
      cleaning = true; drawPane();
      const repoName = repo?.name;
      call("GET", q("/git/gone", { path: picked })).then((r) => {
        const kept = r.kept.length ? `<details><summary>${r.kept.length} kept</summary><div class="gx-list">${r.kept.map((k) => `<div title="${esc(k.why)}">${esc(k.branch)} <span>— ${esc(k.why)}</span></div>`).join("")}</div></details>` : "";
        if (!r.deletable.length) { say(`Nothing to clean up in ${repoName}: ${r.kept.length} gone branch${r.kept.length === 1 ? "" : "es"} still ${r.kept.length === 1 ? "has" : "have"} changes or ${r.kept.length === 1 ? "is" : "are"} checked out`); return; }
        ask({ id: `m${++modalSeq}`, title: `Delete ${r.deletable.length} gone branch${r.deletable.length === 1 ? "" : "es"}?`, yes: "Delete the ticked ones", danger: true, wide: true,
          text: `Their remote branch is gone and everything they changed is already in ${esc(r.lines.join(", "))}. Each stays in the sync's log with its SHA — Restore brings it back.`,
          form: `<div class="gx-list">${r.deletable.map((d) => `<label class="inline"><input type="checkbox" data-gone="${esc(d.branch)}" data-sha="${esc(d.sha)}" checked> ${esc(d.branch)} <span>→ in ${esc(d.into)}</span></label>`).join("")}</div>${kept}`,
          onYes: (box) => {
            const picks = [...box.querySelectorAll("[data-gone]:checked")].map((i) => ({ branch: i.dataset.gone, sha: i.dataset.sha }));
            if (!picks.length) return;
            run("cleanup", "POST", "/git/gone/delete", { branches: picks }, (x) => `Deleted ${x.deleted.length} branch${x.deleted.length === 1 ? "" : "es"}${x.skipped.length ? `; ${x.skipped.length} changed meanwhile and stayed` : ""}`).then(() => { if (tab === "sync") loadEvents(); }).catch(() => {});
          } });
      }).catch((e) => say(e.message, "bad")).finally(() => { cleaning = false; drawPane(); });
      return;
    }
    if (act === "restore") {
      run("restore", "POST", "/git/sync/restore", { event: Number(d.event) }, (r) => `Restored ${r.branch} at ${r.sha.slice(0, 7)}`).then(loadEvents).catch(() => {});
      return;
    }
    if (act === "sync-all" || act === "sync-repo") {
      call("POST", "/git/sync/run", act === "sync-repo" ? { path: picked } : {})
        .then((r) => { syncInfo = { ...syncInfo, progress: r.progress }; say(act === "sync-repo" ? `Syncing ${repo?.name ?? "the repo"}…` : "Syncing every repo…"); draw(); })
        .catch((e) => say(e.message, "bad"));
    }
  }

  // While it shows: the repo every 30 s (a large repo's reads cost seconds of git), the list every minute (Kepler reads a
  // repo's line again after 3 min) — every 4 s while a sync runs or lines are being read, and once more when it ended.
  let ticks = 0, syncing = false;
  setInterval(() => {
    if (!active() || busy || modal) return;
    ticks++;
    const was = syncing;
    syncing = !!syncInfo?.progress;
    // While a sync runs (minutes over dozens of repos): its progress is the list's — the open repo is read on its own
    // beat (every 4 s would read a large repo many times a minute), and once more when the sync ended.
    if (was && !syncing) { refresh(); return; }
    if (syncing || reading) loadList();
    if (syncing) { if (ticks % 8 === 0) loadRepo(); return; }
    if (reading) return;
    if (ticks % 15 === 0) loadList();
    if (ticks % 8 === 0) { loadRepo(); if (tab === "changes") loadChanges(); }
  }, 4000);

  return {
    // Esc: a question open closes first, then a diff shown wide; false lets the orbit zoom out.
    escape() {
      if (modal) { closeModal(); return true; }
      if (wideOf()) { closeWide(); return true; }
      return false;
    },
    render() { draw(); if (!repos) loadList().then(loadRepo); else refresh(); },
    receive(m) {
      const p = pending.get(m.req);
      if (!p) return;
      pending.delete(m.req);
      if (m.ok) p.ok(m.data); else p.fail(Object.assign(new Error(m.error || "failed"), { status: m.status, body: m.body }));
    },
  };
}
