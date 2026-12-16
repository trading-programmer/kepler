// media/sessionMap.js — the round viewer's first view (media/diff.js mounts it; "Map", m). Live: the round as a flow —
// its phases from the session's own words, its steps under them as they stream, what it touches beside it —, all from
// the chat's items (no tokens). Review: the round's own map of areas (assistant/sessionMap.js draws it while this shows),
// the round's changes as intents beside it (assistant/roundReview.js) — why, kind, what checked them — and, for one, an
// overlay with only its hunks. Optional all of it: marking an intent understood only marks it for the reader;
// "Understood, next" takes the next one still open (Enter), ← → go through them, Esc closes.
//   mount({ host, post, items, cwd, code, askAbout, name }) — host: the element it draws in (inside the viewer, whose
// clicks on [data-jump] go to the chat); post: to the orbit host (sessionMap, roundReview, reviewOk); items(): the chat's
// items; cwd(): the session's folder; code(file, stepIds, box): the viewer draws those hunks of a file into box (a
// Promise); askAbout(question, quote): the ✦ pane asks; name(): the assistant's name.
(() => {
  "use strict";

  const BOX_H = 72, ROW_H = 128, PAD = 24;
  const HEARTBEAT_MS = 15_000, PENDING_MS = 4_000;
  const READS = new Set(["Read", "Grep", "Glob", "LS", "NotebookRead"]), EDITS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
  const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const norm = (p) => String(p ?? "").replace(/\\/g, "/");
  const KIND = { logic: "Logic", "config + logic": "Config + logic", config: "Config", test: "Test", docs: "Docs", mechanical: "Mechanical", scratch: "Scratch" };

  // A map's file pattern against a path relative to the session's folder: a folder/ for all under it, a glob, a path or
  // a file's own name.
  function matches(pattern, rel) {
    const p = norm(pattern).toLowerCase(), r = rel.toLowerCase();
    if (p.endsWith("/")) return r.startsWith(p);
    if (p.includes("*")) return new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*\/?/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*")}$`).test(r);
    return r === p || r.endsWith(`/${p}`);
  }

  // ── live: the round as a flow (an area map lagged behind and showed nothing for a session that
  // works by commands). Phases from the session's own words — the question opens the first; words after some steps
  // close a phase (their first sentence its outcome, when they say more than one) and open the next (their last
  // sentence); thinking opens one —, its steps under them as they stream; beside it what the round touches, from the
  // commands themselves. All of it from the chat's items: no model, no wait. ──
  const clean = (t) => String(t ?? "").replace(/```[\s\S]*?```/g, " ").replace(/[`*_#>]/g, "").replace(/\s+/g, " ").trim();
  const clip = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
  // Sentences: a line break ends one (a heading, a list item); a line ending in ":" leads into the next. A stop ends
  // one only after a word of two letters or more and before a capital — not "25. und 26.11.", not "z. B.".
  const sentencesOf = (t) => String(t ?? "").replace(/```[\s\S]*?```/g, "\n").replace(/:[ \t]*\n+\s*/g, ": ").split(/\n+/)
    .flatMap((line) => clean(line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "")).split(/(?<=[^\s\d.!?]{2}[.!?]+)\s+(?=["„“(\[]?\p{Lu})/u))
    .map((x) => x.trim()).filter(Boolean);
  // "Stand: …", "Summary: …": the label goes, the statement stays.
  const unlabel = (s) => s.replace(/^\p{L}+:\s+(?=\S)/u, "");
  // The round's phases; label(step): a step's words, the title of a phase a step opens. A phase's seq: its thoughts
  // and steps in their order.
  function phasesOf(list, label) {
    const phases = [], at0 = Date.parse(list[0]?.at ?? "") || Date.now();
    const resultAt = list.findIndex((x) => x.kind === "result");
    let cur = null, answer = null;
    const open = (title, it, byThought = false) => { cur = { title: clip(title || "Working", 120), at: Date.parse(it.at ?? "") || at0, plan: "", outcome: "", steps: [], thoughts: [], seq: [], byThought }; phases.push(cur); };
    list.forEach((it, i) => {
      if (it.kind === "user" && it.text?.trim()) { open(sentencesOf(it.text)[0] ?? clean(it.text), it); return; }
      // A thought (its summary; streaming in, maybe no words yet; shown empty, nothing): after steps, a new phase.
      if (it.kind === "thinking") {
        if (!it.text?.trim() && !it.streaming) return;
        if (!cur || cur.steps.length) open(unlabel(sentencesOf(it.text)[0] ?? "") || "Thinking", it, true);
        cur.thoughts.push(it); cur.seq.push(it);
        return;
      }
      if (it.kind === "text" && it.text?.trim()) {
        // The words after the last step of an ended turn: its answer.
        if (resultAt > i && !list.slice(i + 1, resultAt).some((x) => x.kind === "tool")) { answer = it; return; }
        const ss = sentencesOf(it.text);
        // A phase a thought opened takes the words after it as its own: they name it and close the one before.
        const fresh = cur?.byThought && !cur.steps.length;
        if (!cur || cur.steps.length || fresh) {
          const prev = fresh ? phases.at(-2) : cur;
          if (prev && ss.length > 1) prev.outcome = clip(unlabel(ss[0]), 200);
          if (fresh) { cur.title = clip(unlabel(ss.at(-1)), 120); cur.byThought = false; } else open(unlabel(ss.at(-1)), it);
        } else cur.plan = clip(clean(it.text), 400); // words before any step: what the phase sets out to do
        return;
      }
      if (it.kind === "tool") { if (!cur) open(label(it), it); cur.steps.push(it); cur.seq.push(it); }
    });
    return { phases, answer, at0 };
  }
  // A text's lines as it wrote them — its paragraphs and list items (li) —, for the answer's card.
  const linesOf = (t) => String(t ?? "").replace(/```[\s\S]*?```/g, "\n").split(/\n+/)
    .map((l) => ({ li: /^\s*(?:[-*+]|\d+[.)])\s+/.test(l), text: clean(l.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "")) })).filter((l) => l.text);
  const SHELL_NOISE = new Set(["cd", "export", "set", "echo", "printf", "sed", "grep", "cat", "head", "tail", "cut", "sort", "uniq", "wc", "ls", "tr", "awk", "find", "xargs", "true", "false", "sleep", "rm", "cp", "mv", "mkdir", "touch", "tee", "for", "do", "done", "if", "then", "else", "elif", "fi", "while", "until", "case", "esac", "function", "test", "read", "local", "source", "exit", "return",
    "foreach", "param", "try", "catch", "finally", "switch", "where-object", "foreach-object", "select-object", "sort-object", "measure-object", "select-string", "out-null", "out-string", "out-file", "format-table", "format-list", "write-output", "write-host", "get-content", "set-content", "set-location", "push-location", "pop-location", "test-path", "get-childitem", "join-path", "split-path", "start-sleep", "convertfrom-json", "convertto-json"]);
  // The programs a command runs. A heredoc's or here-string's body and quoted strings are what it feeds, not what it
  // runs (a body still streaming in has no end yet: it runs to the command's end).
  function programsIn(cmd) {
    const run = String(cmd ?? "").replace(/<<-?\s*(["']?)(\w+)\1[^\n]*\n[\s\S]*?(?:\n\s*\2[ \t]*\r?(?=\n|$)|$)/g, " ")
      .replace(/@(["'])\r?\n[\s\S]*?(?:\r?\n\1@|$)/g, " ").replace(/"(?:[^"\\]|\\.)*(?:"|$)|'[^']*(?:'|$)/g, '""');
    const out = [];
    for (const seg of run.split(/&&|\|\||;|\||\n/)) {
      const words = seg.trim().replace(/^(\w+=\S*\s+)+/, "").replace(/^&\s*/, "").split(/\s+/);
      const w = words[0]?.replace(/^.*[\\/]/, "").replace(/\.exe$/i, "");
      // A program's name: no assignment after it (p = …), no __ (a setting's key), two letters or more.
      if (w && w.length > 1 && /^[a-z][\w.-]*$/i.test(w) && !w.includes("__") && words[1] !== "=" && !SHELL_NOISE.has(w.toLowerCase())) out.push(w);
    }
    return [...new Set(out)];
  }

  function mount({ host, post, items, cwd, code, askAbout, name = () => "The assistant" }) {
    host.innerHTML = `
      <div class="sm-main">
        <div class="sm-head"><div class="sm-modes" role="radiogroup" aria-label="Map mode"><button type="button" data-sm-mode="live" role="radio">Live</button><button type="button" data-sm-mode="review" role="radio">Review</button></div><span class="sm-note"></span><button type="button" class="sm-btn quiet sm-redraw" data-sm-redraw title="Draw this round's map again from nothing">Redraw</button></div>
        <div class="sm-canvas" role="group" aria-label="The session's areas"><svg class="sm-edges" aria-hidden="true"></svg><div class="sm-boxes"></div></div>
        <div class="sm-hints"></div>
        <div class="sm-flow" hidden></div>
      </div>
      <aside class="sm-side" aria-label="Details"></aside>
      <div class="sm-ov" hidden></div>`;
    const $ = (s) => host.querySelector(s);
    const canvas = $(".sm-canvas"), edgesEl = $(".sm-edges"), boxesEl = $(".sm-boxes"), side = $(".sm-side"), ov = $(".sm-ov"), noteEl = $(".sm-note"), hintsEl = $(".sm-hints"), flowEl = $(".sm-flow");

    let key = null, shown = false, map = null, pending = false, error = null, timer = 0, reqN = 0, want = {};
    let range = null;          // { from, to, live }: the viewer's round(s)
    let mode = null, chosen = null; // live | review; chosen: the reader's pick, until the round changes
    let review = null, reviewOf = null, area = null, open = null, asked = new Set(), onItemFrame = 0;
    let flowStep = null, flowTouch = null, tickTimer = 0; // the flow's step shown, the target lit ("Where:api/"), its clock
    let followFlow = true; // the next draw of the flow goes to its end (a round just shown)
    const ask = (type, extra = {}) => { const req = ++reqN; want[type] = req; post({ type, req, ...extra }); };
    const relOf = (p) => { const s = norm(p), c = norm(cwd?.() ?? "").replace(/\/+$/, ""); return c && s.toLowerCase().startsWith(`${c.toLowerCase()}/`) ? s.slice(c.length + 1) : s.replace(/^\.\//, ""); };
    // The area of a path: the one whose pattern takes it; a folder (a search's) the one with files under it.
    function nodeOf(file) {
      if (!map || !file) return null;
      const r = relOf(file), dir = `${r.replace(/\/+$/, "").toLowerCase()}/`;
      for (const n of map.nodes) if (n.files.some((f) => matches(f, r))) return n.id;
      for (const n of map.nodes) if (n.files.some((f) => norm(f).toLowerCase().startsWith(dir))) return n.id;
      return null;
    }
    const fileOf = (it) => it?.input?.file_path ?? it?.input?.notebook_path ?? null;
    // What a step touches: its file, a search's folder, or the paths a command names (a session that edits by script
    // names its files only there).
    const PATH_IN = /(?:[A-Za-z]:)?[\w.\-\/\\]*[\w-]\.(?:[cm]?[jt]sx?|json|css|scss|html?|md|cs|csproj|py|go|rs|java|kt|ya?ml|toml|sql|sh|ps1|xml|tf|bicep)\b/g;
    function pathsOf(it) {
      const f = fileOf(it);
      if (f) return [f];
      // A path behind a variable ($S/x.py) says nothing about where it is.
      if (it.name === "Bash" || it.name === "PowerShell") { const c = String(it.input?.command ?? ""); return [...new Set([...c.matchAll(PATH_IN)].filter((m) => !/[$%{]/.test(c[m.index - 1] ?? "")).map((m) => m[0]))]; }
      return it.input?.path ? [it.input.path] : [];
    }
    const kindOf = (it) => (EDITS.has(it.name) ? "edit" : READS.has(it.name) ? "read" : it.name === "Bash" || it.name === "PowerShell" ? "run" : null);
    // The items of the viewer's round(s): from its first round's prompt to the next round's (live: to now).
    function roundItems() {
      const all = items();
      let i0 = 0, i1 = all.length;
      if (range?.start) { const k = all.findIndex((x) => x.id === range.start); if (k >= 0) i0 = k; }
      if (range?.end) { const k = all.findIndex((x) => x.id === range.end); if (k >= 0) i1 = k; }
      return all.slice(i0, i1);
    }

    // ── the map's polling: its lease on the server's keeping it up ──
    // The map of the round(s) the viewer shows (one map per round, assistant/sessionMap.js); none before the rounds came.
    const askMap = () => { if (shown && key && range) ask("sessionMap", { from: range.from, to: range.to }); };
    function poll(ms) {
      clearTimeout(timer);
      timer = setTimeout(() => { if (mode !== "review") return; if (shown && key && !document.hidden) askMap(); else if (shown) poll(HEARTBEAT_MS); }, ms);
    }
    document.addEventListener("visibilitychange", () => { if (shown && !document.hidden && mode === "review") askMap(); });

    // The areas the round's steps touched (a read, an edit, a command naming a file): the review's "read only" for an area
    // with no change.
    const touchedAreas = () => new Set(roundItems().filter((it) => it.kind === "tool" && kindOf(it)).flatMap((it) => pathsOf(it).map(nodeOf)).filter(Boolean));

    // ── review: an area's intents, its state ──
    const intentsIn = (id) => (review?.intents ?? []).filter((i) => i.files.some((f) => nodeOf(f.file ?? f.path) === id));
    function areaState(id) {
      const its = intentsIn(id);
      if (!its.length) return touchedAreas().has(id) ? "read" : "quiet";
      const open = its.filter((i) => !i.approved);
      return !open.length ? "understood" : open.some((i) => i.attention) ? "attention" : "changed";
    }

    // ── live: the round as a flow (its phases: phasesOf above) ──
    const firstLine = (t) => String(t ?? "").split("\n")[0].trim();
    const TAG = { Bash: "bash", PowerShell: "pwsh", Read: "read", Edit: "edit", MultiEdit: "edit", Write: "write", NotebookEdit: "edit", Grep: "grep", Glob: "glob", LS: "ls", WebFetch: "web", WebSearch: "web", Task: "agent", Agent: "agent", TodoWrite: "plan" };
    const tagOf = (it) => TAG[it.name] ?? (it.name === "mcp__kepler-view__pageShot" ? "shot" : it.name.startsWith("mcp__") ? it.name.split("__")[1].replace(/^kepler-/, "") : it.name.toLowerCase());
    const labelOf = (it) => {
      const i = it.input ?? {};
      return clip(i.description || (fileOf(it) && relOf(fileOf(it))) || (i.pattern && `"${i.pattern}"${i.path ? ` in ${relOf(i.path)}` : ""}`) || firstLine(i.command) || i.url || i.query || i.prompt || String(it.name).replace(/^mcp__.+?__/, ""), 160);
    };
    const CHECK = /\b(npm (test|t|run (test|build|typecheck|lint|check))\b|node\b[^|&;\n]*\s--(test|check)\b|npx (tsc|vitest|jest|playwright|eslint)|dotnet (build|test)|pytest|vitest|jest|cargo (build|test)|go (build|test)|gradlew|mvn (test|verify)|terraform (validate|plan))/i;
    // A step's last lines: a running command's live tail (the host reads it while it runs), else its result.
    const outOf = (it, n) => {
      const t = it.state === "running" ? it.task?.live?.tail ?? "" : it.result ?? "";
      return String(t).replace(/\s+$/, "").split("\n").slice(-n).join("\n");
    };
    // What a step touches, by kind: where (a folder it cd's into — a repo —, a file's folder), tools (the programs a
    // command runs), services (an MCP server, a web host).
    const baseOf = (p) => norm(p).replace(/\/+$/, "").split("/").pop();
    // Where a path is, by the session's top folders (a repo, in a folder of repos): one name for all that is under it.
    // Outside the session's folder: the name of its folder.
    function whereOf(p, isDir) {
      const r = relOf(p), parts = r.replace(/\/+$/, "").split("/").filter(Boolean);
      if (/^([a-z]:|\/|~)/i.test(r)) return `${(isDir ? parts : parts.slice(0, -1)).at(-1) ?? baseOf(r)}/`;
      return parts.length > (isDir ? 0 : 1) ? `${parts[0]}/` : `${baseOf(cwd?.() ?? "") || "."}/`;
    }
    // A command's path against the folder it cd'd into (Git Bash's /c/… is c:/…); null: a folder it cannot know.
    const posix = (p) => norm(p).replace(/^\/([a-z])(?=\/|$)/i, "$1:");
    function joinPath(dir, p) {
      const q = posix(p);
      if (dir === undefined || /^([a-z]:|\/|~)/i.test(q)) return q;
      if (dir === null) return null;
      const out = [];
      for (const x of `${dir}/${q}`.split("/")) { if (x === "..") out.pop(); else if (x && x !== ".") out.push(x); }
      return `${dir.startsWith("/") ? "/" : ""}${out.join("/")}`;
    }
    // What a step touches, and the folder its shell is left in (a cd in a subshell stays there). dir0: the folder the
    // step starts in — the session's (undefined), or one it cannot know (null).
    function touchesOf(it, dir0) {
      const out = [], cmd = String(it.input?.command ?? "");
      let dir = dir0, left = dir0;
      for (const seg of cmd.split(/&&|\|\||;|\n/)) {
        const cd = seg.match(/^\s*(\(?)\s*(?:cd|Set-Location|Push-Location)\s+(?:-(?:Literal)?Path\s+)?(["']?)([^"'&;|]+?)\2\s*\)?\s*$/i);
        if (cd) {
          const to = cd[3].trim();
          dir = /[$%]/.test(to) || to === "-" ? null : joinPath(dir, to);
          if (!cd[1]) left = dir;
          if (dir) out.push(["Where", whereOf(dir, true)]);
          continue;
        }
        for (const m of seg.matchAll(/\bgit\s+-C\s+(["']?)([^\s"']+)\1/g)) { const d = joinPath(dir, m[2]); if (d && !/[$%]/.test(m[2])) out.push(["Where", whereOf(d, true)]); }
        // A path behind a variable ($S/x.py) says nothing about where it is.
        for (const m of seg.matchAll(PATH_IN)) if (!/[$%{]/.test(seg[m.index - 1] ?? "")) { const p = joinPath(dir, m[0]); if (p) out.push(["Where", whereOf(p, false)]); }
      }
      for (const w of programsIn(cmd)) out.push(["Tools", w]);
      if (!cmd) { const f = fileOf(it); for (const p of pathsOf(it)) out.push(["Where", whereOf(p, !f)]); }
      if (it.name.startsWith("mcp__")) out.push(["Services", it.name.split("__")[1]]);
      if (it.input?.url) { try { out.push(["Services", new URL(it.input.url).host]); } catch { /* not a URL */ } }
      const seen = new Set();
      return { touches: out.filter(([g, n]) => { const k = `${g}:${n}`; if (seen.has(k)) return false; seen.add(k); return true; }), dir: left };
    }
    // The round's steps' touches, in their order: a shell step starts in the folder the one before left that shell in
    // (Claude Code keeps it between calls; "Shell cwd was reset to …" in a result says where it went back to).
    let touchCache = new Map();
    function touchAll(list) {
      touchCache = new Map();
      const dirs = {};
      for (const it of list) {
        if (it.kind !== "tool") continue;
        const r = touchesOf(it, dirs[it.name]);
        touchCache.set(it.id, r.touches);
        if (it.name === "Bash" || it.name === "PowerShell") dirs[it.name] = r.dir;
        const reset = String(it.result ?? "").match(/Shell cwd was reset to (.+)/);
        if (reset) dirs[it.name] = posix(reset[1].trim());
      }
    }
    const touchesFor = (it) => touchCache.get(it.id) ?? touchesOf(it).touches;
    const mmss = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`; };
    // Keeps the flow's elements from one draw to the next — a card's glow and a spinner run on, a running step's output
    // grows in place —: children by key, each set only where its markup changed; kids: its own children, the same way.
    function patch(box, list) {
      const keep = new Set(list.map((x) => x.k));
      for (const el of [...box.children]) if (!keep.has(el.dataset.k)) el.remove();
      const old = new Map([...box.children].map((el) => [el.dataset.k, el]));
      list.forEach((x, i) => {
        let el = old.get(x.k);
        if (!el) { el = document.createElement(x.tag ?? "div"); el.dataset.k = x.k; }
        if (el.className !== x.cls) el.className = x.cls;
        for (const [n, v] of Object.entries(x.attrs ?? {})) if (el.getAttribute(n) !== v) el.setAttribute(n, v);
        if (x.kids) patch(el, x.kids);
        else if (el._html !== x.html) { el.innerHTML = x.html; el._html = x.html; }
        if (box.children[i] !== el) box.insertBefore(el, box.children[i] ?? null);
      });
    }
    // The clocks that run (a running step, the phase at work): filled every second without touching the rest.
    const clocks = () => { const now = Date.now(); for (const el of flowEl.querySelectorAll("[data-sm-since]")) el.textContent = mmss(now - Number(el.dataset.smSince)); };
    const sinceOf = (it) => Date.parse(it.at ?? "") || Date.now();
    function stepRow(it, showOut) {
      const running = it.state === "running" || it.state === "composing", bad = it.state === "error" || it.state === "stopped";
      const check = CHECK.test(String(it.input?.command ?? "")), lit = !flowTouch || touchesFor(it).some(([g, n]) => `${g}:${n}` === flowTouch);
      const out = showOut ? outOf(it, 6) : "";
      const mark = running ? `<span class="sm-spin"></span>` : bad ? `<b class="bad">✕</b>` : `<b class="${check ? "ok" : ""}">✓</b>`;
      return { k: `s:${it.id}`, cls: `sm-srow${running ? " run" : ""}${flowStep === it.id ? " sel" : ""}${lit ? "" : " dim"}`, kids: [
        { k: "b", tag: "button", cls: "sm-sbtn", attrs: { type: "button", "data-sm-step": String(it.id) },
          html: `<span class="sm-smark">${mark}</span><code class="sm-tag t-${esc(tagOf(it))}">${esc(tagOf(it))}</code><span class="sm-slabel">${esc(labelOf(it))}</span><span class="sm-took">${running ? `<span data-sm-since="${sinceOf(it)}"></span>` : ""}</span>` },
        ...(out || running ? [{ k: "o", tag: "pre", cls: "sm-out", html: `${esc(out)}${running ? `<span class="sm-caret">▍</span>` : ""}` }] : []),
      ] };
    }
    // A thought in the phase at work: its first sentence; the one it thinks now (nothing after it yet) with its last words.
    const thoughtHead = (t) => clip(unlabel(sentencesOf(t.text)[0] ?? "") || "Thinking…", 160);
    // A thought's words after its heading (a summary often opens with one), their last n characters.
    function thoughtTail(t, n) {
      const ls = linesOf(t.text), c = (ls.length > 1 && ls[0].text.length < 80 && !/[.!?]$/.test(ls[0].text) ? ls.slice(1) : ls).map((l) => l.text).join(" ");
      return c.length > n ? `…${c.slice(-n)}` : c;
    }
    // title: the phase's — a thought that opened it is not named twice.
    function thoughtRow(t, now, title) {
      const head = thoughtHead(t), label = now && t.streaming ? "Thinking…" : head === title ? clip(sentencesOf(thoughtTail(t, 1e6))[0] ?? "", 160) || "Thought" : head;
      return { k: `t:${t.id}`, cls: `sm-srow sm-thought${now ? " run" : ""}${flowStep === t.id ? " sel" : ""}${flowTouch ? " dim" : ""}`, kids: [
        { k: "b", tag: "button", cls: "sm-sbtn", attrs: { type: "button", "data-sm-step": String(t.id) },
          html: `<span class="sm-smark">${now && t.streaming ? `<span class="sm-spin"></span>` : `<b>◇</b>`}</span><code class="sm-tag t-thought">thought</code><span class="sm-slabel">${esc(label)}</span><span class="sm-took"></span>` },
        ...(now ? [{ k: "o", cls: "sm-think", html: `${esc(thoughtTail(t, 420))}${t.streaming ? `<span class="sm-caret">▍</span>` : ""}` }] : []),
      ] };
    }
    function chipsOf(seq) {
      return seq.slice(0, 14).map((s) => {
        if (s.kind === "thinking") return `<button type="button" class="sm-chip2 thought${flowStep === s.id ? " sel" : ""}${flowTouch ? " dim" : ""}" data-sm-step="${esc(s.id)}" title="${esc(thoughtHead(s))}"><code class="t-thought">thought</code><span>${esc(thoughtHead(s))}</span></button>`;
        const lit = !flowTouch || touchesFor(s).some(([g, n]) => `${g}:${n}` === flowTouch);
        return `<button type="button" class="sm-chip2${s.state === "error" ? " bad" : s.state === "running" ? " run" : ""}${flowStep === s.id ? " sel" : ""}${lit ? "" : " dim"}" data-sm-step="${esc(s.id)}" title="${esc(labelOf(s))}"><code class="t-${esc(tagOf(s))}">${esc(tagOf(s))}</code><span>${esc(labelOf(s))}</span></button>`;
      }).join("") + (seq.length > 14 ? `<span class="sm-more">+${seq.length - 14}</span>` : "");
    }
    // The answer as it wrote it: its first lines, list items as such; the rest in the chat.
    function answerHtml(a) {
      const lines = linesOf(a.text), shown = lines.slice(0, 6);
      return `<i class="sm-pdot done"></i><div class="sm-pcard sm-answer">${shown.map((l) => `<div class="sm-aline${l.li ? " li" : ""}">${esc(clip(l.text, 260))}</div>`).join("")}${lines.length > shown.length ? `<button type="button" class="sm-btn quiet" data-jump="${esc(a.id)}">${lines.length - shown.length} more line${lines.length - shown.length === 1 ? "" : "s"} in the chat</button>` : ""}</div>`;
    }
    function drawFlow() {
      const list = roundItems(), { phases, answer, at0 } = phasesOf(list, labelOf), now = Date.now();
      const live = !!range?.live, last = phases.length - 1;
      touchAll(list);
      // Live, the flow follows its end — unless the owner scrolled up to read.
      const main = flowEl.parentElement, atEnd = main.scrollHeight - main.scrollTop - main.clientHeight < 80;
      if (!phases.length) { patch(flowEl, [{ k: "empty", cls: "sm-empty", html: "Nothing in this round yet." }]); return; }
      patch(flowEl, [...phases.map((p, j) => {
        const active = live && j === last && !answer, closed = j < last || !live || !!answer;
        const steps = p.steps, shown = active ? p.seq.slice(-12) : p.seq, more = p.seq.length - shown.length;
        const end = j < last ? phases[j + 1].at : answer ? Date.parse(answer.at ?? "") || now : now;
        // What the phase does now: its running step, or the last of its thoughts and steps.
        const latest = p.seq.at(-1), runningStep = active ? steps.findLast((s) => s.state === "running" || s.state === "composing") ?? (latest?.kind === "tool" ? latest : null) : null;
        // A phase opened by words of one sentence has them as its title already.
        const plan = p.plan && (active || !steps.length) && !p.plan.startsWith(p.title.replace(/…$/, "")) ? p.plan : "";
        const body = active ? [...(more > 0 ? [{ k: "m", cls: "sm-more", html: `+ ${more} earlier` }] : []),
          ...shown.map((s) => (s.kind === "thinking" ? thoughtRow(s, s === latest, p.title) : stepRow(s, s === runningStep || flowStep === s.id)))]
          : p.seq.length ? [{ k: "chips", cls: "sm-chips2", html: chipsOf(p.seq) }] : [];
        return { k: `p${j}`, cls: `sm-phase${active ? " active" : ""}`, kids: [
          { k: "d", tag: "i", cls: `sm-pdot${active ? " on" : closed ? " done" : ""}`, html: "" },
          { k: "c", cls: "sm-pcard", kids: [
            { k: "h", cls: "sm-ph", html: `<span class="sm-when">${mmss(p.at - at0)}</span><b class="sm-ptitle">${esc(p.title)}</b><span class="sm-pmeta">${steps.length} step${steps.length === 1 ? "" : "s"} · ${active ? `<span data-sm-since="${p.at}"></span>` : mmss(end - p.at)}</span>` },
            ...(plan ? [{ k: "p", cls: "sm-plan", html: esc(plan) }] : []),
            ...body,
            ...(closed && p.outcome ? [{ k: "o", cls: "sm-outcome", html: `<b>✓</b><span>${esc(p.outcome)}</span>` }] : []),
          ] },
        ] };
      }), ...(answer ? [{ k: "ans", cls: "sm-phase", html: answerHtml(answer) }] : [])]);
      clocks();
      if (live && (followFlow || atEnd)) main.scrollTop = main.scrollHeight;
      followFlow = false;
    }
    function drawLiveSide() {
      const all = roundItems(), list = all.filter((it) => it.kind === "tool"), counts = new Map();
      touchAll(all);
      const running = list.findLast((s) => s.state === "running" || s.state === "composing");
      const nowTouch = new Set(running ? touchesFor(running).map(([g, n]) => `${g}:${n}`) : []);
      for (const it of list) for (const [g, n] of touchesFor(it)) { const k = `${g}:${n}`; counts.set(k, { g, n, c: (counts.get(k)?.c ?? 0) + 1 }); }
      const groups = ["Where", "Tools", "Services"].map((g) => [g, [...counts.values()].filter((x) => x.g === g).sort((a, b) => b.c - a.c).slice(0, 14)]).filter(([, xs]) => xs.length);
      const st = flowStep && all.find((x) => x.id === flowStep);
      const detail = !st ? `<b class="sm-t">A step</b><span class="sm-about">Click a step or a thought: what it did or thought, and where it is in the chat.</span>`
        : st.kind === "thinking" ? `<b class="sm-t">The thought</b><div class="sm-thoughtfull">${esc(st.text ?? "")}</div><button type="button" class="sm-btn" data-jump="${esc(st.id)}">Show in the chat</button>`
        : `<b class="sm-t">The step</b><span class="sm-about">${esc(labelOf(st))}</span><span class="sm-files">${esc(tagOf(st))}${st.state === "error" ? " · failed" : ""}${st.input?.command ? ` · ${esc(clip(firstLine(st.input.command), 200))}` : ""}</span>${outOf(st, 24) ? `<pre class="sm-out">${esc(outOf(st, 24))}</pre>` : ""}<button type="button" class="sm-btn" data-jump="${esc(st.id)}">Show in the chat</button>`;
      side.innerHTML = `<div class="sm-card"><div class="sm-lh"><b class="sm-t">What it touches</b>${flowTouch ? `<button type="button" class="sm-btn" data-sm-clear>Show all</button>` : ""}</div>
          <span class="sm-about">From the commands and files themselves. A click lights the steps that touched it.</span>
          ${groups.length ? groups.map(([g, xs]) => `<span class="sm-gname">${g.toUpperCase()}</span><div class="sm-touches">${xs.map((x) => { const k = `${x.g}:${x.n}`; return `<button type="button" class="sm-touch${flowTouch === k ? " on" : nowTouch.has(k) ? " now" : ""}" data-sm-touch="${esc(k)}"><span>${esc(x.n)}</span><code>×${x.c}</code></button>`; }).join("")}</div>`).join("") : `<span class="sm-about">Nothing yet.</span>`}</div>
        <div class="sm-card">${detail}</div>`;
    }

    // ── drawing ──
    function draw() {
      if (!shown) return;
      host.querySelectorAll("[data-sm-mode]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.smMode === mode)));
      const live = mode === "live";
      canvas.hidden = live; hintsEl.hidden = live; flowEl.hidden = !live; $(".sm-redraw").hidden = live;
      noteEl.textContent = live ? (range?.live ? "Live · the round as it happens, in the session's own words and steps" : "The round's flow, in the session's own words and steps")
        : error && !map ? `The map was not drawn: ${error}` : !map ? (pending ? `${name()} draws the map of this round…` : "No map yet: it is drawn once the round has worked on files.")
        : review ? "Review · areas by what they need from you; a click shows their changes" : "Review · reading the round's changes…";
      if (live) { drawFlow(); drawLiveSide(); } else { drawMap(); drawSide(); }
      if (open) drawOverlay();
    }
    function drawMap() {
      if (!map) { boxesEl.innerHTML = ""; edgesEl.innerHTML = ""; canvas.style.height = "120px"; hintsEl.innerHTML = ""; return; }
      // The columns in use share the width: a map of three columns gets wider boxes than the grid's four would give.
      const cols = Math.max(...map.nodes.map((n) => n.col)) + 1;
      const W = Math.max(420, canvas.clientWidth || 860), cellW = (W - PAD * 2) / cols, boxW = Math.min(230, cellW - 28);
      const rows = Math.max(...map.nodes.map((n) => n.row)) + 1;
      canvas.style.height = `${PAD * 2 + (rows - 1) * ROW_H + BOX_H}px`;
      const pos = new Map(map.nodes.map((n) => [n.id, { x: PAD + n.col * cellW + (cellW - boxW) / 2, y: PAD + n.row * ROW_H, w: boxW, h: BOX_H }]));
      boxesEl.innerHTML = map.nodes.map((n) => {
        const p = pos.get(n.id);
        const st = areaState(n.id), its = intentsIn(n.id), adds = its.reduce((s, i) => s + i.files.filter((f) => nodeOf(f.file ?? f.path) === n.id).reduce((m, f) => m + f.adds, 0), 0), dels = its.reduce((s, i) => s + i.files.filter((f) => nodeOf(f.file ?? f.path) === n.id).reduce((m, f) => m + f.dels, 0), 0);
        let cls = ` r-${st}`;
        const sub = st === "quiet" ? "untouched this round" : st === "read" ? "read only" : `+${adds} −${dels} · ${st === "attention" ? "needs a look" : st === "understood" ? "understood" : `${its.length} intent${its.length > 1 ? "s" : ""}`}`;
        if (area === n.id) cls += " sel";
        return `<button type="button" class="sm-box${cls}" data-node="${esc(n.id)}" style="left:${p.x}px;top:${p.y}px;width:${p.w}px;height:${p.h}px" title="${esc([n.about, ...n.files].filter(Boolean).join("\n"))}"><b>${esc(n.name)}</b><span>${esc(sub)}</span></button>`;
      }).join("");
      // The arrows: out of the side facing the other box, a soft curve.
      edgesEl.setAttribute("viewBox", `0 0 ${W} ${canvas.clientHeight || 400}`);
      edgesEl.innerHTML = `<defs><marker id="sm-head" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L8 4 L0 8 z" fill="currentColor"/></marker></defs>` + map.edges.map((e) => {
        const a = pos.get(e.from), b = pos.get(e.to);
        if (!a || !b) return "";
        let x1, y1, x2, y2, d, label = "";
        const words = e.label ? esc(e.label) : "", wide = String(e.label ?? "").length * 6 + 14; // about 6 px a character at 10 px
        if (Math.abs(a.x - b.x) < 4) { // one column: bottom to top, its words beside it
          const down = b.y > a.y; x1 = x2 = a.x + a.w / 2; y1 = down ? a.y + a.h : a.y; y2 = down ? b.y - 2 : b.y + b.h + 2;
          d = `M${x1} ${y1} L${x2} ${y2}`;
          if (words) label = `<text class="sm-elabel" x="${x1 + 8}" y="${(y1 + y2) / 2 + 3}">${words}</text>`;
        } else {
          const right = b.x > a.x; x1 = right ? a.x + a.w : a.x; y1 = a.y + a.h / 2; x2 = right ? b.x - 2 : b.x + b.w + 2; y2 = b.y + b.h / 2;
          const mx = (x1 + x2) / 2; d = `M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`;
          // Its words over the middle where the gap holds them; else in its title only.
          if (words && Math.abs(x2 - x1) >= wide) label = `<text class="sm-elabel" x="${mx}" y="${(y1 + y2) / 2 - 6}" text-anchor="middle">${words}</text>`;
        }
        return `<path class="sm-edge" d="${d}" marker-end="url(#sm-head)">${words ? `<title>${words}</title>` : ""}</path>${label}`;
      }).join("");
      // What usually changes with the round's files and was not touched (the atlas), in review.
      const hints = mode === "review" ? (review?.hints ?? []).slice(0, 6) : [];
      hintsEl.innerHTML = hints.length ? `<span class="sm-hl">Usually changes with them, untouched:</span>${hints.map((h) => `<span class="sm-hint" title="${esc(`With ${h.with ?? "its files"} in ${Math.round((h.share ?? 0) * 100)} % of their changes`)}">${esc(h.path)}</span>`).join("")}` : "";
    }

    function drawSide() {
      if (mode === "live") { drawLiveSide(); return; }
      if (!review) { side.innerHTML = `<div class="sm-card"><span class="sm-about">${error ? esc(error) : "Reading the round's changes…"}</span></div>`; return; }
      const all = review.intents, list = area ? intentsIn(area) : all, okN = all.filter((i) => i.approved).length;
      const adds = all.reduce((s, i) => s + i.adds, 0), dels = all.reduce((s, i) => s + i.dels, 0), files = new Set(all.flatMap((i) => i.files.map((f) => f.path))).size;
      const fails = review.checks.filter((c) => !c.ok).length, passes = review.checks.filter((c) => c.ok).length;
      const areaName = area && map?.nodes.find((x) => x.id === area)?.name;
      side.innerHTML = `<div class="sm-card">
          <b class="sm-t">${range && range.from !== range.to ? `Rounds ${range.from}–${range.to}` : `Round ${range?.to ?? ""}`} at a glance</b>
          <span class="sm-about">${all.length} intent${all.length === 1 ? "" : "s"} · ${files} file${files === 1 ? "" : "s"} · +${adds} −${dels}${all.some((i) => i.by === "other") ? " · changes without a reason given" : ""}</span>
          <span class="sm-about">${review.checks.length ? `Checks: ${passes} passed${fails ? `, ${fails} failed` : ""}` : "No check ran"}${review.shots.length ? ` · ${review.shots.length} picture${review.shots.length === 1 ? "" : "s"} of pages` : ""}</span>
          <div class="sm-prog" title="Optional: what you marked understood"><i style="width:${all.length ? Math.round((okN / all.length) * 100) : 0}%"></i></div><span class="sm-about">understood ${okN} of ${all.length}${okN === all.length && all.length ? " · the round is reviewed" : ""}</span>
        </div>
        <div class="sm-card sm-list"><div class="sm-lh"><b class="sm-t">${areaName ? `In ${esc(areaName)}` : "Changes, what needs a look first"}</b>${area ? `<button type="button" class="sm-btn" data-sm-all>Show all</button>` : ""}</div>
          ${list.length ? list.map((i) => intentCard(i)).join("") : `<span class="sm-about">Nothing changed here in this round.</span>`}</div>`;
    }
    const saysMore = (i) => !!i.why && i.why.replace(/[:：]\s*$/, "").trim() !== i.title;
    function intentCard(i) {
      // No step of its own (a command's change, a sub-agent's): when it changed is not known, only how the round ended.
      const ev = !i.steps.length ? (i.evidence?.check ? `the round's last check: ${i.evidence.check.ok ? "green" : "red"} (${i.evidence.check.command})` : "no check in this round")
        : i.evidence?.check ? `${i.evidence.failedFirst ? "red, then " : ""}${i.evidence.check.ok ? "green" : "red"} after it: ${i.evidence.check.command}` : "no check after it";
      return `<div class="sm-intent${i.attention && !i.approved ? " sm-att" : ""}${i.approved ? " sm-done" : ""}">
        <div class="sm-chips"><span class="sm-kind">${esc(KIND[i.kind] ?? i.kind)}</span>${i.flags.filter((f) => f.attention).map((f) => `<span class="${i.attention ? "sm-flag" : "sm-kind"}">${esc(f.text)}</span>`).join("")}${i.approved ? `<span class="sm-okc">understood</span>` : ""}</div>
        <b class="sm-it">${esc(i.title)}</b>${saysMore(i) ? `<span class="sm-why">${esc(i.why)}</span>` : ""}
        <span class="sm-files">${i.files.slice(0, 4).map((f) => `${esc(f.path)} +${f.adds} −${f.dels}`).join(" · ")}${i.files.length > 4 ? ` · +${i.files.length - 4} more` : ""}</span>
        <span class="sm-ev">${esc(i.mechanical ? `${i.mechanical}: no review needed` : ev)}</span>
        <div class="sm-acts"><button type="button" class="sm-btn pri" data-sm-open="${esc(i.id)}">Show changes</button><button type="button" class="sm-btn" data-sm-ok="${esc(i.id)}" aria-pressed="${i.approved}">${i.approved ? "Understood ✓" : "Mark as understood"}</button></div>
      </div>`;
    }

    // ── the overlay: one intent's hunks ──
    function drawOverlay() {
      const all = review?.intents ?? [], at = all.findIndex((i) => i.id === open), i = all[at];
      if (!i) { closeOverlay(); return; }
      ov.hidden = false;
      const ev = !i.steps.length ? (i.evidence?.check ? `The round's last check: ${i.evidence.check.ok ? "green" : "red"} — ${i.evidence.check.command}` : "No check in this round")
        : i.evidence?.check ? `${i.evidence.failedFirst ? "Red, then " : ""}${i.evidence.check.ok ? "green" : "red"} after it — ${i.evidence.check.command}` : "No check ran after it";
      ov.innerHTML = `<div class="sm-sheet" role="dialog" aria-modal="true" aria-label="${esc(i.title)}" tabindex="-1">
        <div class="sm-oh"><div><div class="sm-chips"><span class="sm-kind">${esc(KIND[i.kind] ?? i.kind)}</span>${i.flags.map((f) => `<span class="${f.attention && i.attention ? "sm-flag" : "sm-kind"}">${esc(f.text)}</span>`).join("")}<span class="sm-pos">${at + 1} of ${all.length}</span></div><h2>${esc(i.title)}</h2></div><button type="button" class="sm-x" data-sm-close aria-label="Close (Esc)">×</button></div>
        ${saysMore(i) ? `<div class="sm-whyb"><span>WHY · THE SESSION'S OWN WORDS BEFORE THE EDIT</span><p>${esc(i.why)}</p></div>` : i.by === "other" ? `<div class="sm-whyb"><span>NO REASON GIVEN</span><p>No edit of the session made these changes: a command it ran, or someone outside it. Ask the session about them if they matter.</p></div>` : ""}
        <span class="sm-ev">${esc(i.mechanical ? `${i.mechanical}: no review needed` : ev)}</span>
        ${i.files.map((f, k) => `<div class="sm-ofile"><div class="sm-ofh"><code>${esc(f.path)}</code><span>+${f.adds} −${f.dels}</span></div><div class="sm-ocode dx-code" data-sm-code="${k}"><div class="dx-wait">Loading the changes…</div></div></div>`).join("")}
        ${asked.has(i.id) ? `<div class="sm-asked">Asked ${esc(name())} in the ✦ pane: the answer comes there.</div>` : ""}
        <div class="sm-of"><button type="button" class="sm-btn" data-sm-ask>Ask why</button>${i.approved ? `<button type="button" class="sm-btn quiet" data-sm-ok="${esc(i.id)}">Understood · undo</button>` : ""}<span class="sm-sp"></span>
          <button type="button" class="sm-btn" data-sm-go="-1">Previous</button><button type="button" class="sm-btn" data-sm-go="1">${i.approved ? "Next" : "Skip"}</button>
          <button type="button" class="sm-btn ok" data-sm-next>${i.approved ? "Next ›" : "Understood, next ›"}</button></div>
      </div>`;
      // Each file's hunks of this intent, drawn by the viewer (only its steps' hunks; a file it has none in: all of it).
      i.files.forEach((f, k) => {
        const box = ov.querySelector(`[data-sm-code="${k}"]`);
        code(f.file, i.steps, box).catch((e) => { box.innerHTML = `<div class="dx-wait err">${esc(e.message)}</div>`; });
      });
      ov.querySelector(".sm-sheet").focus({ preventScroll: true });
    }
    function closeOverlay() { if (!open && ov.hidden) return false; open = null; ov.hidden = true; ov.innerHTML = ""; return true; }
    function go(d) {
      const all = review?.intents ?? [], at = all.findIndex((i) => i.id === open);
      if (all.length) { open = all[(at + d + all.length) % all.length].id; drawOverlay(); }
    }
    function setOk(id, ok) {
      const i = review?.intents.find((x) => x.id === id);
      if (!i || !range) return;
      i.approved = ok; // at once; the host keeps it with the round
      post({ type: "reviewOk", to: range.to, id, ok });
      drawMap(); drawSide();
    }
    // Understood, and on to the next one still open after it; none left, the overlay closes.
    function okNext() {
      const all = review?.intents ?? [], at = all.findIndex((i) => i.id === open), i = all[at];
      if (!i) return;
      if (i.approved) { go(1); return; }
      setOk(i.id, true);
      const next = [...all.slice(at + 1), ...all.slice(0, at)].find((x) => !x.approved);
      if (next) { open = next.id; drawOverlay(); } else closeOverlay();
    }

    host.addEventListener("click", (e) => {
      const t = e.target;
      const m = t.closest("[data-sm-mode]");
      if (m) { chosen = mode = m.dataset.smMode; if (mode === "review") { askMap(); loadReview(); } else followFlow = true; draw(); return; }
      const box = t.closest("[data-node]");
      if (box) { const id = box.dataset.node; area = area === id ? null : id; drawMap(); drawSide(); return; }
      const fs1 = t.closest("[data-sm-step]");
      if (fs1) { flowStep = flowStep === fs1.dataset.smStep ? null : fs1.dataset.smStep; drawFlow(); drawLiveSide(); return; }
      const ft = t.closest("[data-sm-touch]");
      if (ft) { flowTouch = flowTouch === ft.dataset.smTouch ? null : ft.dataset.smTouch; drawFlow(); drawLiveSide(); return; }
      if (t.closest("[data-sm-clear]")) { flowTouch = null; drawFlow(); drawLiveSide(); return; }
      if (t.closest("[data-sm-all]")) { area = null; drawMap(); drawSide(); return; }
      if (t.closest("[data-sm-redraw]")) {
        if (!range) return;
        const req = ++reqN; want.sessionMap = req;
        map = null; pending = true; error = null; draw();
        post({ type: "mapRedraw", req, from: range.from, to: range.to });
        return;
      }
      const o = t.closest("[data-sm-open]");
      if (o) { open = o.dataset.smOpen; drawOverlay(); return; }
      const ok = t.closest("[data-sm-ok]");
      if (ok) { const i = review?.intents.find((x) => x.id === ok.dataset.smOk); if (i) { setOk(i.id, !i.approved); if (open) drawOverlay(); } return; }
      if (t.closest("[data-sm-close]") || t === ov) { closeOverlay(); return; }
      const g = t.closest("[data-sm-go]");
      if (g) { go(Number(g.dataset.smGo)); return; }
      if (t.closest("[data-sm-next]")) { okNext(); return; }
      if (t.closest("[data-sm-ask]")) {
        const i = review?.intents.find((x) => x.id === open);
        if (!i) return;
        asked.add(i.id);
        askAbout(`Why did the session make this change, what does it change in behaviour, and is anything at risk? "${i.title}"`,
          [i.why && `The session's words: ${i.why}`, `Files: ${i.files.map((f) => `${f.path} +${f.adds} −${f.dels}`).join(", ")}`].filter(Boolean).join("\n"));
        drawOverlay();
      }
    });

    function loadReview() {
      if (!range || range.live || !key) return;
      const k = `${range.from}-${range.to}`;
      if (reviewOf === k && review) return;
      reviewOf = k; review = null;
      ask("roundReview", { from: range.from, to: range.to });
    }
    const autoMode = () => chosen ?? (range?.live ? "live" : "review");

    return {
      show() {
        if (shown) return;
        shown = true; mode = autoMode(); followFlow = true;
        if (mode === "review") { askMap(); loadReview(); }
        // The running clocks: once a second while the flow of a running round shows.
        tickTimer = setInterval(() => { if (shown && mode === "live" && range?.live && !document.hidden) clocks(); }, 1000);
        draw();
      },
      hide() { shown = false; clearTimeout(timer); clearInterval(tickTimer); closeOverlay(); },
      setKey(k) { if (k === key) return; key = k; map = null; review = null; reviewOf = null; range = null; area = null; flowStep = flowTouch = null; chosen = null; asked.clear(); closeOverlay(); if (shown && key) draw(); },
      // The viewer's round(s): another range drops the reader's pick of mode; a round that ended turns live into review.
      // start, end: the ids of its first round's prompt and of the next round's, where the chat has them.
      setRange(from, to, live, { start = null, end = null } = {}) {
        const changed = !range || range.from !== from || range.to !== to, ended = range && range.live && !live && !changed;
        range = { from, to, live: !!live, start, end };
        // Another round: its own map (the last one's would show the wrong areas).
        if (changed) { chosen = null; area = null; flowStep = flowTouch = null; map = null; pending = false; error = null; followFlow = true; closeOverlay(); }
        if (ended) reviewOf = null;
        mode = autoMode();
        if (changed && mode === "review") askMap();
        if (shown) { if (mode === "review") loadReview(); draw(); }
      },
      onMessage(m) {
        const d = m.data;
        if (!d || d.key !== key) return;
        if (m.type === "sessionMap" && m.req === want.sessionMap) {
          if (!range || d.from !== range.from || d.to !== range.to) return; // another round's, asked before it changed
          if (d.map) map = d.map;
          pending = !!d.pending; error = d.error ?? null;
          if (mode === "review") poll(pending ? PENDING_MS : HEARTBEAT_MS);
          draw();
        } else if (m.type === "roundReview" && m.req === want.roundReview) {
          if (d.error) { error = d.error; review = null; } else if (`${d.from}-${d.to}` === reviewOf) { review = d; error = null; }
          draw();
        } else if (m.type === "reviewOk" && d.error) { error = `Not kept: ${d.error}`; draw(); }
      },
      // A step came or changed: the glow follows (one frame for a burst).
      onItem() { if (shown && mode === "live" && !onItemFrame) onItemFrame = requestAnimationFrame(() => { onItemFrame = 0; drawFlow(); drawLiveSide(); }); },
      resized() { if (shown) drawMap(); },
      overlayOpen: () => !!open,
      closeOverlay,
      // Keys while the overlay shows: Enter understood and next, ← → through the intents. → whether it took the key.
      key(e) {
        if (!open) return false;
        if (e.key === "Enter") { if (e.target.closest?.("button")) return false; okNext(); return true; } // a focused button takes its own Enter
        if (e.key === "ArrowRight") { go(1); return true; }
        if (e.key === "ArrowLeft") { go(-1); return true; }
        if (e.key === "Escape") { closeOverlay(); return true; }
        return false;
      },
    };
  }
  globalThis.KeplerSessionMap = { mount, matches, sentencesOf, phasesOf, programsIn, linesOf };
})();
