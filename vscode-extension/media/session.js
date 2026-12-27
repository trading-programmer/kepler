// media/session.js — the chat of a session the server drives (assistant/orbitHost.js sessionBridge), in a session tab
// of its own or inside the orbit (media/orbit.js), which points it at the session it zooms into. Drawn from the items
// assistant/sessionHost.js streams; the host holds the stream and posts each event here, and what the owner does goes
// back as a message the host turns into an API call.
// A chat per root: a session tab's page (pane null), or a pane of the orbit (orbit.html .o-pane: 0, and on the cockpit's
// desk as many beside it as are docked). A pane's ids carry its number, so two chats on one page keep theirs one of a kind; what it posts says
// its pane, and it takes only the messages for its pane (the extension holds a bridge per pane).

// ── diagrams: a ```mermaid block in the model's text drawn as its diagram once the text is whole — the vendored library
// (media/vendor/mermaid, 3.6 MB) loaded beside this script on the first block, with this script's nonce (a session tab
// allows no other script). Drawn as an SVG picture — an <img> of a data: URL, so nothing of it runs or styles the page and
// the lightbox takes it as any picture —, its labels as SVG text (htmlLabels off), which an <img> shows. One that does
// not parse stays the code it is, the reason under it. Shared by every chat of the page: a source drawn once is drawn. ──
const MERMAID = { src: new URL("vendor/mermaid/mermaid.min.js", document.currentScript.src).href, nonce: document.currentScript.nonce };
const diagrams = { load: null, drawn: new Map(), n: 0 }; // drawn: theme + source → its Promise, once settled { src } | { error }
function loadMermaid() {
  diagrams.load ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = MERMAID.src;
    if (MERMAID.nonce) s.nonce = MERMAID.nonce;
    s.onload = () => (window.mermaid ? resolve(window.mermaid) : reject(new Error("the diagram library loaded without mermaid")));
    s.onerror = () => { diagrams.load = null; reject(new Error("the diagram library did not load")); };
    document.head.append(s);
  });
  return diagrams.load;
}
// The page's own colours decide the diagram's: light text, a dark page, the dark theme.
const diagramTheme = () => {
  const c = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(getComputedStyle(document.body).color);
  return c && 0.299 * c[1] + 0.587 * c[2] + 0.114 * c[3] < 128 ? "default" : "dark";
};
// Mermaid's <svg> sizes itself to its box (width 100%, a max-width style): as a picture it needs its own size.
function sizedSvg(svg) {
  const head = /^<svg\b[^>]*>/.exec(svg)?.[0];
  const box = head && /viewBox="[-\d.e]+[\s,]+[-\d.e]+[\s,]+([\d.e]+)[\s,]+([\d.e]+)"/.exec(head);
  if (!box) return svg;
  return head.replace(/\s(width|height|style)="[^"]*"/g, "").replace(/>$/, ` width="${Math.ceil(box[1])}" height="${Math.ceil(box[2])}">`) + svg.slice(head.length);
}
function drawDiagram(source) {
  const theme = diagramTheme(), key = `${theme}\n${source}`;
  let d = diagrams.drawn.get(key);
  if (d) return Promise.resolve(d);
  const id = `kepler-diagram-${++diagrams.n}`;
  d = (async () => {
    const mermaid = await loadMermaid();
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme, htmlLabels: false, flowchart: { htmlLabels: false }, fontFamily: getComputedStyle(document.body).fontFamily });
    const { svg } = await mermaid.render(id, source);
    return { src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sizedSvg(svg))}` };
  })().catch((e) => {
    // A source that does not parse leaves mermaid's error picture in the page (live 2026-12-15: #d<id> under <body>).
    document.getElementById(`d${id}`)?.remove();
    document.getElementById(id)?.remove();
    // Its message: where, then what it expected ("Parse error on line 3:" … "Expecting 'SQE', got 'EOF'").
    const lines = String(e?.message ?? e).split("\n").map((l) => l.trim()).filter(Boolean);
    return { error: (lines.length > 1 ? `${lines[0]} ${lines.at(-1)}` : lines[0] ?? "it did not parse").slice(0, 240) };
  });
  diagrams.drawn.set(key, d);
  d.then((r) => diagrams.drawn.set(key, r)); // settled: the next drawing of its text has it at once
  return d;
}
const diagramDone = (source) => { const d = diagrams.drawn.get(`${diagramTheme()}\n${source}`); return d && !(d instanceof Promise) ? d : null; };

function mountChat(root, pane) {
  // A webview gets its API once: inside the orbit, the orbit's.
  const vscode = (window.keplerVscode ??= acquireVsCodeApi());
  const post = (m) => vscode.postMessage(pane == null ? m : { ...m, pane });
  const sfx = pane == null ? "" : `-${pane}`;
  if (sfx) {
    for (const el of root.querySelectorAll("[id]")) el.id += sfx;
    for (const el of root.querySelectorAll("label[for]")) el.htmlFor += sfx;
    for (const el of root.querySelectorAll("[aria-controls]")) el.setAttribute("aria-controls", el.getAttribute("aria-controls") + sfx);
  }
  const $ = (id) => document.getElementById(id + sfx);
  // The assistant's name as the server has it (the orbit page sets it; a session tab hears it in "prefs").
  const aName = () => window.keplerAssistantName || "the assistant";
  const AName = () => window.keplerAssistantName || "The assistant";
  // A key or a copy the whole page hears is this chat's when it happens in it; outside any chat (the orbit's column,
  // Teams, the page itself) it is the first's.
  const ours = (node) => {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    return pane == null || (el ? root.contains(el) || (pane === 0 && !el.closest(".o-pane")) : pane === 0);
  };
  const log = $("log"), msg = $("msg"), mic = $("mic"), pop = $("pop");
  const touch = !!document.documentElement.dataset.device; // the app's phone or tablet (media/host-client.js)
  // What the round changed, over the log (media/diff.js): Δ in the head or Ctrl+Shift+D; a step's
  // number or Claude's words there go to the step in the chat.
  const diffs = window.KeplerDiff.mount({
    chat: $("chat"), log, post, touch, ours, jump: (id) => jump(id),
    onShow: (on) => $("diffView").setAttribute("aria-pressed", String(on)),
    // The session map (media/sessionMap.js) in it: the chat's items for its glow, the folder its paths are relative to,
    // and a question about a change asked in the ✦ pane.
    items: () => [...items.values()], cwd: () => meta?.cwd ?? null, askAbout: (q, quote) => aside.askAbout(q, quote), name: AName,
  });
  // The assistant beside the session (media/aside.js): ✦ in the head, closed until clicked.
  const aside = window.KeplerAside.mount({
    chat: $("chat"), log, post, touch, name: AName, jump: (id) => jump(id),
    onShow: (on) => $("asideView").setAttribute("aria-pressed", String(on)),
  });
  // The session's voice (media/voice.js): the headset beside the mic, its bar over the message.
  const talk = window.KeplerVoice.mount({ el: $, pane, post, key: () => meta?.key ?? null, title: () => meta?.title, onSpeak: () => hush(), showError: (t) => showError(t) });
  let meta = pane == null ? vscode.getState()?.meta ?? null : null;
  let offline = false;
  const items = new Map();   // id → item
  // The session's rev up to which this chat has its items (assistant/sessionHost.js attach): a snapshot's, then
  // each item's — only the next one: every change of a session is one item event, its rev one more than the last, so an
  // item that skips one, a meta (its rev the last item's) or a delta from beyond it say the chat lacks something that
  // went to it (a down batch the relay gave up on) — it asks for what came after its rev (lacks), and its rev stays
  // before the gap until the answer. from: the item its items start at — null, the session's first; drawn from the
  // page's cache, the first it kept. stale: drawn from the cache, the host's answer not here yet ("Updating…"). asked:
  // a catch-up asked, its snapshot not here yet.
  let rev = 0, from = null, stale = false, asked = false;
  const STREAMED = new Set(["snapshot", "item", "delta", "meta", "gone", "bookmarks", "current"]);
  // ── catching up (a page opened after a while, its session moved on meanwhile): while this chat waits for the
  // server's answer — drawn from the page's cache
  // (restore), the page in front again (resumed: media/host-client.js, the app's word or a browser tab's), a gap it asked
  // to fill (lacks), its session bound (init: a focus, the restore's look-up, a rekey, a tab's load) — a thin bar under
  // its head (session.html .c-sync) and "Updating…" in it. Over with the stream's snapshot (a delta with nothing new is
  // one too), "current" (assistant/orbitHost.js show: its stream ran on, what it sent is all there is), the session gone,
  // the server offline (its banner says so) — or after SYNC_GIVE_UP without any: the bar stops and the head says a quiet "Not
  // live" until the stream says anything. The bar only once it takes SYNC_SHOW (an instant delta draws nothing), then for
  // SYNC_MIN at least (no flash). Each chat its own: a pane of the orbit, the desk's, a session tab. ──
  const SYNC_SHOW = 250, SYNC_MIN = 300, SYNC_GIVE_UP = 25_000;
  const bar = $("sync");
  let syncing = false, notLive = false, barAt = 0, showTimer = 0, hideTimer = 0, giveUpTimer = 0;
  function syncStart() {
    syncing = true;
    clearTimeout(hideTimer); // a bar about to go stays
    hideTimer = 0;
    if (bar.hidden && !showTimer) showTimer = setTimeout(() => { showTimer = 0; bar.hidden = false; barAt = performance.now(); drawPill(); }, SYNC_SHOW);
    clearTimeout(giveUpTimer);
    giveUpTimer = setTimeout(() => syncEnd(true), SYNC_GIVE_UP);
    if (notLive) { notLive = false; drawPill(); }
  }
  function syncEnd(gaveUp = false) {
    if (!syncing) return;
    syncing = false;
    clearTimeout(showTimer);
    clearTimeout(giveUpTimer);
    showTimer = 0;
    notLive = gaveUp;
    if (!bar.hidden) hideTimer = setTimeout(() => { hideTimer = 0; bar.hidden = true; drawPill(); }, Math.max(0, barAt + SYNC_MIN - performance.now()));
    drawPill();
  }
  const opened = new Map();  // tool id → open, as the owner toggled it
  // How the chat reads (the focus view): kept in the tab's webview state — in the
  // orbit, the orbit's, one view for all its chats (read again when a pane takes another session).
  const view = { focus: false, times: false, ...vscode.getState()?.view };
  const keepView = () => vscode.setState({ ...(vscode.getState() ?? {}), view: { ...view } });
  const marks = new Map();   // item id → its pin (assistant/sessionBookmarks.js), as the session's stream last sent them

  const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const clipLines = (t, n) => { const l = String(t ?? "").split("\n"); return l.length > n ? `${l.slice(0, n).join("\n")}\n… ${l.length - n} more lines` : l.join("\n"); };
  const norm = (p) => String(p ?? "").replace(/\\/g, "/");
  const base = (p) => norm(p).replace(/\/+$/, "").split("/").pop();
  const rel = (p) => { const f = norm(p), c = norm(meta?.cwd).replace(/\/+$/, ""); return c && f.toLowerCase().startsWith(`${c.toLowerCase()}/`) ? f.slice(c.length + 1) : f; };
  const fileLink = (p, line) => (p ? `<a data-file="${esc(p)}"${line ? ` data-line="${esc(line)}"` : ""}>${esc(rel(p))}</a>` : "");
  // What the editor showed (drawIde): "file.ts:12-30", "file.ts:12", or "file.ts" — a selection's icon, or a file's.
  const ideWhat = (p, a, b) => `${base(p)}${a ? `:${a}${b && b !== a ? `-${b}` : ""}` : ""}`;
  const ideIcon = (sel) => `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${sel ? "M3 3.5h10 M3 6.5h6 M3 9.5h8 M3 12.5h5" : "M4 1.75h5l3 3v9.5H4z M9 1.75v3h3"}"/></svg>`;

  // ── times: every item carries when it came (`at`:
  // the host stamps it, a transcript read back gives its entry's; a Copilot session's history has none). The hover
  // says it on every item; Show timestamps adds a quiet time beside his prompts and Claude's words and a line where the
  // day changes. English, 24 h — not his PC's German. ──
  const clockOf = (at) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const stampOf = (at) => new Date(at).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const dayOf = (at) => new Date(at).toDateString();
  function dayLabel(at) {
    const d = new Date(at), now = new Date();
    const back = Math.round((Date.parse(now.toDateString()) - Date.parse(d.toDateString())) / 86_400_000);
    if (back === 0) return "Today";
    if (back === 1) return "Yesterday";
    return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
  }
  const timeTag = (it) => (it.at ? `<time class="ts" datetime="${esc(it.at)}">${clockOf(it.at)}</time>` : "");

  // ── pictures: an image the session read or names shows in the chat, and a click shows it large here, not in the
  // system's viewer. The host reads the file (message "image"): the webview may not read the disk. ──
  const IMG = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;
  const ABS = /^(?:[A-Za-z]:[\\/]|\/[a-z]\/)[^\n]*$/; // C:\… or Git Bash's /c/…
  const pics = new Map(); // path → data URL ("" while asked for, null: not readable)
  // One picture, however it is written (C:\… in a text, C:/… in a tool call, /c/… in Git Bash).
  const picKey = (p) => norm(p).replace(/^\/([a-z])\//i, "$1:/").replace(/^([a-z]):/i, (_, d) => `${d.toUpperCase()}:`);
  const picHTML = (path, { cls = "pv", name = picKey(path) } = {}) => {
    const p = picKey(path);
    return pics.get(p) === null ? "" : `<img class="${cls}" data-pic="${esc(p)}"${pics.get(p) ? ` src="${pics.get(p)}"` : ""} alt="${esc(name)}" title="${esc(name)}">`;
  };
  // A ```mermaid block: its picture once drawn (drawDiagrams), the code till then — or for good, the reason under it.
  function diagramHTML(code) {
    const d = diagramDone(code);
    return d?.src ? `<div class="mmd"><img class="pv mmd-pic" src="${d.src}" alt="Diagram" title="Diagram" data-akview></div>`
      : `<div class="mmd${d?.error ? " bad" : ""}"${d ? "" : " data-mmd"}><pre><code>${esc(code)}</code></pre>${d?.error ? `<div class="mmd-err">Not drawn: ${esc(d.error)}</div>` : ""}</div>`;
  }
  // The blocks of a node drawn, not while their text still streams.
  function drawDiagrams(node) {
    for (const el of node.querySelectorAll(".mmd[data-mmd]")) {
      if (el.closest(".caret")) continue;
      const code = el.querySelector("code")?.textContent ?? "";
      el.removeAttribute("data-mmd");
      drawDiagram(code).then(() => { if (el.isConnected) el.outerHTML = diagramHTML(code); });
    }
  }
  function askPic(p) {
    if (pics.has(p)) return;
    pics.set(p, "");
    post({ type: "image", path: p });
  }
  // Asked for as they come into sight: a long session has dozens, and the phone need not load the ones folded away.
  const picsInSight = new IntersectionObserver((seen) => {
    for (const e of seen) if (e.isIntersecting) { picsInSight.unobserve(e.target); askPic(e.target.dataset.pic); }
  }, { root: log, rootMargin: "400px 0px" });
  function askPics(root) { for (const img of root.querySelectorAll("[data-pic]:not([src])")) picsInSight.observe(img); }
  // The images a text names by an absolute path (in backticks, or bare), a dozen at most — not one a tool call of the
  // session shows already (four screenshots read, then listed, showed each twice). read: those, when the caller keeps
  // them (a snapshot gathers them as it goes).
  const toolPic = (i) => (i.kind === "tool" && IMG.test(i.input?.file_path ?? "") ? picKey(i.input.file_path) : null);
  function picsIn(text, read = new Set([...items.values()].map(toolPic).filter(Boolean))) {
    const named = [...String(text ?? "").matchAll(/`([^`\n]+)`|(?<![\w`])[A-Za-z]:[\\/][^\s`'"<>|*?]+/g)].map((m) => (m[1] ?? m[0]).trim());
    return [...new Set(named.filter((p) => ABS.test(p) && IMG.test(p)).map(picKey))].filter((p) => !read.has(p)).slice(0, 12);
  }

  // ── markdown: escape first, then the few marks Claude writes; nothing of the model's text becomes HTML. A link (a
  // URL, bare or in backticks) opens in the browser (message "openLink"), an absolute path as a file. ──
  const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+[^\s<>"'`.,;:!?)\]}*]/g;
  const linkTo = (url, label) => `<a class="lnk" data-href="${url}" title="${url}">${label}</a>`;
  function inline(t) {
    return String(t).split(/(`[^`\n]+`)/).map((part) => {
      if (/^`[^`]+`$/.test(part)) {
        const c = part.slice(1, -1);
        if (/^https?:\/\/\S+$/i.test(c)) return linkTo(esc(c), `<code>${esc(c)}</code>`);
        if (ABS.test(c)) return `<a data-file="${esc(c)}"><code>${esc(c)}</code></a>`;
        return `<code>${esc(c)}</code>`;
      }
      // Links stand aside while the marks are read, so a URL's * or _ stays the URL's.
      const keep = [], hold = (html) => `\u0000${keep.push(html) - 1}\u0000`;
      return esc(part)
        .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
          if (/^https?:/i.test(href)) return hold(linkTo(href, label));
          const line = /#L(\d+)/.exec(href)?.[1];
          return hold(`<a data-file="${href.replace(/#.*$/, "")}"${line ? ` data-line="${line}"` : ""}>${label}</a>`);
        })
        .replace(URL_RE, (url) => hold(linkTo(url, url)))
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,:;!?]|$)/g, "$1<em>$2</em>")
        .replace(/\u0000(\d+)\u0000/g, (_, n) => keep[Number(n)]);
    }).join("");
  }
  function md(src) {
    const lines = String(src ?? "").replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let para = [], list = null;
    const flushPara = () => { if (para.length) { out.push(`<p>${para.map(inline).join("<br>")}</p>`); para = []; } };
    const flushList = () => {
      if (list) out.push(`<${list.tag}>${list.items.map((x) => `<li class="d${x.d}">${inline(x.t)}</li>`).join("")}</${list.tag}>`);
      list = null;
    };
    const flush = () => { flushPara(); flushList(); };
    const row = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const fence = /^\s*(```|~~~)\s*([\w-]*)/.exec(line);
      if (fence) {
        flush();
        const body = [];
        for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i]);
        out.push(fence[2].toLowerCase() === "mermaid" ? diagramHTML(body.join("\n")) : `<pre><code>${esc(body.join("\n"))}</code></pre>`);
        continue;
      }
      if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? "")) {
        flush();
        const head = row(line), rows = [];
        for (i += 2; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) rows.push(row(lines[i]));
        i--;
        out.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
        continue;
      }
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) { flush(); const n = Math.min(4, h[1].length); out.push(`<h${n}>${inline(h[2])}</h${n}>`); continue; }
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { flush(); out.push("<hr>"); continue; }
      const li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (li) {
        flushPara();
        const tag = /\d/.test(li[2]) ? "ol" : "ul";
        if (!list || list.tag !== tag) { flushList(); list = { tag, items: [] }; }
        list.items.push({ t: li[3], d: li[1].length >= 2 ? 1 : 0 });
        continue;
      }
      const q = /^\s*>\s?(.*)$/.exec(line);
      if (q) { flush(); out.push(`<blockquote>${inline(q[1])}</blockquote>`); continue; }
      if (!line.trim()) { flush(); continue; }
      if (list && /^\s{2,}\S/.test(line)) { list.items[list.items.length - 1].t += ` ${line.trim()}`; continue; }
      flushList();
      para.push(line);
    }
    flush();
    return out.join("");
  }

  // ── tool calls ──
  const toolName = (n) => /^mcp__.+?__(.+)$/.exec(n)?.[1] ?? n;
  // A page's picture the session took (assistant/pageShot.js); one with an earlier picture of the same page and options in
  // the chat shows the two side by side, before and now.
  const PAGE_SHOT = "mcp__kepler-view__pageShot";
  const shotKey = (it) => JSON.stringify([it.input?.url, it.input?.selector || null, !!it.input?.fullPage, it.input?.width ?? null, it.input?.height ?? null]);
  function beforeOf(it) {
    const k = shotKey(it);
    let prev = null;
    for (const x of items.values()) {
      if (x.id === it.id) return prev;
      if (x.name === PAGE_SHOT && x.shot && shotKey(x) === k) prev = x;
    }
    return null;
  }
  // A page's address under its picture; of a file on this computer its name says enough.
  const pageOf = (url) => {
    if (!/^file:/i.test(url ?? "")) return url;
    const name = url.split(/[?#]/)[0].split("/").pop();
    try { return decodeURIComponent(name); } catch { return name; } // a bare % ("50% done.html") is no escape: as it stands
  };
  const shotName = (it, what = "Screenshot") => [what, pageOf(it.input?.url), it.at && clockOf(it.at)].filter(Boolean).join(" · ");
  const firstLine = (t) => String(t ?? "").split("\n")[0];
  function summary(it) {
    const i = it.input ?? {};
    switch (it.name) {
      case "Bash": case "PowerShell": return esc(i.description || firstLine(i.command));
      case "Read": return fileLink(i.file_path, i.offset) + (i.offset ? ` from line ${esc(i.offset)}` : "");
      case "Edit": case "MultiEdit": case "Write": return fileLink(i.file_path);
      case "NotebookEdit": return fileLink(i.notebook_path);
      case "Grep": return `<code>${esc(i.pattern)}</code>${i.path ? ` in ${esc(rel(i.path))}` : ""}`;
      case "Glob": return `<code>${esc(i.pattern)}</code>`;
      case "WebFetch": return esc(i.url);
      case "WebSearch": return esc(i.query);
      case "Task": case "Agent": return esc(i.description || i.subagent_type || "");
      case "TodoWrite": { const t = i.todos ?? []; return `${t.filter((x) => x.status === "completed").length} of ${t.length} done`; }
      case "Skill": return esc(i.skill ?? i.command ?? "");
      case PAGE_SHOT: return esc(i.url ?? "") + (i.selector ? ` · <code>${esc(i.selector)}</code>` : "") + (i.fullPage ? " · full page" : "");
      default: {
        const server = /^mcp__(.+?)__/.exec(it.name)?.[1];
        if (server === CHROME) return `Chrome · ${chromeSummary(toolName(it.name), i)}`;
        return `${server ? `${esc(server)} · ` : ""}${esc(JSON.stringify(i).slice(0, 160))}`;
      }
    }
  }
  // A step in the owner's Chrome (a session started with Chrome, assistant/sessionHost.js CHROME_TOOL): what it does on the page.
  const CHROME = "claude-in-chrome";
  function chromeSummary(name, i) {
    switch (name) {
      case "navigate": return esc(i.url ?? "");
      case "computer": {
        const at = Array.isArray(i.coordinate) ? ` (${i.coordinate.join(", ")})` : "";
        const what = i.text != null ? ` “${firstLine(String(i.text)).slice(0, 80)}”` : i.scroll_direction ? ` ${i.scroll_direction}` : "";
        return esc(`${String(i.action ?? "").replace(/_/g, " ")}${what}${at}`);
      }
      case "form_input": return esc(`${i.ref ?? ""} → ${String(i.value ?? "").slice(0, 80)}`);
      case "find": return esc(i.query ?? "");
      case "read_page": case "get_page_text": return "the page";
      case "javascript_tool": return `<code>${esc(firstLine(String(i.text ?? "")).slice(0, 120))}</code>`;
      case "tabs_context_mcp": return "its tabs";
      case "tabs_create_mcp": return "a new tab";
      default: return esc(JSON.stringify(i).slice(0, 160));
    }
  }
  const io = (label, text, bad) => (text == null || text === "" ? "" : `<div class="io${bad ? " bad" : ""}"><span>${label}</span><pre>${esc(text)}</pre></div>`);
  // What changed: the lines both sides share at the start and end stand as context, the rest as removed and added.
  function diff(oldS, newS) {
    const a = String(oldS ?? "").split("\n"), b = String(newS ?? "").split("\n");
    let s = 0;
    while (s < a.length && s < b.length && a[s] === b[s]) s++;
    let e = 0;
    while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
    const ctx = (l) => `<div class="l ctx">  ${esc(l)}</div>`;
    return `<div class="diff">${a.slice(Math.max(0, s - 2), s).map(ctx).join("")}${
      a.slice(s, a.length - e).map((l) => `<div class="l del">− ${esc(l)}</div>`).join("")}${
      b.slice(s, b.length - e).map((l) => `<div class="l add">+ ${esc(l)}</div>`).join("")}${
      a.slice(a.length - e, a.length - e + 2).map(ctx).join("")}</div>`;
  }
  function inputView(name, i) {
    switch (name) {
      case "Bash": case "PowerShell": return io("IN", i.command);
      case "Edit": return diff(i.old_string, i.new_string);
      case "MultiEdit": return (i.edits ?? []).map((x) => diff(x.old_string, x.new_string)).join("");
      case "Write": return io("NEW", clipLines(i.content, 80));
      case "TodoWrite": return `<ul class="todos">${(i.todos ?? []).map((t) => `<li class="${esc(t.status)}">${esc(t.status === "in_progress" ? t.activeForm || t.content : t.content)}</li>`).join("")}</ul>`;
      case "ExitPlanMode": return `<div class="plan md">${md(i.plan)}</div>`;
      case "Task": case "Agent": return io("IN", i.prompt);
      case "Read": case "Glob": case "Grep": case "WebSearch": case "WebFetch": case "Skill": return "";
      default: return io("IN", JSON.stringify(i, null, 2));
    }
  }
  const OPEN_BY_DEFAULT = new Set(["Edit", "MultiEdit", "Write", "TodoWrite", "ExitPlanMode"]);
  // An edit in VS Code's diff editor (assistant/ide.js): a change made, or one asked for. It opens in the VS Code window
  // the owner was in last, from a browser too; with none there the chat says so and its own diff stays. Not on the
  // phone: the diff would open on the PC.
  const EDITS = new Set(["Edit", "MultiEdit", "Write"]);
  const diffButton = (attrs) => (touch ? "" : `<button type="button" ${attrs} title="Show this change in VS Code's diff editor">Open diff</button>`);
  // A command in the background (item.task, assistant/sessionHost.js): once it ended, the CLI's word on it and its output
  // file — the call itself answered at once.
  const taskEnd = (t) => (t?.background && t.state !== "running" ? io("END", t.summary) + (t.outputFile ? `<div class="io"><span>LOG</span><pre>${fileLink(t.outputFile)}</pre></div>` : "") : "");
  // A tool's input and output (up to 200 lines): a closed tool gets it when it is first opened (toggle).
  const toolBody = (it) => inputView(it.name, it.input ?? {}) + (it.result != null ? io(it.state === "error" ? "ERR" : "OUT", clipLines(it.result, 200), it.state === "error") : "") + liveOut(it.task) + taskEnd(it.task);

  // ── to the background mid-turn (the terminal's Ctrl+B): a command or sub-agent that runs
  // in the foreground as a task gets a button; the host moves it (POST …/background) and the row turns into a background
  // task, as one started with run_in_background. A command is a task only after some seconds — the button waits for it.
  // A refusal (none such any more, background tasks off) comes back as the chat's error. ──
  const fgTask = (i) => (i.agent ? i.agent.state === "running" && !i.agent.background && !!i.agent.taskId : i.task?.state === "running" && !i.task.background);
  const liveClaude = () => !offline && !onAcp() && !["ended", "gone"].includes(meta?.status);
  const moving = new Set(); // ids sent to the background, until their item changes or the host says no
  const bgButton = (it, cls) => (liveClaude() && fgTask(it) ? `<button type="button" class="${cls}" data-bg="${esc(it.id)}"${moving.has(it.id) ? " disabled" : ""} title="Run in background (Ctrl+B): the turn goes on, it keeps running">${moving.has(it.id) ? "Moving…" : "<span>Run in </span>background"}</button>` : "");
  // ── one running task stopped, the turn going on (assistant/sessionHost.js stopTask): a command once it is a task, a
  // sub-agent the CLI registered — in the foreground or the background. ──
  const taskIdOf = (i) => (i.agent ? (i.agent.state === "running" ? i.agent.taskId : null) : i.task?.state === "running" ? i.task.id : null);
  const stopping = new Set(); // item ids whose task was asked to stop, until their item changes or the host says no
  const stopButton = (it, cls) => (liveClaude() && taskIdOf(it) ? `<button type="button" class="${cls}" data-stop="${esc(it.id)}"${stopping.has(it.id) ? " disabled" : ""} title="Stop this ${it.agent ? "sub-agent" : "command"} — the turn goes on">${stopping.has(it.id) ? "Stopping…" : "Stop"}</button>` : "");
  // A running command's output as it comes (task.live, read by the host every few seconds): its last lines.
  const liveOut = (t) => (t?.state === "running" && t.live?.tail ? `<div class="io live"><span>LIVE</span><pre>${esc(t.live.tail.split("\n").slice(-40).join("\n"))}</pre></div>` : "");
  // A call Claude still writes (its input so far; assistant/sessionHost.js) — or one a stop cut off while it wrote:
  // one line with what it names, no body (the input is not whole).
  function composingNode(it) {
    const i = it.input ?? {}, named = i.file_path || i.notebook_path ? esc(rel(i.file_path || i.notebook_path)) : esc(firstLine(i.description || i.command || i.pattern || i.url || i.query || i.prompt || ""));
    const st = it.unwritten ? '<em class="st bad">cut off while writing</em>' : `<em class="st">writing…${it.chars ? ` ${kilo(it.chars)} chars` : ""}</em>`;
    return `<div class="e tool composing" data-id="${esc(it.id)}"><i class="tl"></i><div class="t-head"><b>${esc(toolName(it.name))}</b><span class="sum">${named}</span>${st}</div></div>`;
  }
  // Sound and video the session gave to play (assistant/mediaTool.js): no step, so it never folds away. The page asks the
  // server for them as they are played; a VS Code webview may not, its host hands them over as it does pictures.
  const served = !!window.keplerCache;
  function mediaNode(it) {
    const player = (m) => {
      const key = m.file && picKey(m.file), src = !m.file ? null : served ? `/api/sessions/media/${m.file.split(/[\\/]/).slice(-2).map(encodeURIComponent).join("/")}` : pics.get(key);
      if (src === null) return `<span class="m-gone">${m.file ? "Cannot be played here" : "No longer kept"}</span>`;
      const from = src ? `src="${src}"` : `data-pic="${esc(key)}"`;
      return m.kind === "video" ? `<video controls playsinline preload="metadata" ${from}></video>` : `<audio controls preload="metadata" ${from}></audio>`;
    };
    return `<div class="e media" data-id="${esc(it.id)}"><i class="tl"></i><div class="m-list">${it.media.map((m, i) => `<figure><figcaption>${it.media.length > 1 ? `<b>${i + 1}</b>` : ""}${esc(m.name)}</figcaption>${player(m)}</figure>`).join("")}</div></div>`;
  }
  // One at a time, and nobody talks over it: the voice stops and waits, the open microphone does not take it for the owner.
  let sounding = null;
  log.addEventListener("play", (e) => {
    const el = e.target;
    if (!el.closest(".m-list")) return;
    if (sounding !== el) sounding?.pause();
    sounding = el;
    hush();
    talk.wait(true);
    el.onpause = el.onended = el.onerror = () => { if (sounding === el) { sounding = null; talk.wait(false); } };
  }, true);
  function toolNode(it) {
    if (it.media) return mediaNode(it);
    if (it.agent) return agentNode(it);
    if (it.state === "composing" || it.unwritten) return composingNode(it);
    // Touch (the phone, the tablet): every step one line until a tap opens it, an error's too open. A command running
    // in the background shows open on the desk too (its live output).
    const open = opened.has(it.id) ? opened.get(it.id) : it.state === "error" || (!touch && (it.state === "running" || it.task?.state === "running" || OPEN_BY_DEFAULT.has(it.name)));
    // In the background its call is done, the command not: it shows running till its task ends.
    const t = it.task, bg = !!t?.background, state = bg && t.state === "running" ? "running" : it.state;
    const st = bg ? `<em class="st bg${t.state === "done" ? " ok" : t.state === "running" ? "" : " bad"}">background · ${esc(t.state)}</em>`
      : it.state === "running" ? '<em class="st">running</em>' : it.state === "error" ? '<em class="st bad">error</em>' : it.state === "stopped" ? '<em class="st bad">cut off</em>' : "";
    const body = open ? toolBody(it) : "";
    // An image read or written shows, the tool open or not.
    const before = it.shot && it.name === PAGE_SHOT ? beforeOf(it) : null;
    const shot = (x, what) => picHTML(x.shot, { cls: "pv shot", name: shotName(x, what) });
    const pic = (it.name === "Read" || it.name === "Write") && IMG.test(it.input?.file_path ?? "") ? picHTML(it.input.file_path)
      : before ? `<div class="t-pair"><figure>${shot(before, "Before")}<figcaption>Before${before.at ? ` · ${esc(clockOf(before.at))}` : ""}</figcaption></figure>`
        + `<figure>${shot(it, "Now")}<figcaption>Now</figcaption></figure></div>`
      : it.shot ? shot(it, "Screenshot") : ""; // a browser step's screenshot
    return `<div class="e tool ${esc(state)}${open ? " open" : ""}" data-id="${esc(it.id)}"><i class="tl"></i>
      <div class="t-head" role="button" tabindex="0" aria-expanded="${open}"><b>${esc(toolName(it.name))}</b><span class="sum">${summary(it)}</span>${bgButton(it, "t-bg")}${stopButton(it, "t-stop")}${st}${it.state === "done" && EDITS.has(it.name) ? diffButton('class="t-diff" data-diff') : ""}</div>
      ${pic ? `<div class="t-pics">${pic}</div>` : ""}${!open ? '<div class="t-body" data-lazy></div>' : body ? `<div class="t-body">${body}</div>` : ""}</div>`;
  }

  // ── sub-agents (a long one must not say only "running"): an Agent call the host follows (item.agent,
  // assistant/sessionHost.js) is a live card — its clock, its own one-line summary, its tool calls as dots —, the head
  // counts the ones at work, and a click opens its details beside the chat. What it does, never what it wrote. ──
  const QUIET_MS = 180_000;
  const KIND_ICON = {
    read: "M4 1.75h5l3 3v9.5H4z M9 1.75v3h3 M6 8.25h4 M6 10.75h4",
    search: "M10.4 10.4 14 14 M11.25 7a4.25 4.25 0 1 1-8.5 0 4.25 4.25 0 0 1 8.5 0",
    web: "M2 8h12 M8 2c2.2 2.2 2.2 9.8 0 12 M8 2c-2.2 2.2-2.2 9.8 0 12 M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0",
    edit: "M10.5 2.5l3 3L6 13H3v-3z M9 4l3 3",
    bash: "M2.75 4.25 6.5 8l-3.75 3.75 M8 12.25h5.25",
    other: "M3 8h10 M8 3v10",
    quiet: "M4 8h.01 M8 8h.01 M12 8h.01",
    end: "M3.25 8.5l3 3 6.5-6.5",
  };
  const icon = (k) => `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${KIND_ICON[k] ?? KIND_ICON.other}"/></svg>`;
  const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`; };
  const mins = (ms) => `${Math.max(0, Math.floor(ms / 60_000))}m`;
  const kilo = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n ?? 0));
  const agentMs = (a) => (a.endedAt ? Date.parse(a.endedAt) : Date.now()) - Date.parse(a.startedAt);
  // How long it has gone without a tool while it runs (its model thinks — or it hangs).
  const quietMs = (a) => {
    if (a.state !== "running" || a.calls.some((c) => c.state === "running")) return 0;
    return Date.now() - Date.parse(a.calls.at(-1)?.at ?? a.startedAt);
  };
  const AGENT_END = { done: "done", failed: "failed", stopped: "stopped" };
  function agentLine(a) {
    if (a.state !== "running") return `<span class="ag-mark ${esc(a.state)}">${a.state === "done" ? "✓" : "✕"}</span><span>${esc(firstLine(a.result) || (a.state === "done" ? "Finished" : a.state === "failed" ? "Failed" : "Stopped"))}</span>`;
    const q = quietMs(a);
    if (q >= QUIET_MS) return `<span class="ag-spin slow"></span><span class="ag-quiet">No tool for ${mins(q)} · still thinking</span>`;
    const run = a.calls.findLast((c) => c.state === "running");
    return `<span class="ag-spin"></span><span>${esc(a.summary || (run ? `${run.name} ${run.label}` : "Starting…"))}</span>`;
  }
  function agentNode(it) {
    const a = it.agent, live = a.state === "running";
    const dots = a.calls.slice(-26).map((c) => `<i class="k-${esc(c.kind)} ${esc(c.state)}"></i>`).join("");
    const stats = `${live ? "" : `${AGENT_END[a.state] ?? a.state} in <b>${mins(agentMs(a))}</b> · `}<b>${a.count}</b> tool call${a.count === 1 ? "" : "s"}${a.tokens ? ` · <b>${kilo(a.tokens)}</b> tokens` : ""}`;
    return `<div class="e tool ${live ? "running" : a.state === "done" ? "done" : "error"}" data-id="${esc(it.id)}"><i class="tl"></i>
      <div class="ag ${esc(a.state)}${shownAgent === it.id ? " sel" : ""}" data-agent="${esc(it.id)}" role="button" tabindex="0" aria-label="Details of this agent">
        <div class="ag-top">${live ? '<span class="ag-pulse"></span>' : ""}<span class="ag-kind">Agent${a.type ? ` · ${esc(a.type)}` : ""}${a.background ? " · background" : ""}</span>${bgButton(it, "ag-bg")}${stopButton(it, "ag-stop")}<span class="ag-time">${clock(agentMs(a))}</span><span class="ag-go">Details ›</span></div>
        <div class="ag-title">${esc(it.input?.description || "Sub-agent")}</div>
        <div class="ag-now">${agentLine(a)}</div>
        <div class="ag-foot"><span class="ag-strip">${dots}</span><span class="ag-stats">${stats}</span></div>
      </div></div>`;
  }

  // The details of one agent, over the chat's right side; each section drawn only when it changed.
  let shownAgent = null;
  const panel = document.createElement("aside");
  panel.className = "ag-panel";
  panel.hidden = true;
  panel.setAttribute("aria-label", "Agent details");
  const panelOpen = new Set(); // the folded sections the owner opened (prompt, report)
  const drawn = {};
  const section = (key, sig, el, html) => { if (drawn[key] !== sig) { drawn[key] = sig; el.innerHTML = html(); } };
  panel.innerHTML = `<div class="agp-head"><div class="agp-top"><span class="ag-kind" data-p="kind"></span><button type="button" class="agp-x" title="Close (Esc)" aria-label="Close">×</button></div>
    <h3 data-p="title"></h3><div class="agp-row"><span class="agp-clock" data-p="clock"></span><span class="pill" data-p="pill"></span><span class="agp-tok" data-p="tok"></span></div></div>
    <div class="agp-sec" data-s="result"></div><div class="agp-sec" data-s="now"></div><div class="agp-sec" data-s="story"></div>
    <div class="agp-sec" data-s="chain"></div><div class="agp-sec" data-s="beat"></div><div class="agp-sec" data-s="touched"></div><div class="agp-sec" data-s="io"></div>`;
  const P = (k) => panel.querySelector(`[data-p="${k}"]`), S = (k) => panel.querySelector(`[data-s="${k}"]`);
  const secHead = (name, note) => `<div class="agp-h"><span>${name}</span>${note ? `<b>${note}</b>` : ""}</div>`;
  function drawPanel() {
    const it = items.get(shownAgent), a = it?.agent;
    if (!a) { closeAgent(); return; }
    const live = a.state === "running", ms = agentMs(a);
    P("kind").textContent = `Agent${a.type ? ` · ${a.type}` : ""}${a.background ? " · background" : ""}`;
    P("title").textContent = it.input?.description || "Sub-agent";
    P("clock").textContent = clock(ms);
    P("pill").className = `pill ${live ? "working" : a.state === "done" ? "done" : "ended"}`;
    P("pill").textContent = live ? "running" : AGENT_END[a.state] ?? a.state;
    P("tok").innerHTML = `${a.tokens ? `${kilo(a.tokens)} tokens<br>` : ""}${a.count} tool call${a.count === 1 ? "" : "s"}`;
    const result = S("result");
    result.hidden = live || !a.result;
    if (!result.hidden) section("result", a.result, result, () => `${secHead("Result", mins(ms))}<p class="agp-result">${esc(clipLines(a.result, 12))}</p><span class="agp-note">Its whole report went back to the session.</span>`);
    const now = S("now");
    now.hidden = !live;
    if (live) {
      const q = quietMs(a), run = a.calls.findLast((c) => c.state === "running");
      section("now", `${a.summary}|${run?.id}|${Math.floor(q / 60_000)}`, now, () => `${secHead("Now", "its own words, about every 30 s")}<div class="agp-now"><span class="ag-spin${q >= QUIET_MS ? " slow" : ""}"></span><span>${esc(a.summary || "No summary yet")}</span></div>
        <div class="agp-last">${run ? `${esc(run.name)} ${esc(run.label)}` : q >= QUIET_MS ? `No tool for ${mins(q)} — its model is thinking` : a.calls.length ? `Between tools · last ${esc(a.calls.at(-1).name)}` : ""}</div>`);
    }
    section("story", `${a.story.length}|${a.state}`, S("story"), () => `${secHead("Story so far", `${a.story.length} update${a.story.length === 1 ? "" : "s"}`)}<ol class="agp-story">${a.story.map((x, i) =>
      `<li class="${live && i === a.story.length - 1 ? "now" : ""}"><time>+${mins(Date.parse(x.at) - Date.parse(a.startedAt))}</time>${esc(x.text)}</li>`).join("")}${live ? "" : `<li class="fin"><time>+${mins(ms)}</time>${a.state === "done" ? "Report sent back to the session" : `It ${esc(a.state)}`}</li>`}</ol>${a.story.length ? "" : '<span class="agp-note">Its summaries come about every 30 s.</span>'}`);
    drawChain(a);
    drawBeat(a);
    const kinds = a.kinds ?? {};
    section("touched", `${a.count}|${a.touched.join()}`, S("touched"), () => `${secHead("Touched")}<div class="agp-tally">${[["web", "pages"], ["read", "files read"], ["search", "searches"], ["edit", "edits"], ["bash", "commands"]]
      .filter(([k]) => kinds[k]).map(([k, n]) => `<span><b>${kinds[k]}</b> ${n}</span>`).join(" · ") || "Nothing yet"}</div><div class="agp-chips">${a.touched.map((t) => `<span class="agp-chip">${esc(t)}</span>`).join("")}</div>`);
    section("io", `${it.result?.length ?? 0}|${[...panelOpen].join()}`, S("io"), () => `<details data-fold="prompt"${panelOpen.has("prompt") ? " open" : ""}><summary>Its task</summary>${io("IN", it.input?.prompt)}</details>
      ${it.result ? `<details data-fold="report"${panelOpen.has("report") ? " open" : ""}><summary>Its report</summary>${io("OUT", clipLines(it.result, 200))}</details>` : ""}`);
  }
  // Its last tool calls on a line, the newest at the bottom; a new one fades in, the one running pulses.
  function drawChain(a) {
    const el = S("chain"), q = quietMs(a);
    const rows = a.calls.slice(-12).map((c) => ({ id: c.id, kind: c.kind, label: c.label, name: c.name, state: c.state, at: c.at }));
    if (q >= QUIET_MS) rows.push({ id: "quiet", kind: "quiet", label: `quiet · ${mins(q)}`, state: "quiet" });
    if (a.state !== "running") rows.push({ id: "end", kind: "end", label: a.state === "done" ? "Finished · report sent back" : `It ${a.state}`, state: a.state });
    const sig = rows.map((r) => `${r.id}:${r.state}:${r.label}`).join();
    if (drawn.chain === sig) { el.querySelectorAll("[data-at]").forEach((x) => { x.textContent = ago(x.dataset.at); }); return; }
    drawn.chain = sig;
    const seen = new Set([...el.querySelectorAll(".agb")].map((x) => x.dataset.call));
    el.innerHTML = `${secHead("Activity", `${a.count} tool call${a.count === 1 ? "" : "s"}`)}<div class="agp-chain">${rows.map((r) =>
      `<div class="agb k-${esc(r.kind)} ${esc(r.state)}${seen.has(r.id) || !seen.size ? "" : " enter"}" data-call="${esc(r.id)}"><span class="agb-dot">${icon(r.kind)}</span><span class="agb-lb">${esc(r.label)}${r.name && r.kind !== "quiet" && r.kind !== "end" ? `<i>${esc(r.name)}</i>` : ""}</span><span class="agb-age"${r.at ? ` data-at="${esc(r.at)}"` : ""}>${r.at ? ago(r.at) : ""}</span></div>`).join("")}</div>`;
  }
  const ago = (at) => { const ms = Date.now() - Date.parse(at); return ms < 60_000 ? "now" : mins(ms); };
  // Tool calls a minute, the last 30 of its run: a flat line says it hangs or thinks.
  function drawBeat(a) {
    const el = S("beat"), cur = Math.floor(agentMs(a) / 60_000), q = quietMs(a);
    const bars = Array.from({ length: 30 }, (_, i) => { const m = cur - 29 + i; return m < 0 ? -1 : a.beats[m] ?? 0; });
    const line = a.state !== "running" ? "Finished — no more activity" : q >= QUIET_MS ? `No action for ${mins(q)} · it may be thinking`
      : a.calls.some((c) => c.state === "running") ? "Acting now" : a.calls.length ? `Last action ${Math.round(q / 1000)} s ago` : "Waiting for its first tool call";
    section("beat", `${bars.join()}|${line}`, el, () => `${secHead("Heartbeat", "tool calls a minute, last 30")}<div class="agp-spark">${bars.map((n) =>
      `<i class="${n < 0 ? "pre" : n ? "" : "zero"}" style="transform:scaleY(${n > 0 ? Math.min(1, 0.15 + n / 5) : 0.06})"></i>`).join("")}</div>
      <div class="agp-axis"><span>−30m</span><span>now</span></div><div class="agp-beat${q >= QUIET_MS ? " stall" : a.state !== "running" ? " done" : ""}"><i></i><span>${esc(line)}</span></div>`);
  }
  function openAgent(id) {
    if (!items.get(id)?.agent) return;
    const was = shownAgent;
    shownAgent = id;
    for (const k of Object.keys(drawn)) delete drawn[k];
    panelOpen.clear();
    if (!panel.isConnected) { log.parentElement.append(panel); new ResizeObserver(fitPanel).observe(log); }
    fitPanel();
    if (panel.hidden) { panel.hidden = false; panel.classList.remove("enter"); void panel.offsetWidth; panel.classList.add("enter"); }
    drawPanel();
    for (const x of [was, id]) { const it = x && items.get(x); if (it) place(it); }
  }
  // Over the log only: the head and the composer stay in reach while it is open.
  function fitPanel() { panel.style.top = `${log.offsetTop}px`; panel.style.height = `${log.offsetHeight}px`; }
  function closeAgent() {
    if (!shownAgent) return;
    const was = shownAgent;
    shownAgent = null;
    panel.hidden = true;
    if (items.get(was)) place(items.get(was));
  }
  panel.addEventListener("click", (e) => { if (e.target.closest(".agp-x")) closeAgent(); });
  panel.addEventListener("toggle", (e) => { const f = e.target.dataset?.fold; if (f) { if (e.target.open) panelOpen.add(f); else panelOpen.delete(f); } }, true);

  // The head's chip: how many agents work and for how long the longest has; a click opens the next one's details.
  const chip = document.createElement("button");
  chip.type = "button";
  chip.className = "ag-chip";
  chip.hidden = true;
  chip.title = "Agents at work: a click shows the next one";
  const running = () => [...items.values()].filter((i) => i.agent?.state === "running");
  function drawAgents() {
    const live = running();
    if (!chip.isConnected) $("status")?.before(chip);
    chip.hidden = !live.length;
    if (live.length) chip.innerHTML = `<span class="ag-pulse"></span>${live.length} agent${live.length === 1 ? "" : "s"} · ${mins(Math.max(...live.map((i) => agentMs(i.agent))))}`;
  }
  chip.addEventListener("click", () => {
    const live = running();
    if (!live.length) return;
    const next = live[(live.findIndex((i) => i.id === shownAgent) + 1) % live.length];
    reveal(next.id)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    openAgent(next.id);
  });
  // Clocks and quiet lines go on between the host's updates, once a second while an agent runs and the chat shows.
  setInterval(() => {
    if (!onScreen) return;
    const live = running();
    if (!live.length) return;
    for (const it of live) {
      const node = nodes.get(it.id);
      if (!node) continue;
      node.querySelector(".ag-time").textContent = clock(agentMs(it.agent));
      const now = node.querySelector(".ag-now"), html = agentLine(it.agent);
      if (now.dataset.html !== html) { now.innerHTML = html; now.dataset.html = html; }
    }
    if (shownAgent && !panel.hidden) drawPanel();
    drawAgents();
  }, 1000);

  // ── questions for the owner ──
  function answeredLine(it) {
    const what = toolName(it.tool);
    if (it.state === "dropped") return `Question dropped: ${what}`;
    const by = it.from === "kepler" ? ` by ${aName()}` : ""; // the assistant answered it for the owner (assistant/operator.js)
    if (it.answers) return `Answered${by}: ${Object.entries(it.answers).map(([q, a]) => `${q} → ${a}`).join(" · ")}`;
    if (it.state === "allowed" && it.edited) return `Plan approved${by}, as edited`;
    if (it.state === "allowed") return `Allowed${by} ${what}${it.always ? " (always, this session)" : ""}`;
    return `Denied${by} ${what}${it.reason ? `: ${it.reason}` : ""}`;
  }
  // An option's preview (a mockup, a snippet): beside the options, as the panel shows it. Plain text keeps its exact
  // spacing (ASCII sketches); one with a code fence goes through the markdown.
  const previewHTML = (o) => (!o?.preview ? '<span class="q-none">No preview for this option.</span>'
    : /```/.test(o.preview) ? `<div class="md">${md(o.preview)}</div>` : `<pre>${esc(o.preview)}</pre>`);
  function questionNode(it) {
    const qs = it.input?.questions ?? [];
    return `<div class="e ask" data-id="${esc(it.id)}"><i class="tl"></i><div class="ask">${qs.map((q, qi) => {
      const opts = q.options ?? [], previews = opts.some((o) => o.preview);
      return `<div class="q${previews ? " with-preview" : ""}" data-q="${qi}"${q.multiSelect ? " data-multi" : ""}><div class="q-h">${esc(q.header)}</div><div class="q-text">${esc(q.question)}</div>
        <div class="q-body"><div class="opts q-list">${opts.map((o, oi) => `<button type="button" class="q-opt" data-label="${esc(o.label)}" data-oi="${oi}"><b>${esc(o.label)}</b>${o.description ? `<span>${esc(o.description)}</span>` : ""}</button>`).join("")}</div>
          ${previews ? `<div class="q-preview" aria-live="polite">${previewHTML(opts.find((o) => o.preview))}</div>` : ""}</div>
        <input class="reason" data-other placeholder="Other: your own answer"></div>`;
    }).join("")}
      <div class="opts"><button type="button" class="first" data-a="submit">Answer</button><button type="button" data-a="deny">Skip</button></div></div></div>`;
  }
  // The preview of the option under the pointer or the focus; back to the chosen one (else the first) when it leaves.
  function showPreview(q, opt) {
    const pane = q.querySelector(".q-preview");
    if (!pane) return;
    const it = items.get(q.closest(".e.ask").dataset.id);
    const opts = it?.input?.questions?.[Number(q.dataset.q)]?.options ?? [];
    const shown = opt ?? q.querySelector(".q-opt.on");
    pane.innerHTML = previewHTML(shown ? opts[Number(shown.dataset.oi)] : opts.find((o) => o.preview));
  }
  // A plan being edited before it is approved: its text per ask, so a redraw of the ask keeps what was typed; Approve
  // sends it as the plan (assistant/sessionHost.js answer).
  const planDrafts = new Map();
  function askNode(it) {
    if (it.state !== "open") return `<div class="e answered ${esc(it.state)}" data-id="${esc(it.id)}"><i class="tl"></i>${esc(answeredLine(it))}</div>`;
    if (it.tool === "AskUserQuestion") return questionNode(it);
    const plan = it.tool === "ExitPlanMode", input = it.input ?? {}, editing = plan && planDrafts.has(it.id);
    const title = plan ? "Claude has a plan" : it.title || `Claude wants to use ${toolName(it.tool)}`;
    const preview = editing ? `<textarea class="plan-edit" data-plan spellcheck="true" aria-label="The plan">${esc(planDrafts.get(it.id))}</textarea>`
      : inputView(it.tool, input) || io("IN", JSON.stringify(input, null, 2));
    const target = input.file_path ? `<div class="why">${fileLink(input.file_path)}</div>` : it.description ? `<p class="why">${esc(it.description)}</p>` : "";
    const [yes, no] = plan ? ["Approve plan", "Keep planning"] : ["Allow", "Deny"];
    return `<div class="e ask" data-id="${esc(it.id)}"><i class="tl"></i><div class="ask"><div class="ask-h">${esc(title)}</div>${target}
      ${preview ? `<div class="t-body">${preview}</div>` : ""}
      <div class="opts"><button type="button" class="${it.defaultToNo ? "" : "first"}" data-a="allow">${yes}</button>${it.canAlways && !plan ? '<button type="button" data-a="always">Always allow</button>' : ""}<button type="button" class="${it.defaultToNo ? "first" : ""}" data-a="deny">${no}</button>${plan && !editing ? '<button type="button" data-a="edit-plan" title="Change the plan yourself; Approve then goes on with your version">Edit plan</button>' : ""}${EDITS.has(it.tool) ? diffButton('class="o-diff" data-a="diff"') : ""}</div>
      <input class="reason" data-reason placeholder="${plan ? "Or say what to change, then Enter" : "Or tell Claude what to do instead, then Enter"}"></div></div>`;
  }

  function nodeHTML(it, read) {
    const id = esc(it.id);
    switch (it.kind) {
      case "user": {
        const pics = (it.thumbs ?? []).map((src) => `<img src="${esc(src)}" alt="Screenshot">`).join("");
        const files = (it.files ?? []).map((f) => `<a class="u-file" data-file="${esc(f)}" title="${esc(f)}">${esc(base(f))}</a>`).join("");
        const old = it.pictures ? `<span class="u-file">${it.pictures} image${it.pictures > 1 ? "s" : ""}</span>` : ""; // read back from a transcript
        // What the editor showed as it went (a selection, or the file open): a click opens it there.
        const seen = it.ide ? `<a class="u-file u-ide" data-file="${esc(it.ide.path)}"${it.ide.startLine ? ` data-line="${it.ide.startLine}"` : ""} title="${esc(it.ide.path)}">${ideIcon(!!it.ide.startLine)}${esc(ideWhat(it.ide.path, it.ide.startLine, it.ide.endLine))}</a>` : "";
        // The assistant typed it, driving the session for the owner (assistant/operator.js).
        // A session on another Kepler of the owner's wrote it (assistant/keplers/sessions.js), or answers one of this one's.
        const other = it.from?.kepler ? `${it.from.answer ? "Answer from " : ""}${it.from.kepler} · ${it.from.session}` : null;
        const by = it.from ? `<div class="u-from">${esc(other ?? `${AName()}, for you`)}</div>` : "";
        return `<div class="e user${it.from ? " kepler" : ""}${pinnedClass(it)}" data-id="${id}">${by}${timeTag(it)}${pinTag(it)}<div class="u-box">${it.text ? `<div>${esc(it.text)}</div>` : ""}${pics ? `<div class="u-imgs">${pics}</div>` : ""}${seen || files || old ? `<div class="u-files">${seen}${files}${old}</div>` : ""}</div>${it.queued ? '<div class="u-wait">Waiting for the step it is in…</div>' : ""}${promptPic(it.id)}</div>`;
      }
      case "text": {
        const shown = it.streaming ? "" : picsIn(it.text, read).map(picHTML).join(""); // the images it names, once it is whole
        return `<div class="e text${pinnedClass(it)}" data-id="${id}"><i class="tl"></i>${timeTag(it)}${it.streaming || it.said ? "" : pinTag(it) + forkTag()}<div class="md${it.streaming ? " caret" : ""}">${md(it.text)}</div>${shown ? `<div class="t-pics">${shown}</div>` : ""}</div>`;
      }
      // The model's thinking, when the API shows it; often it does not, and the block stays empty.
      case "thinking": return it.streaming ? `<div class="e thinking" data-id="${id}"><i class="tl"></i>Thinking…</div>`
        : it.text?.trim() ? `<details class="e thinking" data-id="${id}"><i class="tl"></i><summary>Thought</summary><div class="md">${md(it.text)}</div></details>`
        : `<div class="e thinking" data-id="${id}"><i class="tl"></i>Thought</div>`;
      case "tool": return toolNode(it);
      case "ask": return askNode(it);
      case "result": {
        // Its numbers, Draw and Read aloud on the line; its round's picture under it.
        return `<div class="e result${it.ok ? "" : " bad"}" data-id="${id}"><i class="tl"></i>${it.ok ? "Done" : `Stopped: ${esc(it.error ?? it.subtype)}`}${it.durationMs ? ` · ${(it.durationMs / 1000).toFixed(1)} s` : ""}${drawButton(it.id)}${sayHTML(it.id)}${drawnHTML(it.id)}</div>`;
      }
      case "note": return `<div class="e note" data-id="${id}"><i class="tl"></i>${esc(it.text)}</div>`;
      // A compaction (/compact, or the CLI's own as the context fills; assistant/sessionHost.js): a quiet divider across
      // the log — the tokens before it, the exact numbers on hover — and the summary it goes on from, folded under it.
      case "compaction": {
        const line = it.state === "running" ? '<span class="ag-spin"></span>Compacting the conversation…'
          : it.state === "failed" ? `Compaction failed${it.error ? `: ${esc(it.error)}` : ""}`
          : `Conversation compacted${it.preTokens ? ` — ${kilo(it.preTokens)} tokens before` : ""}${it.trigger === "auto" ? '<i class="cp-by">auto</i>' : ""}`;
        const n = (x) => Number(x).toLocaleString("en-US");
        const title = it.state !== "done" ? "" : [it.trigger === "auto" ? "Compacted automatically as the context filled" : it.trigger === "manual" ? "Compacted on /compact" : "Compacted",
          it.preTokens ? `${n(it.preTokens)}${it.postTokens ? ` → ${n(it.postTokens)}` : ""} tokens` : null, it.durationMs ? `${(it.durationMs / 1000).toFixed(1)} s` : null,
          it.at ? stampOf(it.at) : null].filter(Boolean).join(" · "); // over the node's own hover (nodeOf): its time too
        return `<div class="e compact ${esc(it.state)}" data-id="${id}"><div class="cp-line"${title ? ` title="${esc(title)}"` : ""}><span>${line}</span></div>${
          it.summary ? `<details class="cp-sum"><summary>The summary it goes on from</summary><div class="md">${md(it.summary)}</div></details>` : ""}</div>`;
      }
      default: return "";
    }
  }

  // ── drawing ──
  const nodes = new Map(); // id → its element in the log
  // Following the end. Whether it follows is state the reader sets — scrolled up, it stops; back at the end, it
  // follows again — not measured anew at
  // each update: a picture that loaded, an item drawn at its real height (content-visibility), the composer growing
  // moved the end with no update, and the next update found the log "not at the end" and stayed there for good.
  // Now every change of size, the log's or an item's, takes the end along while it follows.
  let following = true, lastTop = 0;
  const atEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 24;
  function toEnd() { log.scrollTop = log.scrollHeight; lastTop = log.scrollTop; }
  const follow = () => { if (following) toEnd(); };
  log.addEventListener("scroll", () => {
    if (atEnd()) following = true;
    else if (log.scrollTop < lastTop - 1) following = false; // up: his hand, the scrollbar, a key, a jump to an item
    lastTop = log.scrollTop;
  }, { passive: true });
  // The wheel says it before the scroll lands, so the next token does not pull the log back down.
  log.addEventListener("wheel", (e) => { if (e.deltaY < 0) following = false; }, { passive: true });
  const sizes = new ResizeObserver(follow);
  sizes.observe(log);
  new MutationObserver((ms) => {
    for (const m of ms) {
      for (const n of m.addedNodes) if (n.nodeType === 1) sizes.observe(n);
      for (const n of m.removedNodes) if (n.nodeType === 1) sizes.unobserve(n);
    }
  }).observe(log, { childList: true });
  const fragment = (html) => { const tpl = document.createElement("template"); tpl.innerHTML = html; return tpl.content; };
  // Its time on the hover, every item's.
  function nodeOf(it, read) {
    const node = fragment(nodeHTML(it, read).trim()).firstElementChild;
    if (node && it.at) node.title = stampOf(it.at);
    return node;
  }
  function place(it) {
    if (log.firstElementChild?.classList.contains("empty")) log.firstElementChild.remove();
    const node = nodeOf(it);
    const old = nodes.get(it.id);
    tails.delete(it.id);
    if (!node) { old?.remove(); nodes.delete(it.id); }
    else { if (old) old.replaceWith(node); else log.append(node); nodes.set(it.id, node); }
    if (node) { askPics(node); drawDiagrams(node); }
    follow();
    foldSoon();
  }
  // The whole session (a snapshot): built aside and put in at once — one layout for the whole transcript, not two per
  // item —, at the end; the items above the last ones get their real height once drawn (content-visibility), and the
  // sizes' observer takes the end along.
  function drawAll(list) {
    items.clear();
    nodes.clear();
    tails.clear();
    dirty.clear();
    const all = document.createDocumentFragment(), read = new Set();
    for (const it of list) {
      items.set(it.id, it);
      const pic = toolPic(it);
      if (pic) read.add(pic);
      const node = nodeOf(it, read);
      if (node) { nodes.set(it.id, node); all.append(node); }
    }
    log.replaceChildren(all);
    askPics(log);
    drawDiagrams(log);
    askRounds();
    if (!list.length) log.innerHTML = `<div class="empty">New session in ${esc(base(meta?.cwd))}. What should Claude do?</div>`;
    following = true;
    toEnd();
  }
  // What changed since (a delta snapshot): an item the log has is redrawn in its place, a new one goes at the end — all
  // at once, then the end taken along if the chat follows it (a reader at the end stays there; scrolled up, where they
  // read). A new one the delta lists before one the chat has (a gap's item a catch-up brought back: the delta keeps the
  // session's order) goes before that one, in the log and in items (the cache keeps that order), so the chat's order
  // stays the session's.
  function merge(list) {
    const ahead = new Map(); // a new item's id → the next item of the delta the chat has
    let next = null;
    for (let i = list.length - 1; i >= 0; i--) { if (items.has(list[i].id)) next = list[i].id; else if (next) ahead.set(list[i].id, next); }
    if (ahead.size) {
      const was = [...items], goes = new Map(); // the one it has → the new ones before it, in the delta's order
      for (const it of list) if (ahead.has(it.id)) goes.set(ahead.get(it.id), [...(goes.get(ahead.get(it.id)) ?? []), it]);
      items.clear();
      for (const [id, it] of was) { for (const n of goes.get(id) ?? []) items.set(n.id, n); items.set(id, it); }
    }
    const fresh = document.createDocumentFragment();
    for (const it of list) {
      items.set(it.id, it);
      dirty.delete(it.id);
      tails.delete(it.id);
      moving.delete(it.id);
      stopping.delete(it.id);
      const node = nodeOf(it), old = nodes.get(it.id), at = nodes.get(ahead.get(it.id));
      if (!node) { old?.remove(); nodes.delete(it.id); continue; }
      if (old) old.replaceWith(node); else if (at) at.before(node); else fresh.append(node);
      nodes.set(it.id, node);
    }
    if (fresh.childNodes.length && log.firstElementChild?.classList.contains("empty")) log.firstElementChild.remove();
    log.append(fresh);
    askPics(log);
    drawDiagrams(log);
    follow();
  }
  // Touch (the design's): the steps in a row fold into one line — "6 steps · Bash, Read" — a tap opens them; a running
  // or failed step and a sub-agent's card stay out of it. Focus view (any device, the toggle in the head): the owner's
  // prompts and Claude's words stay, and everything
  // between two of them — tool calls, sub-agents, thoughts, questions answered — is one quiet line, "7 tool calls —
  // Read, Edit, Bash", that opens on a click; running and failed ones fold too, the line says so. A question still
  // waiting for him is never folded (it is no step: the run ends before it), nor a step he can send to the background
  // (its button), a note, a compaction's divider or a turn's end. With Show timestamps a line where the day changes
  // stands before the first item of a day that shows (a folded run counts as its line). Laid anew after each change,
  // at most once a frame.
  // The pictures of the steps in a folded line stand small above it, a click on one shows it large.
  const openRuns = new Set(); // a run's first step id, opened
  const strips = new Map(); // a run's first step id → its strip: the same node goes back in as long as its pictures are the same
  let foldFrame = 0;
  function foldSoon() { if ((touch || view.focus || view.times) && !foldFrame) foldFrame = requestAnimationFrame(fold); }
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  function focusLine(run, b) {
    const its = run.map((n) => items.get(n.dataset.id)).filter(Boolean);
    const tools = its.filter((i) => i.kind === "tool"), asked = its.filter((i) => i.kind === "ask").length;
    const names = [...new Set(tools.map((i) => toolName(i.name)))];
    // A command in the background: its call done, its task running on or ended badly (item.task).
    const failed = tools.filter((i) => i.state === "error" || i.state === "stopped" || ["failed", "stopped"].includes(i.task?.state)).length;
    const live = tools.some((i) => i.state === "running" || i.agent?.state === "running" || i.task?.state === "running");
    const what = tools.length ? `${plural(tools.length, "tool call")}${asked ? ` · ${plural(asked, "question")}` : ""}` : asked ? plural(asked, "question") : "Thought";
    b.classList.toggle("running", live);
    b.classList.toggle("failed", failed > 0); // the phone's line shows ! for it, not ✓ (touch.css)
    b.innerHTML = `<i class="tl"></i><b>${what}</b>${names.length ? `<span>— ${esc(names.slice(0, 3).join(", "))}${names.length > 3 ? ", …" : ""}</span>` : ""}${
      live ? '<em class="st">running</em>' : ""}${failed ? `<em class="st bad">${failed} failed</em>` : ""}`;
  }
  function picStrip(first, run) {
    const own = new Map();
    for (const n of run) {
      const it = items.get(n.dataset.id), read = it && toolPic(it);
      if (read) own.set(read, read); else if (it?.shot) own.set(it.shot, shotName(it));
    }
    const html = [...own].map(([p, name]) => picHTML(p, { cls: "pv thumb", name })).join("");
    if (!html) return null;
    const sig = [...own.keys()].join("|"), had = strips.get(first);
    if (had?.sig === sig) {
      for (const img of had.node.querySelectorAll("img:not([src])")) if (pics.get(img.dataset.pic)) img.src = pics.get(img.dataset.pic); // came while it was out
      return had.node;
    }
    const node = Object.assign(document.createElement("div"), { className: "s-pics", innerHTML: html });
    node.dataset.first = first;
    strips.set(first, { sig, node });
    askPics(node);
    return node;
  }
  function fold() {
    foldFrame = 0;
    for (const f of log.querySelectorAll(":scope > .steps, :scope > .s-pics, :scope > .day")) f.remove();
    const step = view.focus ? (n) => n.matches(".e.tool, .e.answered, .e.thinking") && !n.querySelector("[data-bg]")
      : touch ? (n) => n.classList.contains("tool") && !n.querySelector(":scope > .ag") : () => false;
    let run = [];
    const close = () => {
      const done = view.focus ? run : run.filter((n) => !n.classList.contains("running") && !n.classList.contains("error"));
      if (done.length >= (view.focus ? 1 : 2)) {
        const first = done[0].dataset.id, open = openRuns.has(first);
        const b = document.createElement("button");
        b.type = "button";
        b.className = `e steps${open ? " open" : ""}`;
        b.dataset.fold = first;
        b.setAttribute("aria-expanded", String(open));
        if (view.focus) focusLine(done, b);
        else {
          const names = [...new Set(done.map((n) => n.querySelector(".t-head b")?.textContent).filter(Boolean))];
          b.innerHTML = `<b>${done.length} steps</b><span>${esc(names.slice(0, 3).join(", "))}${names.length > 3 ? ", …" : ""}</span>`;
        }
        const ats = done.map((n) => items.get(n.dataset.id)?.at).filter(Boolean);
        if (ats.length) b.title = ats.length > 1 ? `${stampOf(ats[0])} – ${clockOf(ats.at(-1))}` : stampOf(ats[0]);
        const strip = open ? null : picStrip(first, done);
        if (strip) done[0].before(strip);
        done[0].before(b);
        for (const n of run) n.classList.toggle("folded", !open && done.includes(n));
      } else for (const n of run) n.classList.remove("folded");
      run = [];
    };
    for (const n of [...log.children]) {
      if (step(n)) run.push(n);
      else { n.classList.remove("folded"); close(); }
    }
    close();
    if (!view.times) return;
    let day = null;
    for (const n of [...log.children]) {
      const at = n.classList.contains("folded") ? null : items.get(n.dataset.fold ?? n.dataset.first ?? n.dataset.id)?.at;
      if (!at || dayOf(at) === day) continue;
      day = dayOf(at);
      const d = document.createElement("div");
      d.className = "day";
      d.textContent = dayLabel(at);
      n.before(d);
    }
  }
  log.addEventListener("click", (e) => {
    const f = e.target.closest("[data-fold]");
    if (!f) return;
    if (openRuns.has(f.dataset.fold)) openRuns.delete(f.dataset.fold); else openRuns.add(f.dataset.fold);
    fold();
  });
  // An item folded away (the agents' chip goes to one): its run opened first, so it can be shown.
  function reveal(id) {
    const node = nodes.get(id);
    if (!node?.classList.contains("folded")) return node;
    let first = node;
    while (first.previousElementSibling && !first.previousElementSibling.classList.contains("steps")) first = first.previousElementSibling;
    openRuns.add(first.dataset.id);
    fold();
    return node;
  }
  // The words at the top of the view stay where they stand when the view changes under them (Focus on or off);
  // following the end, it stays at the end. Set again over the next two frames: the steps that come into view only then
  // get their real height (content-visibility), and unfolded they moved the words 130 px down (measured headless).
  function keepPlace(change) {
    if (following) { change(); toEnd(); return; }
    const top = log.getBoundingClientRect().top;
    const anchor = [...log.querySelectorAll(":scope > .e.user, :scope > .e.text")].find((n) => n.getBoundingClientRect().bottom > top);
    const was = anchor?.getBoundingClientRect().top;
    change();
    if (!anchor) return;
    const fix = () => { log.scrollTop += anchor.getBoundingClientRect().top - was; lastTop = log.scrollTop; };
    fix();
    requestAnimationFrame(() => { fix(); requestAnimationFrame(fix); });
  }
  function drawView() {
    $("focusView").setAttribute("aria-pressed", String(view.focus));
    $("showTimes").setAttribute("aria-pressed", String(view.times));
    log.classList.toggle("times", view.times);
  }
  $("focusView").addEventListener("click", () => {
    view.focus = !view.focus;
    keepView();
    drawView();
    keepPlace(fold);
  });
  $("showTimes").addEventListener("click", () => {
    view.times = !view.times;
    keepView();
    keepPlace(() => { drawView(); fold(); });
  });

  // ── pins (bookmarks, to find a reply of an hour-long session again): ☆ on one of the owner's prompts or
  // Claude's replies pins it — the server keeps it by the session's id (assistant/sessionBookmarks.js), so a restart and a
  // resume keep it, and every tab on the session gets the new list ("bookmarks"). ★ N in the head lists them in the
  // chat's order, their first words and time; a click goes to one and flashes it. One whose item is not in the chat
  // any more stays listed, dimmed, to be taken off: a resume reads back only what follows a compaction, and a Copilot
  // session's history comes back under new ids (ACP keeps none). ──
  const marksPop = $("marksPop");
  const pinnedClass = (it) => (marks.has(it.id) ? " pinned" : "");
  const pinTag = (it) => `<button type="button" class="pin" data-pin aria-pressed="${marks.has(it.id)}" title="${marks.has(it.id) ? "Unpin" : "Pin this message"}" aria-label="${marks.has(it.id) ? "Unpin" : "Pin this message"}"></button>`;
  // Fork from here (assistant/sessionHost.js fork): beside the pin on a reply — a new session with the
  // conversation up to it opens, this one goes on as it is. Claude's sessions only.
  const forkTag = () => (onAcp() ? "" : '<button type="button" class="fork" data-fork title="Fork from here: a new session with the conversation up to this reply" aria-label="Fork from here"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.6"/><circle cx="11.5" cy="3.5" r="1.6"/><circle cx="8" cy="12.5" r="1.6"/><path d="M4.5 5.1v1.2c0 1.8 3.5 2 3.5 4.6M11.5 5.1v1.2c0 1.8-3.5 2-3.5 4.6"/></svg></button>');
  function markNode(id) {
    const node = nodes.get(id), b = node?.querySelector(":scope > .pin");
    if (!b) return;
    const on = marks.has(id);
    node.classList.toggle("pinned", on);
    b.setAttribute("aria-pressed", String(on));
    b.title = on ? "Unpin" : "Pin this message";
    b.setAttribute("aria-label", b.title);
  }
  function setMarks(list) {
    const was = new Set(marks.keys());
    marks.clear();
    for (const p of list) marks.set(p.id, p);
    for (const id of new Set([...was, ...marks.keys()])) markNode(id);
    drawMarks();
  }
  const sorted = () => [...marks.values()].sort((a, b) => Date.parse(a.at ?? a.pinnedAt) - Date.parse(b.at ?? b.pinnedAt));
  const whenOf = (at) => (!at ? "" : dayOf(at) === dayOf(Date.now()) ? clockOf(at) : `${new Date(at).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}, ${clockOf(at)}`);
  function drawMarks() {
    const b = $("marks");
    b.hidden = !marks.size;
    $("marksN").textContent = String(marks.size);
    b.title = `${plural(marks.size, "pinned message")}: a click lists them`;
    if (!marks.size) { showMarks(false); return; }
    if (marksPop.hidden) return;
    const live = !log.classList.contains("ro");
    marksPop.innerHTML = `<div class="mk-h">Pinned</div>${sorted().map((p) => {
      const here = items.has(p.id), who = p.kind === "user" ? (items.get(p.id)?.from === "kepler" ? AName() : "You") : "Claude";
      return `<div class="mk-row${here ? "" : " gone"}"><button type="button" class="mk-go" data-mark="${esc(p.id)}"${here ? "" : ' disabled title="Not in this chat as it was read back"'}>
        <span class="mk-m">${who}${p.at ? ` · ${esc(whenOf(p.at))}` : ""}${here ? "" : " · not in this chat"}</span><span class="mk-t">${esc(p.text || (p.kind === "user" ? "Screenshot" : "…"))}</span></button>${
        live ? `<button type="button" class="mk-x" data-unmark="${esc(p.id)}" title="Unpin" aria-label="Unpin">×</button>` : ""}</div>`;
    }).join("")}`;
  }
  function showMarks(open) {
    marksPop.hidden = !open;
    $("marks").setAttribute("aria-expanded", String(open));
    if (open) { drawMarks(); marksPop.querySelector(".mk-go:not(:disabled)")?.focus(); }
  }
  // To an item: its run opened if it is folded, in the middle of the view — set again over the next two frames, the
  // items between come into view only then and get their real height (content-visibility) —, flashed once.
  function jump(id) {
    const node = reveal(id);
    if (!node) return;
    following = false;
    const center = () => node.scrollIntoView({ block: "center" });
    center();
    requestAnimationFrame(() => { center(); requestAnimationFrame(center); });
    node.classList.remove("flash");
    void node.offsetWidth;
    node.classList.add("flash");
    clearTimeout(node.flashT);
    node.flashT = setTimeout(() => node.classList.remove("flash"), 1800); // not animationend: reduced motion runs none
  }
  $("marks").addEventListener("click", () => showMarks(marksPop.hidden));
  $("diffView").addEventListener("click", () => diffs.toggle());
  $("asideView").addEventListener("click", () => aside.toggle());
  // Ctrl+Shift+D (D for diff) from anywhere in this chat, the composer too; taken from VS Code's Run and Debug here.
  document.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey || e.key.toLowerCase() !== "d" || !ours(document.activeElement) || !meta?.key) return;
    e.preventDefault();
    e.stopPropagation();
    diffs.toggle();
  });
  marksPop.addEventListener("click", (e) => {
    const off = e.target.closest("[data-unmark]");
    if (off) { post({ type: "pin", id: off.dataset.unmark, pinned: false }); return; }
    const go = e.target.closest("[data-mark]");
    if (go && !go.disabled) { showMarks(false); jump(go.dataset.mark); }
  });
  document.addEventListener("mousedown", (e) => { if (!marksPop.hidden && !marksPop.contains(e.target) && !$("marks").contains(e.target)) showMarks(false); });
  // Read aloud: a turn's Done line asks the assistant to sum the turn up and say it (assistant/sessionReadout.js), played
  // here — on the PC or on the phone, where it was clicked. What it said plays again from here, and stands under the
  // line; a click while it plays stops it.
  const said = new Map(); // result id → { busy: true } while the assistant sums up, then { text, url }
  const voice = new Audio();
  let saying = null, unlocked = false; // the result id playing; whether the phone's WebView let this player play
  const SAY_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6h2.5l3.5-3v10l-3.5-3h-2.5z M11 5.5a3.5 3.5 0 0 1 0 5 M12.8 3.8a6 6 0 0 1 0 8.4"/></svg>';
  const STOP_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5h7v7h-7z"/></svg>';
  // A WAV of no samples: played within the click, it unlocks the player for the speech that comes seconds later (the
  // app's WebView plays media only on a gesture, and only the first play of a player needs one).
  const SILENCE = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";
  // ── a round drawn (assistant/roundSketch.js): Draw on a turn's Done line has the assistant draw what the round did as
  // one picture, kept with the round. A Done line's round is the last round whose prompt comes before it — as the host
  // finds it when it draws (sessionHost roundAt): a session read back after a restart has no Done lines in its history,
  // and walking back to the previous one went to the session's start and took an old round's picture (live
  // 2026-12-15). Its picture shows under the round's last Done line; a round read back without one, under its prompt.
  // The rounds come with their list: asked once a session is drawn, again when a round says it has a new picture. ──
  const DRAW_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3.5h11v9h-11z M4.5 10.5l2.5-3 2 2 1.5-1.5 1.5 2.5"/></svg>';
  const ROUND_PICS = "round-pics"; // this chat's ask for the rounds list (the diff viewer asks its own)
  let roundStarts = new Set();  // every kept round's prompt id
  const roundPics = new Map();  // a round's prompt id → { n, sketch: { path, caption, at } }, the rounds drawn
  const drawing = new Map();    // result id → { busy: true } while it is drawn | { error }
  // The Done lines there were when the rounds list last came. A later one may belong to a round the list does not know
  // yet (a new prompt after the last ask): it would take the round before's picture, shown twice (live 2026-12-17). It
  // shows none until the list, asked again with it, says which round it ends.
  let roundsSeen = new Set();
  const askRounds = () => { if (meta?.key && !offline) post({ type: "rounds", req: ROUND_PICS }); };
  const roundPicHTML = ({ sketch }) => {
    const p = picKey(sketch.path);
    return pics.get(p) === null ? "" : `<div class="t-pics"><img class="pv rpic" data-pic="${esc(p)}"${pics.get(p) ? ` src="${pics.get(p)}"` : ""} alt="${esc(sketch.caption)}" title="${esc(sketch.caption)}"></div>`;
  };
  // The prompt id of the round a Done line belongs to; null before the rounds came, or before the first kept round.
  function roundOf(resultId) {
    const list = [...items.values()];
    for (let i = list.findIndex((x) => x.id === resultId); i >= 0; i--) if (roundStarts.has(list[i].id)) return list[i].id;
    return null;
  }
  // A round's last Done line: the last result after its prompt before the next round's; null when it has none.
  function resultOf(promptId) {
    let on = false, last = null;
    for (const x of items.values()) {
      if (x.id === promptId) { on = true; continue; }
      if (!on) continue;
      if (roundStarts.has(x.id)) break;
      if (x.kind === "result") last = x.id;
    }
    return last;
  }
  function drawButton(resultId) {
    if (offline) return "";
    return drawing.get(resultId)?.busy ? `<button type="button" class="draw" disabled title="${esc(AName())} draws what this round did"><span class="ag-spin"></span>Drawing…</button>`
      : `<button type="button" class="draw" data-draw title="${esc(AName())} draws what this round did, as one picture">${DRAW_ICON}${roundsSeen.has(resultId) && roundPics.has(roundOf(resultId)) ? "Draw again" : "Draw"}</button>`;
  }
  function drawnHTML(resultId) {
    const error = drawing.get(resultId)?.error, round = roundsSeen.has(resultId) ? roundOf(resultId) : null, pic = round && roundPics.get(round);
    return `${error ? `<div class="draw-err">Not drawn: ${esc(error)}</div>` : ""}${pic && resultOf(round) === resultId ? roundPicHTML(pic) : ""}`;
  }
  const promptPic = (id) => (roundPics.has(id) && !resultOf(id) ? roundPicHTML(roundPics.get(id)) : "");
  const replace = (id) => { const it = id && items.get(id); if (it && nodes.has(id)) place(it); }; // its node drawn anew in its place
  function tookRounds(d) {
    if (d.key !== meta?.key || d.error) return;
    const starts = new Set((d.rounds ?? []).map((r) => r.promptId).filter(Boolean));
    const moved = starts.size !== roundStarts.size || [...starts].some((id) => !roundStarts.has(id));
    roundStarts = starts;
    const had = new Map(roundPics);
    roundPics.clear();
    for (const r of d.rounds ?? []) if (r.sketch && r.promptId) roundPics.set(r.promptId, { n: r.n, sketch: r.sketch });
    const results = [...items.values()].filter((it) => it.kind === "result").map((it) => it.id);
    const fresh = results.filter((id) => !roundsSeen.has(id));
    roundsSeen = new Set(results);
    // Rounds that came or went move every Done line's round: all of them again (once a list); else the changed pictures'
    // and the Done lines new since the last list.
    if (moved) { for (const it of items.values()) if (it.kind === "result" || roundPics.has(it.id) || had.has(it.id)) replace(it.id); return; }
    for (const id of fresh) replace(id);
    for (const id of new Set([...had.keys(), ...roundPics.keys()])) {
      if (had.get(id)?.sketch.path === roundPics.get(id)?.sketch.path) continue;
      replace(id);
      replace(resultOf(id));
    }
  }
  function drawRound(resultId) {
    drawing.set(resultId, { busy: true });
    replace(resultId);
    post({ type: "drawRound", id: resultId });
  }
  function drew({ key, id, promptId, n, sketch, error }) {
    if (key !== meta?.key || !drawing.get(id)?.busy) return;
    if (error) drawing.set(id, { error });
    else { drawing.delete(id); roundStarts.add(promptId); roundPics.set(promptId, { n, sketch }); roundsSeen.add(id); roundsSeen.add(resultOf(promptId)); replace(promptId); replace(resultOf(promptId)); }
    replace(id);
  }
  function sayHTML(id) {
    const s = said.get(id), on = saying === id;
    const [inner, title] = s?.busy ? [`<span class="ag-spin"></span>${esc(AName())} sums up…`, `${esc(AName())} sums this turn up for you`]
      : on ? [`${STOP_ICON}Stop`, "Stop reading"]
      : [`${SAY_ICON}${s ? "Again" : "Read aloud"}`, s ? "Hear it again" : `${esc(AName())} sums this turn up and reads it to you`];
    return `<button type="button" class="say${on ? " on" : ""}" data-say${s?.busy ? " disabled" : ""} title="${title}">${inner}</button>${s?.text ? `<div class="said">${esc(s.text)}</div>` : ""}`;
  }
  // The whole Done line again: its Draw and picture keep their places.
  function drawSay(id) {
    replace(id);
  }
  function hush() {
    const was = saying;
    if (!was) return;
    saying = null;
    voice.pause();
    drawSay(was);
  }
  function play(id) {
    hush();
    talk.cut();
    saying = id;
    voice.src = said.get(id).url;
    voice.play().catch((e) => {
      if (e.name === "AbortError") return; // stopped, or another one started, before it began
      if (saying === id) { saying = null; drawSay(id); }
      showError(`The summary could not be played: ${e.message}`);
    });
    drawSay(id);
  }
  voice.addEventListener("ended", () => { const was = saying; saying = null; if (was) drawSay(was); });
  function say(id) {
    if (saying === id) { hush(); return; }
    const s = said.get(id);
    if (s?.busy) return;
    if (s) { play(id); return; }
    if (!unlocked && !saying) { unlocked = true; voice.src = SILENCE; voice.play().catch(() => {}); }
    said.set(id, { busy: true });
    drawSay(id);
    post({ type: "readout", id });
  }
  function readOut({ key, id, text, audio, error }) {
    if (!said.get(id)?.busy) return;
    if (error || key !== meta?.key) {
      said.delete(id);
      drawSay(id);
      if (error && key === meta?.key) showError(`Read aloud: ${error}`);
      return;
    }
    const bytes = Uint8Array.from(atob(audio), (c) => c.charCodeAt(0));
    said.set(id, { text, url: URL.createObjectURL(new Blob([bytes], { type: audio.startsWith("UklGR") ? "audio/wav" : "audio/mpeg" })) });
    play(id);
  }
  // Deltas come per token (the host gathers them a little): a streaming text redraws at most ten times a second and
  // only from its last clean break on (grow); its final item draws whole at once. Nothing while the page is hidden.
  const dirty = new Set();
  let redrawTimer = 0, redrawnAt = 0, onScreen = true;
  function redrawSoon(id) {
    if (id) dirty.add(id);
    if (redrawTimer || !onScreen || !dirty.size) return;
    redrawTimer = setTimeout(() => requestAnimationFrame(redraw), Math.max(0, redrawnAt + 100 - Date.now()));
  }
  function redraw() {
    redrawTimer = 0;
    if (!onScreen) return; // drawn when it shows again
    redrawnAt = Date.now();
    for (const d of dirty) { const it = items.get(d); if (it) grow(it); }
    dirty.clear();
  }
  // Where md() starts afresh: after the last blank line outside a code fence, from a point known to be such. What
  // stands before renders the same alone as with the rest after it.
  function cleanBreak(text, from) {
    let cut = from, fence = null;
    for (let at = from, nl; (nl = text.indexOf("\n", at)) >= 0; at = nl + 1) {
      const line = text.slice(at, nl);
      if (fence) { if (line.trim().startsWith(fence)) fence = null; }
      else if ((fence = /^\s*(```|~~~)/.exec(line)?.[1] ?? null)) continue;
      else if (!line.trim()) cut = nl + 1;
    }
    return cut;
  }
  // A streaming text in place: the blocks after its last clean break drawn anew, the ones before it kept. A streaming
  // thought shows no text, so it waits for its final item.
  const tails = new Map(); // text id → { cut, kept }: where its redrawn tail starts, how many blocks stand before it
  function grow(it) {
    if (it.kind === "thinking" && it.streaming) return;
    const box = it.kind === "text" && it.streaming ? nodes.get(it.id)?.querySelector(".md") : null;
    if (!box) { place(it); return; }
    let t = tails.get(it.id) ?? { cut: 0, kept: 0 };
    while (box.children.length > t.kept) box.lastElementChild.remove();
    const cut = cleanBreak(it.text, t.cut);
    if (cut > t.cut) {
      box.append(fragment(md(it.text.slice(t.cut, cut))));
      t = { cut, kept: box.children.length };
      tails.set(it.id, t);
    }
    box.append(fragment(md(it.text.slice(cut))));
    follow();
  }

  const STATUS = { idle: "Ready", working: "Working", waiting: "Needs you", ended: "Ended", gone: "Gone" };
  function drawMeta() {
    const m = meta ?? {};
    $("diffView").hidden = $("asideView").hidden = !m.key;
    diffs.setKey(m.key ?? null); // another session in this chat: its own rounds
    aside.setKey(m.key ?? null);
    $("where").textContent = [m.repo || (m.cwd ? base(m.cwd) : null), onAcp() ? providerLabel(m.provider) : null, m.model ?? "model from your settings", m.sessionId ? m.sessionId.slice(0, 8) : null].filter(Boolean).join(" · ");
    $("title").textContent = m.title || "New session";
    msg.placeholder = `Message ${onAcp() ? providerLabel(m.provider).replace(/^GitHub /, "") : "Claude"}…${touch ? "" : " (Ctrl+V pastes a screenshot)"}`;
    const status = offline ? "offline" : m.status ?? "idle";
    drawPill();
    // Claude: what the session would cost on the API; Copilot bills premium requests, the model's multiplier per prompt.
    $("cost").textContent = onAcp() ? (m.requests ? `${+m.requests.toFixed(2)} req` : "") : m.costUsd ? `$${m.costUsd.toFixed(2)}` : "";
    $("cost").title = onAcp() ? "Premium requests this session: the model's multiplier per prompt" : "What this session would cost on the API; on the subscription it counts against the usage limit";
    // How full the context window is (assistant/sessionHost.js readContext): amber from 70 %, red from
    // 90 % — the CLI compacts as it nears the end.
    const ctx = onAcp() ? null : m.context;
    $("ctx").hidden = !ctx;
    if (ctx) {
      $("ctx").innerHTML = `${ctx.percent}%<span> context</span>`;
      $("ctx").className = `ctx${ctx.percent >= 90 ? " full" : ctx.percent >= 70 ? " warn" : ""}`;
      $("ctx").title = `Context window: ${ctx.tokens.toLocaleString("en-US")} of ${ctx.max.toLocaleString("en-US")} tokens in use — the CLI compacts the conversation as it nears the end`;
    }
    drawCfg();
    const live = !offline && status !== "ended" && status !== "gone";
    log.classList.toggle("ro", !live || !m.sessionId); // no pins: the server cannot keep them (no transcript yet, or gone)
    const busy = status === "working" || status === "waiting";
    $("stop").hidden = !busy || !live;
    drawHint();
    $("end").hidden = !!m.owner; // the assistant's own is kept for good
    msg.disabled = $("send").disabled = $("cfg").disabled = $("attach").disabled = $("end").disabled = !live;
    if (!live) showPop(false);
    talk.setMeta(meta, live);
    mic.disabled = (!live && dictation === "idle") || talk.listening(); // hands-free listens already
    const banner = offline ? "The Kepler server is not reachable. Reconnecting…"
      : status === "gone" ? "The server no longer runs this session: it restarted, or the session was ended. Its transcript stays."
      : status === "ended" ? "This session has ended. Its transcript stays." : "";
    $("banner").hidden = !banner;
    $("bannerText").textContent = banner;
    $("resume").hidden = offline || !m.sessionId;
    drawIde();
    if (pane == null) vscode.setState({ ...(vscode.getState() ?? {}), meta: m.key ? { key: m.key, provider: m.provider, sessionId: m.sessionId, cwd: m.cwd, title: m.title } : null });
  }

  // The head's pill: the session's state — drawn from the page's cache (restore) or catching up (its bar shows), quietly
  // "Updating…", and "Not live" once a catch-up got no answer, whatever state the chat had.
  // While it works: for how long (the official extension's working line), and an API retry the CLI waits out
  // (assistant/sessionHost.js meta.retry) — a retrying turn looked hung.
  function drawPill() {
    const status = offline ? "offline" : meta?.status ?? "idle", updating = stale || !bar.hidden, pill = $("status");
    const working = !offline && !notLive && !updating && status === "working", r = working ? meta?.retry : null;
    pill.className = `pill ${!offline && (notLive || updating) ? "stale" : r ? "retry" : status}`;
    pill.textContent = offline ? "Offline" : notLive ? "Not live" : updating ? "Updating…" : r ? `Retry ${r.attempt}/${r.max}`
      : working && meta?.since ? `${STATUS.working} · ${clock(Date.now() - Date.parse(meta.since))}` : STATUS[status] ?? status;
    pill.title = offline ? "" : notLive ? "The server has not answered: this may be behind until the session's next word"
      : stale ? "As this device kept it: the server's answer is on its way" : updating ? "Catching up: what changed meanwhile is on its way"
      : r ? `The API answered ${r.status ?? "nothing"}${r.error ? ` (${r.error})` : ""}: Claude Code tries again${r.delayMs ? ` in ${Math.round(r.delayMs / 1000)} s` : ""}` : "";
  }
  setInterval(() => { if (!document.hidden && meta?.status === "working") drawPill(); }, 1000);

  // Whether Escape stops a running turn (kepler.escapeStopsClaude, the extension says it: prefs): off unless it says so —
  // the phone and a browser have no such setting. Off, Escape only closes what is open; the Stop button stops.
  let escapeStops = false;
  // The composer's line: what the keys do now — Ctrl+B while a command or sub-agent runs in the foreground.
  function drawHint() {
    $("stop").title = escapeStops ? "Stop (Esc)" : "Stop";
    const status = offline ? "offline" : meta?.status ?? "idle", busy = status === "working" || status === "waiting";
    const bg = busy && liveClaude() && [...items.values()].some(fgTask);
    $("hint").textContent = busy ? `${escapeStops ? "Esc stops · " : ""}${bg ? "Ctrl+B to the background · " : ""}Enter sends into the running turn` : `Enter sends · Shift+Enter new line${onAcp() ? "" : " · / commands"}`;
  }

  function showError(text) {
    const el = $("err");
    el.textContent = text;
    el.hidden = false;
    clearTimeout(showError.t);
    showError.t = setTimeout(() => { el.hidden = true; }, 8000);
  }

  window.addEventListener("message", ({ data: m }) => {
    if (m.pane !== undefined && m.pane !== pane) return; // another pane's
    // A session's stream speaks with its key (assistant/orbitHost.js): what comes of another — the one the host still
    // follows as this chat was drawn from the cache for this one (restore) — is not this one's. Its init switches it.
    if (m.key && STREAMED.has(m.type) && m.key !== meta?.key) return;
    if (notLive && STREAMED.has(m.type)) { notLive = false; drawPill(); } // its stream speaks: live again
    switch (m.type) {
      case "init":
        // The same session under another key (Kepler started again): its voice stays the app's, which could not take it up again unseen.
        if (m.meta?.key !== meta?.key) { const same = !!meta?.sessionId && m.meta?.sessionId === meta.sessionId; switchedTo(); talk.switched(same); }
        meta = m.meta?.key === meta?.key ? { ...meta, ...m.meta } : m.meta; // the cache's model and cost stay until the snapshot
        offline = false;
        if (meta?.key) syncStart(); // its stream starts (again): its snapshot follows
        drawMeta();
        break;
      case "snapshot": {
        // Only what came after what this chat has (the host's stream again after a rest, or the page's
        // cache): taken into the log as it stands. One from beyond what it has (a down batch lost on the way, another
        // session's in between): the whole session instead.
        const delta = m.data.since != null;
        if (delta && m.data.since > rev) { lacks(); break; }
        asked = false;
        offline = false;
        stale = false;
        syncEnd();
        meta = { ...meta, ...m.data.meta };
        marks.clear();
        for (const p of m.data.bookmarks) marks.set(p.id, p);
        if (delta) merge(m.data.items);
        else {
          drawAll(m.data.items);
          from = null;
          // Its "Earlier messages": the item that stood first stays in sight, the ones before it above.
          const at = anchor && nodes.get(anchor);
          if (at) { following = false; at.scrollIntoView({ block: "start" }); lastTop = log.scrollTop; }
          anchor = null;
        }
        rev = m.data.rev ?? rev;
        drawEarlier();
        if (shownAgent) { if (items.get(shownAgent)?.agent) drawPanel(); else closeAgent(); }
        drawAgents();
        drawMeta();
        drawMarks();
        foldSoon();
        askCommands();
        keepSoon();
        if (m.data.unsaid) talk.missed(m.data.unsaid);
        break;
      }
      case "meta": meta = { ...meta, ...m.data }; drawMeta(); keepSoon(); if (m.data.rev > rev) lacks(); break;
      // The session's slash commands (asked by askCommands, or changed mid-session): the ones of the session shown.
      // None (the ask failed): asked again with the next snapshot.
      case "commands":
        if (m.data.key !== meta?.key) break;
        if (!m.data.commands) { commandsKey = null; break; }
        commands = [...m.data.commands].sort((a, b) => a.name.localeCompare(b.name));
        if (document.activeElement === msg) drawSlash(true);
        drawGhost();
        break;
      case "bookmarks": setMarks(m.data); break;
      // The round's diff (media/diff.js): its host's answers, and a round that began or ended.
      case "sessionMap": case "roundReview": case "reviewOk": diffs.onMessage(m); break;
      case "rounds": case "roundFiles": case "roundFile": case "round":
        if (m.type === "rounds" && m.req === ROUND_PICS) tookRounds(m.data);
        else if (m.type === "round" && m.data?.sketch && m.data.key === meta?.key) askRounds();
        diffs.onMessage(m);
        break;
      case "roundSketch": drew(m.data); break;
      case "aside": aside.onMessage(m); break;
      case "item":
        diffs.onItem(m.data);
        aside.refresh();
        moving.delete(m.data.id);
        stopping.delete(m.data.id);
        if (m.data.rev === rev + 1) rev = m.data.rev;
        else if (m.data.rev > rev) lacks();
        talk.onItem(m.data, items.get(m.data.id));
        items.set(m.data.id, m.data); dirty.delete(m.data.id); place(m.data);
        keepSoon();
        if (m.data.kind === "tool") drawHint();
        // A round ended: the rounds list again, so its Done line finds its own round (and no picture of the one before).
        if (m.data.kind === "result" && roundPics.size) askRounds();
        if (m.data.agent) { if (shownAgent === m.data.id) drawPanel(); drawAgents(); }
        break;
      // A streaming text or thought grows: the chat, and the diff's live flow (its thought as it is thought).
      case "delta": { const it = items.get(m.data.id); if (it) { it.text += m.data.text; redrawSoon(it.id); diffs.onItem(it); } break; }
      // Its stream ran on while the page was away (assistant/orbitHost.js show): what it sent up to rev is all there is, and
      // some of it may have gone into a connection that was dead already.
      case "current": offline = false; if (m.rev > rev) lacks(); else syncEnd(); drawMeta(); break;
      case "gone": meta = { ...meta, status: "gone" }; stale = false; syncEnd(); drawMeta(); break;
      case "offline": offline = true; syncEnd(); drawMeta(); break;
      // The tab (or the orbit around this chat) hidden or shown again (extension.js).
      case "visible": case "orbit:visible": onScreen = m.visible !== false; redrawSoon(); break;
      // The page in front again (media/host-client.js): a chat on screen with a live session catches up —
      // its host starts its stream again or says it is current. One out of sight (the list shows, a pane the desk
      // closed) catches up when it is bound again (init).
      case "resumed":
        if (meta?.key && !offline && meta.status !== "ended" && meta.status !== "gone" && $("chat").getClientRects().length) syncStart();
        break;
      // A refusal of the host's (a move to the background among them): what was on its way is drawn as it was.
      case "error":
        showError(m.error);
        if (chromeWant !== null) { chromeWant = null; if (!pop.hidden) drawPop(); }
        for (const id of moving) { moving.delete(id); if (items.get(id)) place(items.get(id)); }
        for (const id of stopping) { stopping.delete(id); if (items.get(id)) place(items.get(id)); }
        break;
      case "image":
        pics.set(m.path, m.data ?? null);
        for (const img of root.querySelectorAll("[data-pic]")) if (img.dataset.pic === m.path) { if (m.data) img.src = m.data; else if (img.closest(".m-list")) img.outerHTML = `<span class="m-gone">${esc(m.error)}</span>`; else img.remove(); }
        viewer.refresh();
        break;
      case "dictation": dictated(m); break;
      case "readout": readOut(m.data); break;
      case "talk": talk.onTalk(m.data); break;
      case "speakers": speakers = m.data; drawSpeakers(); break;
      case "ide": ide = m.context; drawIde(); break;
      case "prefs":
        escapeStops = !!m.escapeStopsClaude;
        if (m.assistantName) window.keplerAssistantName = m.assistantName;
        drawHint();
        break;
      case "attached": for (const f of m.files) if (!attached.files.includes(f)) attached.files.push(f); drawTray(); msg.focus(); break;
      case "models": otherModels[m.provider] = m.error ? { error: m.error } : m.models; if (!pop.hidden) drawPop(); break;
    }
  });

  // ── attachments: screenshots pasted into the message go as images; files attached go by path, Claude reads them ──
  const tray = $("tray");
  const attached = { images: [], files: [] }; // images: { mediaType, data, thumb }; files: absolute paths
  function drawTray() {
    tray.hidden = !attached.images.length && !attached.files.length;
    tray.innerHTML = attached.images.map((img, i) => `<div class="att img"><img src="${esc(img.thumb)}" alt="Screenshot ${i + 1}"><button type="button" class="x" data-rm="images:${i}" aria-label="Remove the screenshot">×</button></div>`).join("")
      + attached.files.map((f, i) => `<div class="att"><span class="ext">${esc((/\.([a-z0-9]{1,5})$/i.exec(f)?.[1] ?? "file").toUpperCase())}</span><span class="name" title="${esc(f)}">${esc(base(f))}</span><button type="button" class="x" data-rm="files:${i}" aria-label="Remove ${esc(base(f))}">×</button></div>`).join("");
  }
  // The API scales an image down to 1568 px on its long side anyway: done here, the message stays small. A PNG keeps a
  // screenshot's text sharp; one still near the API's 5 MB goes as JPEG.
  async function shrink(file) {
    const bmp = await createImageBitmap(file);
    const draw = (max, type, quality) => {
      const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
      const c = document.createElement("canvas");
      c.width = Math.round(bmp.width * k);
      c.height = Math.round(bmp.height * k);
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      return c.toDataURL(type, quality);
    };
    let url = draw(1568, "image/png");
    if (url.length > 6_000_000) url = draw(1568, "image/jpeg", 0.9); // ~4.5 MB once decoded
    const [, mediaType, data] = /^data:([^;]+);base64,(.*)$/.exec(url);
    return { mediaType, data, thumb: draw(200, "image/jpeg", 0.8) };
  }
  // Pictures into the message, as a pasted screenshot goes: shrunk, in the tray.
  async function attachImages(files) {
    for (const f of files) {
      try { attached.images.push(await shrink(f)); } catch (err) { showError(`The picture could not be read: ${err.message}`); }
    }
    drawTray();
  }
  msg.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.items ?? [])].filter((i) => i.kind === "file" && i.type.startsWith("image/")).map((i) => i.getAsFile());
    if (!files.length) return; // text pastes as text
    e.preventDefault();
    attachImages(files);
  });
  tray.addEventListener("click", (e) => {
    const rm = e.target.closest("[data-rm]")?.dataset.rm;
    if (!rm) return;
    const [list, i] = rm.split(":");
    attached[list].splice(Number(i), 1);
    drawTray();
    msg.focus();
  });
  $("attach").addEventListener("click", () => post({ type: "attach" }));

  // ── what the editor shows (kepler.attachSelection / kepler.attachOpenFile): the
  // extension follows the last file editor and its selection and tells the chat (message "ide": { path, selection:
  // { startLine, endLine, text } | null }, or null). A quiet chip says what goes along with the next message —
  // "file.ts:12-30", or "file.ts" — × or a click on it leaves it out of this one message, a click again takes it along.
  // It rides with the message as the attachments do (send → /messages → sessionHost ideBlock). Only where VS Code tells
  // the chat (a browser's or the phone's never hears it), Claude sessions only. ──
  const ideEl = $("ide"), ideName = $("ideName");
  let ide = null, ideOut = false;
  function drawIde() {
    const status = meta?.status ?? "idle";
    ideEl.hidden = !ide || onAcp() || offline || status === "ended" || status === "gone";
    if (ideEl.hidden) return;
    const sel = ide.selection;
    ideEl.classList.toggle("out", ideOut);
    ideName.innerHTML = `${ideIcon(!!sel)}<span>${esc(ideWhat(ide.path, sel?.startLine, sel?.endLine))}</span>`;
    ideName.setAttribute("aria-pressed", String(!ideOut));
    ideName.title = `${rel(ide.path)}${sel ? ` · ${sel.endLine - sel.startLine + 1} line${sel.endLine === sel.startLine ? "" : "s"} selected` : " · open in the editor"} — ${ideOut ? "left out of this message; a click takes it along" : "goes along with this message; a click leaves it out"}`;
    $("ideX").hidden = ideOut;
  }
  ideName.addEventListener("click", () => { ideOut = !ideOut; drawIde(); msg.focus(); });
  $("ideX").addEventListener("click", () => { ideOut = true; drawIde(); msg.focus(); });

  // ── slash commands: "/" at the start of the message opens the session's commands — the CLI's built-ins, the
  // project's .claude/commands, the user's skills; sessionHost asks them once per session, this chat once per session it
  // shows — narrowed while typing; ↑ ↓ move, Enter or Tab takes one ("/name " with its argument hint dim after the caret
  // until more is typed), Esc closes. What is sent goes as typed: the CLI expands "/name args" itself. Claude sessions
  // only (Copilot's ACP lists none). ──
  const slash = $("slash"), ghost = $("ghost");
  let commands = null, commandsKey = null, slashAt = 0, slashHits = [];
  // What he typed of a command name: the message starts with "/" and the caret stands in that first word.
  function slashTyped() {
    const v = msg.value, at = msg.selectionStart;
    if (!v.startsWith("/") || at !== msg.selectionEnd || msg.readOnly) return null;
    const word = /^\/\S*/.exec(v)[0];
    return at <= word.length ? word.slice(1, at).toLowerCase() : null;
  }
  const named = (c, t) => c.name.toLowerCase().startsWith(t) || c.aliases.some((a) => a.toLowerCase().startsWith(t));
  function drawSlash(fresh) {
    const t = commands?.length ? slashTyped() : null;
    // The names that start so first (an alias counts: /cost finds usage), then the ones that hold it.
    slashHits = t == null ? [] : [...commands.filter((c) => named(c, t)), ...commands.filter((c) => !named(c, t) && c.name.toLowerCase().includes(t))];
    slash.hidden = !slashHits.length;
    if (slash.hidden) return;
    if (fresh) slashAt = 0;
    slashAt = Math.min(slashAt, slashHits.length - 1);
    const mark = (name) => { const i = name.toLowerCase().indexOf(t); return i < 0 || !t ? esc(name) : `${esc(name.slice(0, i))}<u>${esc(name.slice(i, i + t.length))}</u>${esc(name.slice(i + t.length))}`; };
    slash.querySelector(".sl-list").innerHTML = slashHits.map((c, i) => `<div class="sl${i === slashAt ? " on" : ""}" role="option" aria-selected="${i === slashAt}" data-i="${i}">
      <b>/${mark(c.name)}</b>${c.argumentHint ? `<span class="ah">${esc(c.argumentHint)}</span>` : ""}<span class="d">${esc(c.description)}</span></div>`).join("");
    slash.querySelector(".sl-n").textContent = `${slashHits.length} command${slashHits.length === 1 ? "" : "s"}`;
    slash.querySelector(".sl.on")?.scrollIntoView({ block: "nearest" });
  }
  const closeSlash = () => { slash.hidden = true; slashHits = []; };
  function takeSlash(c) {
    const rest = msg.value.slice(/^\/\S*/.exec(msg.value)[0].length).replace(/^ /, "");
    msg.value = `/${c.name} ${rest}`;
    msg.selectionStart = msg.selectionEnd = c.name.length + 2;
    closeSlash();
    drawGhost();
  }
  // The argument hint of the command just taken (or typed with its space): dim after the caret, no part of the message
  // — Enter sends "/compact" alone, not "/compact <optional custom summarization instructions>".
  function drawGhost() {
    const m = /^\/(\S+) $/.exec(msg.value);
    const c = m && msg.selectionStart === msg.value.length ? commands?.find((x) => x.name === m[1] || x.aliases.includes(m[1])) : null;
    ghost.hidden = !c?.argumentHint;
    if (ghost.hidden) return;
    Object.assign(ghost.style, { top: `${msg.offsetTop}px`, left: `${msg.offsetLeft}px`, width: `${msg.clientWidth}px`, padding: getComputedStyle(msg).padding });
    ghost.innerHTML = `${esc(msg.value)}<i>${esc(c.argumentHint)}</i>`;
  }
  // The keys the open list takes before the composer's own (Enter would send, Esc stop the turn); true: taken.
  function slashKey(e) {
    if (slash.hidden) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { slashAt = (slashAt + (e.key === "ArrowDown" ? 1 : -1) + slashHits.length) % slashHits.length; drawSlash(false); }
    else if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") takeSlash(slashHits[slashAt]);
    else if (e.key === "Escape") { e.stopPropagation(); closeSlash(); }
    else return false;
    e.preventDefault();
    return true;
  }
  msg.addEventListener("input", () => { drawSlash(true); drawGhost(); });
  msg.addEventListener("keyup", (e) => { if (/^(ArrowLeft|ArrowRight|Home|End)$/.test(e.key)) { drawSlash(true); drawGhost(); } });
  msg.addEventListener("click", () => { drawSlash(true); drawGhost(); });
  msg.addEventListener("blur", closeSlash);
  // A row taken by the pointer; the press keeps the focus in the message.
  slash.addEventListener("mousedown", (e) => {
    e.preventDefault();
    const row = e.target.closest(".sl[data-i]");
    if (row) takeSlash(slashHits[Number(row.dataset.i)]);
  });
  // Asked once per session this chat shows (a Copilot session has none, an ended one runs no CLI to ask).
  function askCommands() {
    if (!meta?.key || commandsKey === meta.key || onAcp() || meta.status === "ended" || meta.status === "gone") return;
    commandsKey = meta.key;
    commands = null;
    post({ type: "commands" });
  }

  // ── the session's settings: one chip, one panel (not three dropdowns). On top the provider: Claude or GitHub
  // Copilot; a model of the other one starts a new session there ──
  const LEVELS = [["low", "Low"], ["medium", "Medium"], ["high", "High"], ["xhigh", "Extra high"], ["max", "Max"]];
  const OFF = ["none", "Off"]; // a GPT model on Copilot can think not at all
  const MODES = [
    ["default", "Ask", "Asks before edits, and before commands your rules do not allow."],
    ["auto", "Auto", "Decides itself what is safe, and asks only about the risky."],
    ["acceptEdits", "Edits", "Edits files without asking; asks before commands your rules do not allow."],
    ["plan", "Plan", "Reads and plans; changes nothing until you approve the plan."],
    ["bypassPermissions", "Bypass", "Runs everything without asking. Claude's own questions still come to you."],
  ];
  const strip1m = (x) => String(x ?? "").replace(/\[1m\]$/i, "");
  const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
  // "Opus 5.5 with 1M context · Best for …" → "Opus 5.5 · 1M", the rest as the line under it. A description that names
  // no model is plain beside the model's name (the SDK's descriptions mostly do not lead with one): the name is the
  // model's, the description the line under it.
  function modelLabel(m) {
    const [head, ...rest] = String(m.description ?? "").split(" · ");
    const named = rest.length > 0;
    const short = (named ? head : m.name || head).replace(/ with 1M context$/, " · 1M");
    return { name: m.value === "default" ? `Default · ${short}` : short, short, sub: named ? rest.join(" · ") : head };
  }
  // "claude-fable-5-1" → "Fable 5.1", for a model the list does not name.
  function prettyModel(id) {
    const x = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-|\[|$)/.exec(String(id ?? ""));
    return x ? `${cap(x[1])} ${x[2]}${x[3] ? `.${x[3]}` : ""}` : null;
  }
  function currentModel() {
    const ms = meta?.models ?? [];
    return ms.find((m) => m.value === meta?.modelChoice) ?? ms.find((m) => m.value !== "default" && strip1m(m.resolved) === strip1m(meta?.model)) ?? null;
  }
  // The session's modes: Claude's five, or what the server says an ACP agent's are (Copilot adds Autopilot).
  const modes = () => (meta?.modeChoices ? meta.modeChoices.map((m) => [m.value, m.label, m.note]) : MODES);
  const providerLabel = (key) => (meta?.providers ?? []).find((p) => p.key === key)?.label ?? key;
  const onAcp = () => !!meta?.provider && meta.provider !== "claude";
  function drawCfg() {
    const cm = currentModel(), lvl = LEVELS.findIndex(([v]) => v === meta?.effort), mode = modes().find(([v]) => v === meta?.permissionMode);
    const name = cm ? modelLabel(cm).short : prettyModel(meta?.model) ?? cap(meta?.modelChoice) ?? "Model";
    $("cModel").textContent = onAcp() ? `${providerLabel(meta.provider).replace(/^GitHub /, "")} · ${name}` : name;
    $("cMeter").querySelectorAll("i").forEach((b, i) => b.classList.toggle("on", i <= lvl));
    $("cEffort").textContent = meta?.effort === "none" ? OFF[1] : lvl >= 0 ? LEVELS[lvl][1] : "Effort";
    $("cMode").textContent = mode ? mode[1] : "Mode";
    $("cMode").className = `c-mode${meta?.permissionMode === "bypassPermissions" || meta?.permissionMode === "autopilot" ? " bypass" : meta?.permissionMode === "plan" ? " plan" : ""}`;
    if (!pop.hidden) drawPop();
  }
  // The other provider's models, asked for the first time the panel shows them.
  let viewing = null; // the provider the panel shows, when not the session's own
  let chromeWant = null; // Chrome switched in the panel, until the session runs so (the restart takes a few seconds)
  const otherModels = {};
  const modelRow = (m, attrs, checked) => { const l = modelLabel(m); return `<button type="button" class="model" role="radio" aria-checked="${checked}" ${attrs}><i class="radio"></i><b>${esc(l.name)}</b><span class="d">${esc(l.sub)}</span></button>`; };
  function drawPop() {
    const own = meta?.provider ?? "claude", shown = viewing ?? own, provs = meta?.providers ?? [];
    $("providers").hidden = provs.length < 2;
    $("providers").innerHTML = provs.map((p) => `<button type="button" role="radio" aria-checked="${p.key === shown}" data-provider="${esc(p.key)}">${esc(p.label)}</button>`).join("");
    const other = shown !== own;
    drawSpeakers();
    $("switchNote").hidden = !other;
    $("secEffort").hidden = $("secModes").hidden = other;
    $("secChrome").hidden = other || own !== "claude";
    if (other) {
      const ms = otherModels[shown];
      $("models").innerHTML = ms === undefined ? '<p class="pop-note">Asking for the models…</p>'
        : ms.error ? `<p class="pop-note">${esc(ms.error)}</p>`
        : ms.map((m) => modelRow(m, `data-switch="${esc(m.value)}"`, false)).join("");
      return;
    }
    const cm = currentModel(), ms = meta?.models ?? [];
    $("models").innerHTML = ms.length ? ms.map((m) => modelRow(m, `data-model="${esc(m.value)}"`, m === cm)).join("")
      : '<p class="pop-note">The model list comes once the session has started.</p>';
    const ok = cm ? cm.efforts : LEVELS.map(([v]) => v);
    const levels = ok.includes("none") ? [OFF, ...LEVELS] : LEVELS;
    const lvl = levels.findIndex(([v]) => v === meta?.effort);
    $("levels").innerHTML = levels.map(([v, label], i) => `<button type="button" class="lvl${i <= lvl ? " fill" : ""}" role="radio" aria-checked="${i === lvl}" data-effort="${v}"${ok.includes(v) ? "" : " disabled"}><i class="bar" style="height: ${6 + i * 5}px"></i>${label}</button>`).join("");
    $("effortNote").textContent = cm && !cm.efforts.length ? `${modelLabel(cm).short} has none` : "from the next request on";
    $("modes").innerHTML = modes().map(([v, label]) => `<button type="button" role="radio" aria-checked="${v === meta?.permissionMode}" class="${v === "bypassPermissions" || v === "autopilot" ? "bypass" : ""}" data-mode="${v}">${label}</button>`).join("");
    $("modeNote").textContent = modes().find(([v]) => v === meta?.permissionMode)?.[2] ?? "";
    // Chrome: the owner's own Chrome as the session's browser (the Claude extension) — a start option, so a switch starts
    // the session again on its history; only between turns.
    if (own === "claude") {
      const on = !!meta?.chrome, switching = chromeWant !== null && chromeWant !== on, busy = meta?.status !== "idle";
      $("chromeSeg").innerHTML = [["off", "Off"], ["on", "On"]].map(([v, label]) => `<button type="button" role="radio" aria-checked="${(v === "on") === on}" data-chrome="${v}"${switching || busy ? " disabled" : ""}>${label}</button>`).join("");
      $("chromeNote").textContent = switching ? `Starting the session again ${chromeWant ? "with" : "without"} Chrome…`
        : busy ? "Between turns: switching starts the session again."
        : "Your own Chrome as its browser, through the Claude extension. Switching starts the session again on its history.";
    }
  }
  // Who speaks this session's answers: one of the offline voices, or the one of the settings.
  const languageName = (code) => { try { return new Intl.DisplayNames(["en"], { type: "language" }).of(code); } catch { return code; } };
  let speakers = null; // { voices: [{ id, label, language }], standard: its label }, asked for as the panel opens
  function drawSpeakers() {
    const pick = $("speaker");
    $("secSpeaker").hidden = !speakers?.voices.length;
    if (!speakers || document.activeElement === pick) return;
    const opt = (id, label) => `<option value="${esc(id)}"${id === (meta?.speaker ?? "") ? " selected" : ""}>${esc(label)}</option>`;
    pick.innerHTML = opt("", `As in the settings: ${speakers.standard ?? "none"}`) + speakers.voices.map((v) => opt(v.id, `${v.label}${v.language ? ` · ${languageName(v.language)}` : ""}`)).join("");
  }
  $("speaker").addEventListener("change", (e) => { meta.speaker = e.target.value || null; post({ type: "speaker", speaker: meta.speaker }); });
  // As high as there is room between the chat's top and the text field; it scrolls beyond that.
  function fitPop() { if (!pop.hidden) pop.style.maxHeight = `${Math.max(180, pop.offsetParent.getBoundingClientRect().top - pop.closest(".chat").getBoundingClientRect().top - 16)}px`; }
  new ResizeObserver(fitPop).observe(pop.closest(".chat"));
  function showPop(open) {
    pop.hidden = !open;
    fitPop();
    $("cfg").setAttribute("aria-expanded", String(open));
    if (!open) viewing = null;
    if (open) { post({ type: "speakers" }); drawPop(); pop.querySelector('[aria-checked="true"]')?.focus(); }
  }
  $("cfg").addEventListener("click", () => showPop(pop.hidden));
  document.addEventListener("mousedown", (e) => { if (!pop.hidden && !pop.contains(e.target) && !$("cfg").contains(e.target)) showPop(false); });
  // A pick applies at once (the CLI takes it from the next request on); the panel stays open for the next one.
  pop.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.disabled || !meta) return;
    const [attr, value] = Object.entries(b.dataset)[0] ?? [];
    if (attr === "provider") {
      viewing = value === (meta.provider ?? "claude") ? null : value;
      if (viewing && otherModels[viewing] === undefined) post({ type: "models", provider: viewing });
      drawPop();
      pop.querySelector(`[data-provider="${CSS.escape(value)}"]`)?.focus();
      return;
    }
    if (attr === "switch") { post({ type: "switch", provider: viewing, model: value }); showPop(false); return; }
    if (attr === "model") { meta.modelChoice = value; post({ type: "model", model: value }); }
    else if (attr === "effort") { meta.effort = value; post({ type: "effort", effort: value }); }
    else if (attr === "mode") { meta.permissionMode = value; post({ type: "mode", mode: value }); }
    else if (attr === "chrome") {
      const on = value === "on";
      if (on === !!meta.chrome) return;
      chromeWant = on;
      post({ type: "chrome", on });
      drawPop();
      return;
    }
    else return;
    drawCfg();
    pop.querySelector(`[data-${attr}="${CSS.escape(value)}"]`)?.focus();
  });

  // ── dictation: the server records (the webview may not open the microphone) and the realtime transcription writes the
  // words into the message while the owner speaks; the stop puts in the settled transcript, Esc takes it out again ──
  let dictation = "idle", recSince = 0, recTimer = null, spot = null; // idle | starting | recording | writing
  function drawMic() {
    mic.className = `icon mic${dictation === "recording" ? " recording" : dictation === "idle" ? "" : " busy"}`;
    const secs = Math.floor((Date.now() - recSince) / 1000);
    $("micText").textContent = dictation === "recording" ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}` : dictation === "idle" ? "" : "…";
    mic.title = dictation === "recording" ? "Click to stop and keep the text (Esc throws it away)" : "Dictate: the words appear as you speak";
  }
  // Where the words go: at the cursor, between what stood before and after it when the dictation began.
  function writeSpot(text) {
    const t = String(text ?? "").trim();
    const lead = t && spot.before && !/\s$/.test(spot.before) ? " " : "";
    const tail = t && spot.after && !/^\s/.test(spot.after) ? " " : "";
    msg.value = spot.before + lead + t + tail + spot.after;
    msg.selectionStart = msg.selectionEnd = spot.before.length + lead.length + t.length;
    drawGhost(); // a command's argument hint goes once words follow it
  }
  function endSpot() { spot = null; msg.readOnly = false; msg.classList.remove("live"); }
  function dictate(action) {
    if (action === "start") {
      spot = { before: msg.value.slice(0, msg.selectionStart ?? msg.value.length), after: msg.value.slice(msg.selectionEnd ?? msg.value.length) };
      dictation = "starting";
    } else if (action === "stop") dictation = "writing";
    else { dictation = "idle"; if (spot) writeSpot(""); endSpot(); }
    clearInterval(recTimer);
    drawMic();
    post({ type: "dictate", action });
  }
  function dictated(m) {
    if (m.state === "recording") {
      dictation = "recording";
      recSince = Date.now();
      recTimer = setInterval(drawMic, 1000);
      msg.readOnly = true;
      msg.classList.add("live");
      drawMic();
      return;
    }
    if (m.state === "live") { if (spot) writeSpot(m.text); return; }
    dictation = "idle";
    clearInterval(recTimer);
    drawMic();
    if (m.error) { endSpot(); showError(m.error); return; } // the words that came stay
    if (spot && m.text != null) { writeSpot(m.text); if (!m.text.trim()) showError("Nothing was understood."); }
    endSpot();
    msg.focus();
  }
  mic.addEventListener("click", () => {
    if (dictation === "idle") dictate("start");
    else if (dictation === "recording") dictate("stop");
  });

  // ── what the owner does ──
  function send() {
    const text = msg.value.trim();
    if ((!text && !attached.images.length && !attached.files.length) || dictation !== "idle") return;
    talk.cut();
    post({ type: "send", client: talk.client, text, images: attached.images, files: attached.files, ide: ide && !ideOut && !ideEl.hidden ? ide : null });
    msg.value = "";
    attached.images = [];
    attached.files = [];
    drawTray();
    ideOut = false; // left out of that message only
    drawIde();
    closeSlash();
    drawGhost();
  }
  const answer = (id, body) => post({ type: "answer", id, body });
  // One running task stopped (its button): the host asks Claude Code (POST …/tasks/:id/stop); the item's next change, or
  // the host's refusal, takes "Stopping…" back.
  function stopTask(id) {
    const it = items.get(id), taskId = it && taskIdOf(it);
    if (!taskId) return;
    stopping.add(id);
    place(it);
    post({ type: "stopTask", taskId });
  }
  // One call to the background (its button), or every foreground one (Ctrl+B).
  function toBackground(id) {
    for (const x of id ? [id] : [...items.values()].filter(fgTask).map((i) => i.id)) { moving.add(x); if (items.get(x)) place(items.get(x)); }
    post({ type: "background", toolUseId: id ?? null });
  }
  // Ctrl+B as in the terminal (CLI 2.1.287): taken only while something can go to the background — else it stays VS
  // Code's own (the side bar). Stopped here, the webview does not hand it on to the workbench.
  document.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "b" || !ours(document.activeElement)) return;
    if (!liveClaude() || ![...items.values()].some(fgTask)) return;
    e.preventDefault();
    e.stopPropagation();
    toBackground(null);
  });
  function sent(node) { node.querySelectorAll("button, input").forEach((b) => { b.disabled = true; }); }

  msg.addEventListener("keydown", (e) => {
    if (slashKey(e)) return;
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  });
  // Copying: VS Code's own copy (Ctrl+C, the context menu's Copy) puts nothing on the clipboard in these webviews, so
  // the page hands what is marked to the extension, which writes it. A right-click on text
  // marked outside a field copies it at once: the menu's Copy is that same dead path.
  const marked = () => {
    const el = document.activeElement;
    if (el?.matches?.("input, textarea")) return el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0);
    return window.getSelection()?.toString() ?? "";
  };
  const markedIn = () => { const el = document.activeElement; return el?.matches?.("input, textarea") ? el : window.getSelection()?.anchorNode ?? el; };
  document.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "c" || !ours(markedIn())) return;
    const text = marked();
    if (text) post({ type: "copy", text });
  });
  document.addEventListener("contextmenu", (e) => {
    if (e.target.closest?.("input, textarea") || !ours(e.target)) return;
    const text = window.getSelection()?.toString() ?? "";
    if (text) post({ type: "copy", text });
  });
  document.addEventListener("keydown", (e) => {
    if (viewer.key(e) || e.key !== "Escape") return;
    if (!ours(document.activeElement)) return;
    if (aside.takesEscape()) { e.preventDefault(); aside.close(); msg.focus(); return; }
    if (diffs.takesEscape()) { e.preventDefault(); diffs.close(); msg.focus(); return; }
    if (!marksPop.hidden) { e.preventDefault(); showMarks(false); $("marks").focus(); return; }
    if (shownAgent) { e.preventDefault(); closeAgent(); return; }
    if (!pop.hidden) { e.preventDefault(); showPop(false); $("cfg").focus(); }
    else if (dictation === "recording") { e.preventDefault(); dictate("cancel"); }
    else if (escapeStops && (meta?.status === "working" || meta?.status === "waiting")) { e.preventDefault(); post({ type: "interrupt" }); }
  });
  // Rename: the title becomes a field (a click or F2); Enter or leaving it keeps the name, Esc does not.
  const titleEl = $("title"), titleEdit = $("titleEdit");
  function startRename() {
    if (!meta?.key || offline) return;
    titleEdit.value = meta.title || "";
    titleEl.hidden = true;
    titleEdit.hidden = false;
    titleEdit.focus();
    titleEdit.select();
  }
  function endRename(keep) {
    if (titleEdit.hidden) return;
    const t = titleEdit.value.replace(/\s+/g, " ").trim();
    titleEdit.hidden = true;
    titleEl.hidden = false;
    if (keep && t && t !== meta.title) {
      meta.title = t;
      titleEl.textContent = t;
      post({ type: "rename", title: t });
    }
  }
  titleEl.addEventListener("click", startRename);
  titleEl.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === "F2") { e.preventDefault(); startRename(); } });
  document.addEventListener("keydown", (e) => { if (e.key === "F2" && e.target === document.body && ours(e.target)) { e.preventDefault(); startRename(); } });
  titleEdit.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); endRename(true); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); endRename(false); }
  });
  titleEdit.addEventListener("blur", () => endRename(true));
  $("send").addEventListener("click", send);
  $("stop").addEventListener("click", () => post({ type: "interrupt" }));
  $("end").addEventListener("click", () => post({ type: "end" }));
  $("resume").addEventListener("click", () => post({ type: "resume" }));

  function toggle(head) {
    const node = head.closest(".e.tool");
    const open = !node.classList.contains("open");
    const lazy = open && node.querySelector(".t-body[data-lazy]"), it = items.get(node.dataset.id);
    if (lazy && it) {
      const body = toolBody(it);
      if (body) { lazy.innerHTML = body; lazy.removeAttribute("data-lazy"); } else lazy.remove();
    }
    node.classList.toggle("open", open);
    head.setAttribute("aria-expanded", String(open));
    opened.set(node.dataset.id, open);
  }
  log.addEventListener("click", (e) => {
    const pinB = e.target.closest("[data-pin]");
    if (pinB) { const id = pinB.closest(".e").dataset.id; post({ type: "pin", id, pinned: !marks.has(id) }); return; }
    const forkB = e.target.closest("[data-fork]");
    if (forkB) { forkB.disabled = true; post({ type: "fork", id: forkB.closest(".e").dataset.id }); return; }
    const sayB = e.target.closest("[data-say]");
    if (sayB) { say(sayB.closest(".e").dataset.id); return; }
    const drawB = e.target.closest("[data-draw]");
    if (drawB) { drawRound(drawB.closest(".e").dataset.id); return; }
    const link = e.target.closest("[data-href]");
    if (link) { e.preventDefault(); post({ type: "openLink", url: link.dataset.href }); return; }
    const pic = e.target.closest("img.pv, .u-imgs img");
    if (pic) { openPic(pictureOf(pic)); return; }
    const file = e.target.closest("[data-file]");
    if (file && IMG.test(file.dataset.file) && ABS.test(file.dataset.file)) { e.preventDefault(); openPic({ path: picKey(file.dataset.file), name: picKey(file.dataset.file) }); return; }
    if (file) { e.preventDefault(); post({ type: "openFile", path: file.dataset.file, line: Number(file.dataset.line) || null }); return; }
    const bg = e.target.closest("[data-bg]");
    if (bg) { toBackground(bg.dataset.bg); return; }
    const stop = e.target.closest("[data-stop]");
    if (stop) { stopTask(stop.dataset.stop); return; }
    const agentCard = e.target.closest(".ag[data-agent]");
    if (agentCard) { openAgent(agentCard.dataset.agent); return; }
    const diffAt = e.target.closest("[data-diff]");
    if (diffAt) { post({ type: "openDiff", id: diffAt.closest(".e.tool").dataset.id }); return; }
    const head = e.target.closest(".t-head");
    if (head) { toggle(head); return; }
    const opt = e.target.closest(".q-opt");
    if (opt) {
      const q = opt.closest(".q");
      if (!q.hasAttribute("data-multi")) q.querySelectorAll(".q-opt.on").forEach((o) => { if (o !== opt) o.classList.remove("on"); });
      opt.classList.toggle("on");
      showPreview(q, opt);
      return;
    }
    const act = e.target.closest("[data-a]");
    if (!act) return;
    const node = act.closest(".e.ask"), id = node.dataset.id, it = items.get(id);
    if (act.dataset.a === "diff") { post({ type: "openDiff", id }); return; } // shows it, answers nothing
    if (act.dataset.a === "edit-plan") {
      planDrafts.set(id, it?.input?.plan ?? "");
      place(it);
      const box = nodes.get(id)?.querySelector("[data-plan]");
      if (box) { box.style.height = `${Math.min(box.scrollHeight + 4, 560)}px`; box.focus(); }
      return;
    }
    const reason = node.querySelector("[data-reason]")?.value.trim();
    if (act.dataset.a === "allow") {
      // Edited, it goes as the plan — unless it came back to what Claude wrote; empty is not a plan.
      const plan = planDrafts.has(id) ? planDrafts.get(id) : null;
      if (plan != null && !plan.trim()) { showError("The plan is empty: write one, or approve Claude's (Keep planning lets Claude go on)."); return; }
      planDrafts.delete(id);
      answer(id, plan != null && plan !== it?.input?.plan ? { allow: true, plan } : { allow: true });
    }
    else if (act.dataset.a === "always") answer(id, { allow: true, always: true });
    else if (act.dataset.a === "deny") answer(id, { allow: false, message: reason || undefined });
    else if (act.dataset.a === "submit") {
      const answers = {};
      const qs = it?.input?.questions ?? [];
      for (const el of node.querySelectorAll(".q")) {
        const q = qs[Number(el.dataset.q)];
        const other = el.querySelector("[data-other]").value.trim();
        const chosen = [...el.querySelectorAll(".q-opt.on")].map((o) => o.dataset.label);
        if (!other && !chosen.length) { showError(`Pick an answer for “${q.header || q.question}”.`); return; }
        answers[q.question] = other || chosen.join(", ");
      }
      answer(id, { answers });
    }
    planDrafts.delete(id);
    sent(node);
  });
  log.addEventListener("input", (e) => { if (e.target.matches("[data-plan]")) planDrafts.set(e.target.closest(".e.ask").dataset.id, e.target.value); });
  for (const type of ["mouseover", "focusin"]) {
    log.addEventListener(type, (e) => {
      const opt = e.target.closest(".with-preview .q-opt");
      if (opt) showPreview(opt.closest(".q"), opt);
    });
  }
  log.addEventListener("mouseout", (e) => {
    const list = e.target.closest(".with-preview .q-list");
    if (list && !list.contains(e.relatedTarget)) showPreview(list.closest(".q"), null);
  });
  log.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.classList.contains("t-head")) { e.preventDefault(); toggle(e.target); return; }
    if ((e.key === "Enter" || e.key === " ") && e.target.matches(".ag[data-agent]")) { e.preventDefault(); openAgent(e.target.dataset.agent); return; }
    if (e.key !== "Enter") return;
    const node = e.target.closest(".e.ask");
    if (!node) return;
    if (e.target.matches("[data-reason]") && e.target.value.trim()) { answer(node.dataset.id, { allow: false, message: e.target.value.trim() }); sent(node); }
    else if (e.target.matches("[data-other]")) node.querySelector('[data-a="submit"]')?.click();
  });

  // ── a picture large, over the chat (media/viewer.js): from it through all of the chat's ──
  const viewer = window.KeplerViewer({ srcOf: (p) => p.src ?? pics.get(p.path), ask: askPic });
  const pictureOf = (img) => ({ ...(img.dataset.pic ? { path: img.dataset.pic } : { src: img.src }), name: img.title || img.alt });
  function openPic(p) {
    const all = new Map();
    for (const x of [...log.querySelectorAll("img.pv, .u-imgs img")].map(pictureOf)) if (!all.has(x.path ?? x.src)) all.set(x.path ?? x.src, x);
    viewer.open(p, [...all.values()]);
  }

  // Another session in this chat (the orbit zoomed into one): what belonged to the last one goes — its items, the
  // screenshots and files waiting to go, a dictation, the open panel.
  function switchedTo() {
    viewer.close();
    strips.clear();
    roundPics.clear();
    roundStarts = new Set();
    roundsSeen = new Set();
    drawing.clear();
    chromeWant = null;
    closeAgent();
    following = true;
    rev = 0;
    from = null;
    stale = false;
    asked = false;
    notLive = false; // nothing said of this one yet (its init or restore catches up)
    anchor = null;
    items.clear();
    opened.clear();
    moving.clear();
    stopping.clear();
    nodes.clear();
    tails.clear();
    dirty.clear();
    log.innerHTML = '<div class="empty">Connecting to the Kepler server…</div>';
    attached.images = [];
    attached.files = [];
    drawTray();
    commands = null;
    commandsKey = null;
    ideOut = false;
    closeSlash();
    ghost.hidden = true;
    if (dictation !== "idle") dictate("cancel");
    showPop(false);
    endRename(false);
    Object.assign(view, vscode.getState()?.view); // another pane of the orbit may have changed it
    drawView();
    marks.clear();
    drawMarks();
  }
  // ── the page's cache (a phone must not open a chat on "Connecting…" and then wait for its whole transcript): a chat
  // of the orbit keeps its session's meta and last items in the page's cache
  // (media/host-client.js keplerCache; none in VS Code), so the orbit's next zoom into it — after a
  // reload too — draws it at once, says "Updating…" until the host's answer, and asks only for the rest (restore). The
  // last CHATS_KEPT sessions shown, each its last CACHE_ITEMS items: a tool's input and result cut at CUT characters, a
  // text at TEXT_CUT, at most CACHE_CHARS in all (~0.35 MB a chat; localStorage holds 5 MB an origin, the two instances
  // share it) — the oldest go first. Written 1.5 s after a change but not while a turn runs, and as the page goes to the
  // background. An item cut so is marked (cut): drawn from the cache, the chat names it in what it has (had), and the
  // host's answer brings it whole — no delta brings an unchanged item else, so its cut would stay for good. One
  // still cut stays marked. ──
  const cache = pane == null ? null : window.keplerCache ?? null;
  const CACHE_ITEMS = 60, CACHE_CHARS = 350_000, CUT = 4000, TEXT_CUT = 20_000, CHATS_KEPT = 3;
  let wasCut = false;
  const cutTo = (n) => function cut(v) {
    if (typeof v === "string") return v.length > n ? ((wasCut = true), `${v.slice(0, n)}\n… (cut on this device: the rest comes from the server)`) : v;
    if (Array.isArray(v)) return v.map(cut);
    return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cut(x)])) : v;
  };
  const cutTool = cutTo(CUT), cutText = cutTo(TEXT_CUT);
  function slim(it) {
    wasCut = false;
    const s = it.kind === "tool" || it.kind === "ask" ? { ...it, input: cutTool(it.input), result: cutTool(it.result) }
      : typeof it.text === "string" ? { ...it, text: cutText(it.text) } : it;
    return wasCut ? { ...s, cut: true } : s;
  }
  // What this chat has of its session, for the host to send only the rest: its rev, where its items start, the ones it
  // holds cut.
  const had = () => ({ key: meta.key, rev, from, cut: [...items.values()].filter((i) => i.cut).map((i) => i.id) });
  // Not while a turn runs (a deep copy and up to 0.35 MB written every 1.5 s while a reply streams makes a phone's chat
  // stutter): what changed meanwhile is written once the turn ends (its meta), or as the
  // page goes to the background. unkept: a change not written yet.
  let keepTimer = 0, unkept = false;
  function keepSoon() {
    if (!cache) return;
    unkept = true;
    if (!keepTimer && meta?.status !== "working") keepTimer = setTimeout(keep, 1500);
  }
  function keep() {
    clearTimeout(keepTimer);
    keepTimer = 0;
    unkept = false;
    if (!cache || !meta?.key || stale || !meta.sessionId) return; // drawn from it (nothing new), or nothing to resume
    const all = [...items.values()];
    let list = all.slice(-CACHE_ITEMS).map(slim), json = JSON.stringify(list);
    while (list.length > 1 && json.length > CACHE_CHARS) { list = list.slice(Math.ceil(list.length / 4)); json = JSON.stringify(list); }
    const entry = JSON.stringify({ meta, rev, from: list.length < all.length ? list[0].id : from, items: list });
    const chats = [meta.key, ...(cache.get("chats") ?? []).filter((k) => k !== meta.key)];
    for (const k of chats.splice(CHATS_KEPT)) cache.remove(`chat.${k}`);
    // Full (the other instance's cache beside this one's): this chat's alone, the others' let go.
    if (!cache.set(`chat.${meta.key}`, entry)) {
      for (const k of chats.splice(1)) cache.remove(`chat.${k}`);
      if (!cache.set(`chat.${meta.key}`, entry)) chats.splice(0);
    }
    cache.set("chats", JSON.stringify(chats));
  }
  document.addEventListener("visibilitychange", () => { if (document.hidden && unkept) keep(); });
  window.addEventListener("pagehide", () => { if (unkept) keep(); });
  // The orbit zooms this chat into a session (orbit.js zoomIn, before its orbit:focus): drawn from the cache at once
  // when it has it; what the chat has of it, for the host to send only the rest (orbit:focus have), or null — the host's
  // init then switches it as before. m: the session's meta as the orbit knows it (a key, at least).
  function restore(m) {
    if (!cache) return null;
    if (meta?.key === m.key && items.size) return { meta, have: had() }; // it shows it already
    const kept = cache.get(`chat.${m.key}`);
    if (!kept) return null;
    switchedTo();
    meta = { ...kept.meta, ...m };
    offline = false;
    stale = true;
    syncStart();
    rev = kept.rev;
    from = kept.from;
    drawAll(kept.items);
    drawEarlier();
    drawAgents();
    drawMeta();
    foldSoon();
    return { meta, have: had() };
  }
  // A session the server no longer has (the host found none for the cache's key): out of the cache, nothing awaited.
  function forget(key) {
    if (meta?.key === key) { stale = false; syncEnd(); }
    cache?.remove(`chat.${key}`);
    if (cache) cache.set("chats", JSON.stringify((cache.get("chats") ?? []).filter((k) => k !== key)));
  }
  // What went to this chat and did not come (see rev): the host's stream again from what it has, once until its answer.
  function lacks() {
    if (asked || !meta?.key) return;
    asked = true;
    post({ type: "catchUp", have: had() });
    syncStart();
  }
  // The part of the session before what the cache kept: on a click the whole session (the host's history), the item
  // that stood first kept in sight.
  let anchor = null;
  const earlier = Object.assign(document.createElement("button"), { type: "button", className: "c-more" });
  earlier.addEventListener("click", () => {
    anchor = from;
    earlier.disabled = true;
    earlier.textContent = "Loading earlier messages…";
    post({ type: "history" });
  });
  function drawEarlier() {
    if (from == null || stale) { earlier.remove(); return; }
    earlier.disabled = false;
    earlier.textContent = "Earlier messages";
    if (log.firstChild !== earlier) log.prepend(earlier);
  }

  // For the orbit: whether Esc is the chat's now (the panel, a dictation, a name being typed, a turn to stop) — per
  // pane in keplerChats, the first one also as keplerChat.
  const api = {
    takesEscape: () => aside.takesEscape() || diffs.takesEscape() || viewer.isOpen() || !marksPop.hidden || !!shownAgent || !pop.hidden || !slash.hidden || dictation !== "idle" || !titleEdit.hidden || (escapeStops && (meta?.status === "working" || meta?.status === "waiting")),
    focus: () => msg.focus(),
    // Whose voice this chat is on this device (media/voice.js), and the session it has.
    voiceClient: talk.client,
    key: () => meta?.key ?? null,
    showPicture: (src) => openPic({ src }), // the orbit's Teams pane: its pictures in the same lightbox
    pictureOpen: viewer.isOpen,
    closePicture: viewer.close,
    attachImages, // the phone's photos (media/host-client.js): a file picker there, no paths
    md, // the orbit's assistant chat (orbit.js): its replies in the chat's own markdown
    drawDiagrams, // …and their diagrams
    restore,
    forget,
  };
  (window.keplerChats ??= {})[pane ?? 0] = api;
  if (!pane) window.keplerChat = api;

  drawMeta();
  drawView();
  post({ type: "ready", client: talk.client });
}

{
  const panes = document.querySelectorAll(".o-pane[data-pane]");
  if (panes.length) panes.forEach((p) => mountChat(p, Number(p.dataset.pane)));
  else mountChat(document, null);
  window.keplerMountChat = mountChat; // the orbit's desk: a pane more when it docks one more chat
}
