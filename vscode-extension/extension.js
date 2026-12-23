// Kepler for VS Code: the orbit and the session tabs (Claude sessions the Kepler server drives, drawn here), the
// knowledge net in the side bar, a status-bar orb, ticket knowledge on hover, editor actions, the Deep Space theme and
// a reversible workbench setup. Everything it shows comes from the Kepler server at kepler.serverUrl.
//
// Plain CommonJS, no build step.

const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");

// No /g flag: VS Code reuses the regex across calls, a global one carries
// lastIndex state and starts missing matches.
const TICKET_RE = /\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/;

// Own chat thread for everything asked from VS Code: the owner's channel (a chatId outside "dashboard:" would get the
// colleague prompt), without mixing into the orbit's conversation.
const VSCODE_CHAT_ID = "dashboard:vscode";

function cfg() {
  const c = vscode.workspace.getConfiguration("kepler");
  return {
    serverUrl: (c.get("serverUrl") || "http://127.0.0.1:8081").replace(/\/+$/, ""),
    graphRefreshMinutes: c.get("graphRefreshMinutes") || 30,
  };
}

// The server's remote-access token (KEPLER_LAN_TOKEN), for a server on another machine: kept in VS Code's secret
// storage (kepler.setToken), sent as a bearer header. A server on this machine needs none.
let accessToken = null;
const TOKEN_KEY = "kepler.accessToken";
const authHeaders = () => (accessToken ? { Authorization: "Bearer " + accessToken } : {});
// Every request to the server goes through here (fetch with the token).
function serverFetch(pathname, init = {}) {
  return fetch(cfg().serverUrl + pathname, { ...init, headers: { ...authHeaders(), ...(init.headers || {}) } });
}

async function api(pathname, { method = "GET", body, timeout = 15000 } = {}) {
  let res;
  try {
    res = await serverFetch(pathname, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout),
    });
  } catch (e) {
    throw new Error(e.name === "TimeoutError" ? `no answer from ${cfg().serverUrl}` : `not reachable at ${cfg().serverUrl}`);
  }
  if (!res.ok) {
    // The server says why in { error } (a name taken, a repo unknown); show that.
    const why = await res.json().then((j) => j && j.error).catch(() => null);
    throw new Error(why || res.status + " " + res.statusText);
  }
  return res.json();
}

// The assistant's name as the server has it (GET /api/ping → name), read when the server answers.
let assistant = null;
const assistantLabel = () => assistant || "the assistant";
async function readAssistantName() {
  try { assistant = (await api("/api/ping", { timeout: 5000 })).name || null; } catch { /* read again when the server answers */ }
  return assistant;
}

// HTML templates in media/ carry {{cspSource}}, {{nonce}} and one
// {{<name>}} placeholder per script.
function webviewHtml(context, webview, htmlFile, scripts) {
  return fillTemplate(context, webview, fs.readFileSync(path.join(context.extensionPath, "media", htmlFile), "utf8"), scripts);
}
// The placeholders of a page put together from several files (the orbit with the chat in it). last(nonce): what goes in
// after every file placeholder is filled — text that is not ours (the plugins' UI), so nothing in it is ever substituted.
// A placeholder left over means the template and this list disagree: thrown.
function fillTemplate(context, webview, template, scripts, last = () => ({})) {
  const nonce = crypto.randomBytes(18).toString("base64");
  let html = template
    .split("{{cspSource}}").join(webview.cspSource)
    .split("{{nonce}}").join(nonce);
  for (const [name, file] of Object.entries(scripts)) {
    // Cache-busting query: "Reload Views" must pick up edited media files.
    const uri = webview.asWebviewUri(vscode.Uri.file(path.join(context.extensionPath, "media", file)))
      .with({ query: "v=" + Date.now() });
    html = html.split("{{" + name + "}}").join(uri.toString());
  }
  const tail = last(nonce);
  const left = [...new Set((html.match(/\{\{\w+\}\}/g) || []).filter((p) => !(p.slice(2, -2) in tail)))];
  if (left.length) throw new Error(`the page's template has placeholders this extension does not fill: ${left.join(", ")}`);
  for (const [name, text] of Object.entries(tail)) html = html.split("{{" + name + "}}").join(text);
  return html;
}

function webviewOptions(context) {
  return {
    enableScripts: true,
    localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, "media"))],
  };
}

// The blocks of a server-sent event stream. The search for a block's end goes on where the last chunk's stopped: a
// session's snapshot runs to megabytes and comes in many chunks.
async function* sseBlocks(body) {
  const decoder = new TextDecoder();
  let buf = "", from = 0;
  for await (const chunk of body) {
    buf += decoder.decode(chunk, { stream: true });
    let start = 0, i;
    while ((i = buf.indexOf("\n\n", Math.max(start, from))) >= 0) { yield buf.slice(start, i); start = i + 2; }
    buf = buf.slice(start);
    from = Math.max(0, buf.length - 1);
  }
}

// ── Do not disturb ───────────────────────────────────────────────────
// One switch for every surface: it flips the server's silentMode, which the
// voice companion watches (kills playback mid-word), the dispatcher honours
// (no voice, no offers) and every HUD shows.
let dndState = false;
async function setDnd(on) {
  try {
    await api("/api/silent", { method: "POST", body: { enabled: !!on } });
    dndState = !!on;
    vscode.window.setStatusBarMessage(on ? "$(bell-slash) Kepler: do not disturb" : "$(bell) Kepler: available again", 3000);
  } catch (e) {
    vscode.window.showErrorMessage("Kepler: " + e.message);
  }
}

// ── Kepler's state (/api/state): one read for the orb, the net, the orbit and the HUD ──────────
// Each consumer says how often it wants the state while it shows: one timer, at the fastest rate a shown consumer
// wants (the orb alone: 1.5 s). A consumer hears only of a change, and of the last state when it shows again.
// Unreachable: { mode: "offline" }.
const stateFeed = (() => {
  const subs = new Set();
  let last = null, lastKey = "", timer = null, rate = Infinity, busy = false;
  async function poll() {
    if (busy) return;
    busy = true;
    let s;
    try { s = await api("/api/state", { timeout: 3000 }); } catch { s = { mode: "offline" }; }
    finally { busy = false; }
    // `now` changes on every read: left out of the comparison.
    const key = JSON.stringify({ ...s, now: undefined });
    if (key === lastKey) return;
    lastKey = key;
    last = s;
    for (const sub of subs) if (sub.on) sub.fn(s);
  }
  function retime() {
    const ms = Math.min(...[...subs].filter((x) => x.on).map((x) => x.ms));
    if (ms === rate) return;
    clearInterval(timer);
    rate = ms;
    timer = ms === Infinity ? null : setInterval(poll, ms);
  }
  return {
    poll,
    subscribe(ms, fn) {
      const sub = { ms, fn, on: false };
      subs.add(sub);
      return {
        visible(on) { if (sub.on === on) return; sub.on = on; retime(); if (on && last) fn(last); },
        resend() { if (sub.on && last) fn(last); }, // a page loaded again
        dispose() { subs.delete(sub); retime(); },
      };
    },
  };
})();

// ── Knowledge net view (side bar) ────────────────────────────────────
class NetViewProvider {
  constructor(context) { this.context = context; this.view = null; }

  // Fresh HTML + scripts; the page announces "ready" again and pulls the graph.
  reload() {
    if (this.view) this.view.webview.html = webviewHtml(this.context, this.view.webview, "graph.html", { scriptUri: "graph.js", avatarUri: "avatar.js" });
  }

  resolveWebviewView(view) {
    const context = this.context;
    this.view = view;
    view.webview.options = webviewOptions(context);
    this.reload();
    const post = (m) => view.webview.postMessage(m);

    // Periodic refresh: the net keeps growing (miner, hygiene), so
    // an open view should stay current. The webview merges in place —
    // existing nodes keep their position, newcomers grow in at their neighbour.
    // The full atlas: every cluster with its busiest units, behind the avatar.
    const refreshGraph = async () => {
      try { post({ type: "graph", data: await api("/api/knowledge/graph?atlas=full", { timeout: 30000 }) }); }
      catch { /* offline — keep showing what we have */ }
    };
    // The server's live state for the avatar and subtitles (speaking/thinking/
    // focus): the state feed every 400 ms while the net shows, passed on when it changed.
    const stateSub = stateFeed.subscribe(400, (s) => post({ type: "jstate", state: s }));
    // The page hears whether it shows (it rests while hidden), and the state feed follows.
    const visibility = () => { post({ type: "visible", visible: view.visible }); stateSub.visible(view.visible); };
    visibility();

    // Typed chat: the same NDJSON stream the voice companion consumes
    // (sentence audio + reply text), forwarded line by line to the webview,
    // which plays it. Same chat thread as the voice and the orbit. A new
    // question aborts the previous stream; every event carries the webview's
    // exchange id, so lines of the aborted stream still in flight are dropped.
    let sayCtrl = null;
    const say = async (text, id) => {
      if (sayCtrl) sayCtrl.abort();
      const ctrl = new AbortController();
      sayCtrl = ctrl;
      try {
        const res = await serverFetch("/api/voice/ask-stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, chatId: "dashboard:owner" }),
          signal: ctrl.signal,
        });
        if (!res.ok || !res.body) throw new Error(res.status + " " + res.statusText);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let nl;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line) continue;
            let ev;
            try { ev = JSON.parse(line); } catch { continue; }
            post({ type: "voice", id, event: ev });
          }
        }
      } catch (e) {
        if (!ctrl.signal.aborted) post({ type: "voice", id, event: { type: "error", message: String(e.message || e) } });
      } finally {
        if (sayCtrl === ctrl) sayCtrl = null;
      }
    };

    view.webview.onDidReceiveMessage(async (msg) => {
      try {
        if (msg.type === "say") {
          say(String(msg.text || "").slice(0, 4000), msg.id);
        } else if (msg.type === "playing") {
          // Real playback, reported like the voice companion does — drives
          // the speaking state behind avatar and subtitles.
          api("/api/voice/playing", { method: "POST", body: msg.done ? { done: true } : { text: msg.text, ms: msg.ms } })
            .catch(() => {});
        } else if (msg.type === "ready") {
          post({ type: "visible", visible: view.visible });
          readAssistantName().then((name) => post({ type: "assistant", name }));
          stateSub.resend();
          await refreshGraph();
        } else if (msg.type === "node") {
          const r = await api("/api/knowledge/entity/" + encodeURIComponent(msg.key));
          post({ type: "facts", key: msg.key, facts: r.facts || [] });
        }
      } catch (e) {
        post({ type: "error", message: String(e.message || e) });
      }
    });

    const graphTimer = setInterval(refreshGraph, Math.max(2, cfg().graphRefreshMinutes) * 60_000);
    // Coming back after a while should not show stale data either.
    let lastSeen = Date.now();
    view.onDidChangeVisibility(() => {
      visibility();
      if (!view.visible) { lastSeen = Date.now(); return; }
      if (Date.now() - lastSeen > 5 * 60_000) refreshGraph();
    });
    view.onDidDispose(() => {
      clearInterval(graphTimer); stateSub.dispose();
      if (sayCtrl) sayCtrl.abort();
      this.view = null;
    });
  }
}

// ── Status orb ───────────────────────────────────────────────────────
const ORB = {
  idle: { icon: "circle-filled", color: "kepler.orbIdle", text: "ready" },
  thinking: { icon: "loading~spin", color: "kepler.orbThinking", text: "thinking" },
  speaking: { icon: "broadcast", color: "kepler.orbSpeaking", text: "speaking" },
  dnd: { icon: "bell-slash", color: "kepler.orbDnd", text: "do not disturb" },
};

// The orb carries the assistant's name once the server said it; "Kepler" (the software) until then.
function renderOrb(orb, m) {
  if (m.offline) {
    orb.text = "$(debug-disconnect) Kepler";
    orb.color = undefined;
    orb.tooltip = "Kepler is not reachable at " + cfg().serverUrl;
    return;
  }
  const look = ORB[m.mode] || ORB.idle;
  const name = assistant || "Kepler";
  orb.text = "$(" + look.icon + ") " + (m.mode === "dnd" ? "Do not disturb" : name);
  orb.color = new vscode.ThemeColor(look.color);
  orb.tooltip = new vscode.MarkdownString(
    "**" + name + "** — " + look.text + "\n\n" +
    "_Click for the Kepler menu · Ctrl+Alt+J to ask_"
  );
}

// ── Answers and selection actions ────────────────────────────────────
async function showAnswer(title, answer) {
  const doc = await vscode.workspace.openTextDocument({
    content: "# " + title + "\n\n" + (answer || "(no answer)") + "\n",
    language: "markdown",
  });
  await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true });
}

async function askKepler(sentence, progressTitle, answerTitle) {
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: progressTitle },
    async () => {
      try {
        const r = await api("/api/ask", {
          method: "POST",
          body: { sentence, chatId: VSCODE_CHAT_ID },
          timeout: 180000,
        });
        await showAnswer(answerTitle, r.answer);
      } catch (e) {
        vscode.window.showErrorMessage("Kepler: " + e.message);
      }
    }
  );
}

const SELECTION_TASKS = {
  analyze: {
    progress: "is reading the selection…",
    title: "Analysis",
    task: "Analyze this selection: what it does, bugs or risks you see, and concrete improvements. Be concise and cite line numbers.",
  },
  ticket: {
    progress: "is drafting a ticket…",
    title: "Ticket draft",
    task: "Draft a ticket for the issue in this selection: a one-line summary, a short description (what is wrong or missing, and where), and 3-5 acceptance criteria. This is a DRAFT for me to review — do not create or change anything and do not call tools that write.",
  },
};
// "The assistant is …" / "<Name> is …" for a progress line.
const busyLine = (what) => (assistant || "The assistant") + " " + what;

async function askAboutSelection(kind) {
  const ed = vscode.window.activeTextEditor;
  if (!ed || ed.selection.isEmpty) {
    vscode.window.showInformationMessage("Select some code or text first.");
    return;
  }
  const spec = SELECTION_TASKS[kind];
  const text = ed.document.getText(ed.selection).slice(0, 12000);
  const rel = vscode.workspace.asRelativePath(ed.document.uri);
  const lines = (ed.selection.start.line + 1) + "-" + (ed.selection.end.line + 1);
  const lang = ed.document.languageId;
  // A fence longer than any backtick run inside the selection keeps it intact.
  const longest = (text.match(/`+/g) || []).reduce((m, s) => Math.max(m, s.length), 0);
  const fence = "`".repeat(Math.max(3, longest + 1));
  // "/quick" keeps it a fast chat turn — the selection is the context.
  const sentence = "/quick " + spec.task + "\n\nFile: " + rel + " (lines " + lines + ", " + lang + ")\n" +
    fence + lang + "\n" + text + "\n" + fence;
  await askKepler(sentence, busyLine(spec.progress), spec.title + " · " + rel + ":" + lines);
}

// ── Workbench setup (reversible) ─────────────────────────────────────
// The settings that make VS Code an AI-first workbench. Apply stores the
// previous user values once, Revert restores exactly those.
const WORKBENCH_SETTINGS = {
  "workbench.colorTheme": "Kepler Deep Space",
  "window.menuBarVisibility": "compact",
  "editor.minimap.enabled": false,
  "breadcrumbs.enabled": false,
  // Session and answer tabs must not replace each other.
  "workbench.editor.enablePreview": false,
  "workbench.editor.enablePreviewFromQuickOpen": false,
  "workbench.editor.pinnedTabsOnSeparateRow": true,
  "workbench.startupEditor": "none",
  // Short dirty windows: a file Claude rewrites while it is unsaved here
  // would otherwise end in a "file changed on disk" conflict.
  "files.autoSave": "afterDelay",
  "files.autoSaveDelay": 1000,
  "editor.cursorBlinking": "smooth",
  "editor.cursorSmoothCaretAnimation": "on",
  "editor.smoothScrolling": true,
  "workbench.list.smoothScrolling": true,
  "terminal.integrated.smoothScrolling": true,
  "editor.stickyScroll.enabled": true,
  "editor.guides.bracketPairs": "active",
  "editor.renderLineHighlight": "all",
  "workbench.tree.renderIndentGuides": "always",
  "workbench.tree.indent": 14,
};
const BACKUP_KEY = "kepler.workbenchBackup";

async function applyWorkbench(context) {
  const conf = vscode.workspace.getConfiguration();
  if (!context.globalState.get(BACKUP_KEY)) {
    const backup = {};
    for (const key of Object.keys(WORKBENCH_SETTINGS)) {
      const v = conf.inspect(key)?.globalValue;
      backup[key] = v === undefined ? null : v;
    }
    await context.globalState.update(BACKUP_KEY, backup);
  }
  for (const [key, value] of Object.entries(WORKBENCH_SETTINGS)) {
    await conf.update(key, value, vscode.ConfigurationTarget.Global);
  }
  await vscode.commands.executeCommand("workbench.action.closePanel");
  await vscode.commands.executeCommand("workbench.view.extension.keplerSide");
  vscode.window.showInformationMessage(
    "Kepler workbench applied. Ctrl+Alt+B toggles the Kepler side bar; \"Kepler: Revert Workbench Setup\" restores your previous settings."
  );
}

async function revertWorkbench(context) {
  const backup = context.globalState.get(BACKUP_KEY);
  if (!backup) {
    vscode.window.showInformationMessage("Kepler: nothing to revert — the workbench setup was not applied in this profile.");
    return;
  }
  const conf = vscode.workspace.getConfiguration();
  for (const [key, value] of Object.entries(backup)) {
    await conf.update(key, value === null ? undefined : value, vscode.ConfigurationTarget.Global);
  }
  await context.globalState.update(BACKUP_KEY, undefined);
  vscode.window.showInformationMessage("Kepler: previous workbench settings restored.");
}

// ── Menu (orb click, Ctrl+Alt+Shift+J) ───────────────────────────────
async function showMenu() {
  const items = [
    { label: "$(comment-discussion) Ask " + assistantLabel(), description: "Ctrl+Alt+J", cmd: "kepler.ask" },
    { label: "$(globe) Orbit", description: "Ctrl+Alt+O", cmd: "kepler.openOrbit" },
    { label: "$(add) New session", cmd: "kepler.newSession" },
    { label: "$(history) Open session…", cmd: "kepler.openSession" },
    { label: "$(circuit-board) Knowledge Net", cmd: "kepler.openGraph" },
    { label: dndState ? "$(bell) End do not disturb" : "$(bell-slash) Do not disturb", cmd: "kepler.toggleDnd" },
    { label: "$(link-external) Open the orbit in the browser", cmd: "kepler.openInBrowser" },
    { label: "$(device-mobile) Pair a phone", cmd: "kepler.pairPhone" },
    { label: "Workbench", kind: vscode.QuickPickItemKind.Separator },
    { label: "$(paintcan) Apply workbench setup", cmd: "kepler.applyWorkbench" },
    { label: "$(discard) Revert workbench setup", cmd: "kepler.revertWorkbench" },
  ];
  const pick = await vscode.window.showQuickPick(items, { placeHolder: "Kepler" });
  if (pick && pick.cmd) vscode.commands.executeCommand(pick.cmd);
}

// ── Session tabs ─────────────────────────────────────────────────────
// Claude sessions the server drives (assistant/sessionHost.js), one editor tab each. The session runs in the server;
// the tab follows its stream (a reconnect starts with a snapshot) and posts what the owner does. A VS Code reload
// brings the tab back on the same session (the serializer, from the webview's state); after a server restart the
// session is gone and the tab offers Resume. Closing the tab leaves the session running: End ends it.
const sessionTabs = new Map(); // session key → panel
// The last picks in a chat (the provider; per provider the model, effort and permission mode) and the Teams chat groups
// are kept by the server (assistant/orbitHost.js): what this window kept before goes there once (host:seed), with the
// claudeCode.initialPermissionMode setting as it is now, on every connect. An SDK session ignores the settings'
// defaultMode and starts in "default", which asks before every edit.
const PROVIDER_KEY = "kepler.sessionProvider";
const TEAMS_GROUPS_KEY = "kepler.teamsGroups";
const remembered = (context, provider) => context.globalState.get("kepler.session." + provider) || {};
const seedMessage = (context) => ({
  type: "host:seed", provider: context.globalState.get(PROVIDER_KEY) || null,
  providers: { claude: remembered(context, "claude"), copilot: remembered(context, "copilot") },
  initialMode: vscode.workspace.getConfiguration("claudeCode").get("initialPermissionMode") || null,
  teamsGroups: context.globalState.get(TEAMS_GROUPS_KEY, []),
});
// What a new or resumed session starts on, as the server keeps it (the commands here: New Session, Open Session).
const startSettings = (provider) => api("/api/orbit/start-settings" + (provider ? "?provider=" + encodeURIComponent(provider) : ""));

const sessionTitle = (meta) => {
  const t = (meta && meta.title) || "New session";
  return t.length > 32 ? t.slice(0, 31) + "…" : t;
};

// ── The host channel: the orbit's and a session tab's host runs in the server (assistant/orbitHost.js, api/orbit.js),
// so a browser and the phone show the same pages ──
// A webview here is one of its clients: what its page posts goes to the server, in order, one post at a time; what the
// server sends comes to the page; what the host asks of its client (host:*) is answered with VS Code's own — a modal, a
// quick pick, the open dialog, an editor, the clipboard, a command. The server restarted (a fresh host): the page loads
// again and asks anew. html(): the page (a string, or a promise of one); one it cannot make — the server not reachable —
// shows a card with Retry until the channel connects. first: what the host hears before the page (a tab's host:bind);
// onPage(m): each of the page's messages.
function hostChannel(context, panel, page, { html, first = [], onTitle, onKey, onPage }) {
  const client = crypto.randomUUID();
  let disposed = false, ctrl = null, connected = false, wasConnected = false, queue = [], sending = false, offline = false;
  const toPage = (m) => { if (!disposed) panel.webview.postMessage(m); };
  async function load() {
    try {
      const page = await html();
      if (disposed) return;
      panel.webview.html = page;
      offline = false;
    } catch (e) {
      if (disposed) return;
      offline = true;
      panel.webview.html = offlineHtml(panel.webview, e.message);
    }
  }
  async function flush() {
    if (sending || !connected || !queue.length) return;
    sending = true;
    const messages = queue;
    queue = [];
    try {
      await serverFetch("/api/orbit/channel/" + client, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages }), signal: AbortSignal.timeout(30000),
      });
    } catch { /* the server is down: its stream's return brings the page back */ }
    finally { sending = false; flush(); }
  }
  const post = (m) => { if (disposed) return; queue.push(m); flush(); };

  async function connect() {
    if (disposed || ctrl) return;
    const mine = new AbortController();
    ctrl = mine;
    try {
      const res = await serverFetch(`/api/orbit/channel?client=${client}&page=${page}`, { signal: mine.signal });
      if (!res.ok) throw new Error(res.status + " " + res.statusText);
      for await (const block of sseBlocks(res.body)) {
        const event = /^event: (.+)$/m.exec(block)?.[1], data = /^data: (.+)$/m.exec(block)?.[1];
        if (!event || !data) continue;
        if (event === "hello") {
          const { fresh } = JSON.parse(data);
          const head = [seedMessage(context), { type: "host:visible", visible: panel.visible }, ...(fresh ? first : [])];
          // A new host (the page loads again), or the server back after the page could not be made.
          if ((fresh && wasConnected) || offline) { queue = head; load(); }
          else queue = [...head, ...queue];
          connected = wasConnected = true;
          flush();
          continue;
        }
        const m = JSON.parse(data);
        if (m.type.startsWith("host:")) answer(m); else toPage(m);
      }
    } catch {
      if (!mine.signal.aborted) toPage(page === "orbit" ? { type: "orbit:offline" } : { type: "offline" });
    } finally {
      if (ctrl === mine) {
        ctrl = null;
        connected = false;
        if (!mine.signal.aborted && !disposed) setTimeout(connect, 3000);
      }
    }
  }

  async function answer(m) {
    const reply = (value) => { if (m.rid) post({ type: "host:reply", rid: m.rid, value: value ?? null }); };
    switch (m.type) {
      case "host:confirm": reply(await vscode.window.showWarningMessage(m.text, { modal: true, detail: m.detail }, ...m.options)); break;
      case "host:input": reply(await vscode.window.showInputBox({ prompt: m.prompt, placeHolder: m.placeholder })); break;
      case "host:pickFolder": reply(await pickSessionFolder()); break;
      // The repo a card belongs to: one of this window's folders, or back to the one Kepler reads off.
      case "host:pickRepo": {
        const auto = "$(sync) Automatic (from the files it works on)";
        const names = [...new Set((vscode.workspace.workspaceFolders ?? []).map((f) => f.name))].sort();
        const pick = await vscode.window.showQuickPick([...(m.auto ? [auto] : []), ...names], { placeHolder: m.placeholder });
        reply(pick === auto ? "auto" : pick);
        break;
      }
      // Files to attach: the native dialog, from the session's folder; they go by path.
      case "host:attach": {
        const uris = await vscode.window.showOpenDialog({ canSelectMany: true, openLabel: "Attach", defaultUri: m.cwd ? vscode.Uri.file(m.cwd) : undefined });
        reply(uris ? uris.map((u) => u.fsPath) : []);
        break;
      }
      case "host:notify": {
        const show = m.level === "error" ? vscode.window.showErrorMessage : vscode.window.showInformationMessage;
        reply(await show(m.text, ...(m.actions ?? [])));
        break;
      }
      case "host:status": vscode.window.setStatusBarMessage(m.text, 6000); break;
      // A URL starting with "/" is the server's own page (the setup wizard, an OAuth connect): at its address.
      case "host:open": vscode.env.openExternal(vscode.Uri.parse(String(m.url).startsWith("/") ? cfg().serverUrl + m.url : m.url, true)); break;
      case "host:openFile":
        // An attached PDF, image or Office file is no text document: it opens in its own app.
        if (/\.(pdf|png|jpe?g|gif|webp|bmp|zip|docx?|xlsx?|pptx?)$/i.test(m.path)) { vscode.env.openExternal(vscode.Uri.file(m.path)); break; }
        vscode.window.showTextDocument(vscode.Uri.file(m.path), {
          preview: true, viewColumn: vscode.ViewColumn.Beside,
          selection: m.line == null ? undefined : new vscode.Range(m.line, 0, m.line, 0),
        }).then(undefined, (e) => vscode.window.showErrorMessage(`Kepler: cannot open ${m.path} — ${e.message}`));
        break;
      // What the owner marked and copied (session.js): VS Code's own copy put nothing on the clipboard in this webview.
      case "host:clipboard": vscode.env.clipboard.writeText(m.text); break;
      case "host:title": onTitle?.(m.title); break;
      case "host:key": onKey?.(m.key); break;
      case "host:openSession": openSessionTab(context, m.meta); break;
      case "host:command":
        // A session another Claude client in VS Code has open: back to it there (that extension's documented URI).
        if (m.name === "claudePanel") vscode.env.openExternal(vscode.Uri.parse(vscode.env.uriScheme + "://anthropic.claude-code/open?session=" + encodeURIComponent(m.sessionId)));
        // A file in conflict (the Git station's Resolve): VS Code's merge editor.
        else if (m.name === "mergeEditor") openMergeEditor(m.repo, m.path);
        else throw new Error(`Kepler host: no command "${m.name}"`);
        break;
      // The page again, with the media files and the plugins' UI as they are now (no window reload for a UI change).
      case "host:reload": load(); break;
      default: throw new Error(`Kepler host: no answer to ${m.type}`);
    }
  }

  panel.webview.onDidReceiveMessage((m) => {
    // The offline card's buttons.
    if (m.type === "ext:retry") { load(); return; }
    if (m.type === "ext:serverSettings") { vscode.commands.executeCommand("workbench.action.openSettings", "kepler.serverUrl"); return; }
    if (!onPage?.(m)) post(m); // true: the extension answered it itself
  });
  panel.onDidChangeViewState(() => post({ type: "host:visible", visible: panel.visible }));
  load();
  connect();
  return {
    load,
    dispose() {
      disposed = true;
      if (ctrl) { ctrl.abort(); ctrl = null; }
      // Its host goes now, not after the two minutes it waits for a stream that dropped.
      serverFetch("/api/orbit/channel/" + client, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: [{ type: "host:bye" }] }) }).catch(() => {});
    },
  };
}

// The card a page shows when it could not be made: the server is not running (or not at kepler.serverUrl).
function offlineHtml(webview, why) {
  const nonce = crypto.randomBytes(18).toString("base64");
  const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>body{font:14px system-ui,sans-serif;color:#E6EBF2;background:#0A0E18;display:grid;place-items:center;min-height:90vh;margin:0}
main{display:grid;gap:12px;max-width:440px;padding:22px;border:1px solid rgba(200,215,255,.18);border-radius:14px;background:#0F1526}
h2{margin:0;font-size:17px}small{color:#8C98B3}code{color:#9FD6FF}.row{display:flex;gap:8px}
button{padding:7px 14px;border-radius:8px;border:1px solid rgba(200,215,255,.25);background:#0A0E18;color:#E6EBF2;cursor:pointer}
button.go{border-color:#7CC8FF;color:#9FD6FF}</style></head>
<body><main><h2>Kepler is not running at <code>${esc(cfg().serverUrl)}</code></h2>
<div>Start the Kepler server (<code>npm start</code> in its folder), or point <code>kepler.serverUrl</code> at the machine it runs on. This view connects by itself once it answers.</div>
<small>${esc(why)}</small>
<div class="row"><button type="button" class="go" id="retry">Retry</button><button type="button" id="settings">Open settings</button></div></main>
<script nonce="${nonce}">const vscode = acquireVsCodeApi();
document.getElementById("retry").onclick = () => vscode.postMessage({ type: "ext:retry" });
document.getElementById("settings").onclick = () => vscode.postMessage({ type: "ext:serverSettings" });</script></body></html>`;
}

const sessionTabHtml = (context, webview) => webviewHtml(context, webview, "session.html", {
  appIcon: "app-icon.png", sessionUri: "session.js", diffUri: "diff.js", sessionMapUri: "sessionMap.js", diffCss: "diff.css", asideUri: "aside.js", voiceUri: "voice.js", viewerUri: "viewer.js", asideCss: "aside.css", fontSans: "fonts/plex_sans.ttf", fontMono: "fonts/jetbrains_mono.ttf", fontDisplay: "fonts/space_grotesk.ttf",
});

// ── What the editor shows, for the session tabs' composer (kepler.attachSelection / kepler.attachOpenFile) ──
// The last text editor on a file and its selection: a session tab, the orbit (webviews) and the output panel are no
// file editors — focus going there keeps the file the owner came from; closing its last tab lets it go. Each change goes to
// every session tab and the orbit (its chats), at most every 120 ms; the composer shows it as a chip and sends it along
// (media/session.js drawIde, assistant/sessionHost.js ideBlock). kepler.attachSelection / kepler.attachOpenFile say what.
let ideAt = null; // { path, startLine, endLine, text } — the lines and text null without a selection
let ideTimer = null;
function ideTrack(editor) {
  if (!editor || editor.document.uri.scheme !== "file") return;
  const sel = editor.selection;
  // A selection of whole lines ends at column 0 of the line after it: that line is not his.
  const end = sel.end.character === 0 && sel.end.line > sel.start.line ? sel.end.line : sel.end.line + 1;
  ideAt = sel.isEmpty ? { path: editor.document.uri.fsPath, startLine: null, endLine: null, text: null }
    : { path: editor.document.uri.fsPath, startLine: sel.start.line + 1, endLine: end, text: editor.document.getText(sel) };
  ideTell();
}
function ideContext() {
  const c = vscode.workspace.getConfiguration("kepler");
  if (!ideAt) return null;
  if (ideAt.text != null && c.get("attachSelection")) return { path: ideAt.path, selection: { startLine: ideAt.startLine, endLine: ideAt.endLine, text: ideAt.text } };
  return c.get("attachOpenFile") ? { path: ideAt.path, selection: null } : null;
}
const ideTo = (panel) => panel.webview.postMessage({ type: "ide", context: ideContext() });
// Whether Escape stops a running turn (kepler.escapeStopsClaude; off by default — an Escape meant for a popup would stop
// one), and the assistant's name for the chat's own lines: told to every chat as it mounts and when it changes.
const prefsTo = (panel) => panel.webview.postMessage({ type: "prefs", escapeStopsClaude: !!vscode.workspace.getConfiguration("kepler").get("escapeStopsClaude"), assistantName: assistant });
function ideTell() {
  clearTimeout(ideTimer);
  ideTimer = setTimeout(() => {
    for (const panel of new Set(sessionTabs.values())) ideTo(panel);
    if (orbitPanel) ideTo(orbitPanel);
  }, 120);
}
// The file's last tab closed (in any group): nothing open to speak of.
function ideClosed(e) {
  if (!ideAt) return;
  const shows = (t) => t.input instanceof vscode.TabInputText && t.input.uri.fsPath === ideAt.path;
  if (!e.closed.some(shows) || vscode.window.tabGroups.all.some((g) => g.tabs.some(shows))) return;
  ideAt = null;
  ideTell();
}

function openSessionTab(context, meta, restored) {
  if (!restored && meta && sessionTabs.has(meta.key)) { sessionTabs.get(meta.key).reveal(); return; }
  const panel = restored || vscode.window.createWebviewPanel("keplerSession", sessionTitle(meta), vscode.ViewColumn.Active,
    Object.assign(webviewOptions(context), { retainContextWhenHidden: true }));
  panel.iconPath = vscode.Uri.file(path.join(context.extensionPath, "media", "icon.svg"));
  panel.webview.options = webviewOptions(context);
  let key = meta && meta.key;
  if (key) sessionTabs.set(key, panel);
  // Its host runs in the server, bound to the meta this tab kept (after a server restart its session is gone: the chat
  // offers Resume); its title and key follow the session (a Resume runs it under a new key).
  const channel = hostChannel(context, panel, "session", {
    html: () => sessionTabHtml(context, panel.webview),
    first: [{ type: "host:bind", meta: meta || null }],
    onTitle: (title) => { panel.title = title; },
    onKey: (now) => {
      if (key && sessionTabs.get(key) === panel) sessionTabs.delete(key);
      key = now;
      if (now) sessionTabs.set(now, panel);
    },
    // Its chat loaded (again): what the editor shows now.
    onPage: (m) => { if (m.type === "ready") { ideTo(panel); prefsTo(panel); } },
  });
  panel.onDidDispose(() => {
    channel.dispose();
    if (key && sessionTabs.get(key) === panel) sessionTabs.delete(key);
  });
}

// ── The orbit ────────────────────────────────────────────────────────
// Every session at a glance — the server's own and the ones other Claude clients have open — in rings by how much each
// needs the owner; a click zooms into the same chat a session tab shows (media/orbit.js embeds media/session.js). One
// orbit: its tab again when it is open. Its host runs in the server (assistant/orbitHost.js): this tab is one of its
// clients.
let orbitPanel = null, orbitChannel = null;

// The active plugins' UI (GET /api/orbit/plugin-ui → { scripts: [{ plugin, js }], styles: [{ plugin, css }] }), inlined
// into the page with its nonce. Their text may not close the tag it stands in.
const pluginStyleTags = (styles) => styles.map((s) =>
  `<style data-plugin="${String(s.plugin).replace(/[^\w-]/g, "")}">${String(s.css).replace(/<\/style/gi, "<\\/style")}</style>`).join("\n");
const pluginScriptTags = (scripts, nonce) => scripts.map((s) =>
  `<script nonce="${nonce}" data-plugin="${String(s.plugin).replace(/[^\w-]/g, "")}">${String(s.js).replace(/<\/script/gi, "<\\/script")}\n</script>`).join("\n");

// The orbit's page: orbit.html with the chat's style and markup from session.html, so there is one chat, and the
// plugins' UI as the server has it now. Throws when the server does not answer (the channel shows the offline card).
async function orbitHtml(context, webview) {
  const ui = await api("/api/orbit/plugin-ui", { timeout: 8000 });
  await readAssistantName();
  const media = (f) => fs.readFileSync(path.join(context.extensionPath, "media", f), "utf8");
  const chat = media("session.html");
  const style = /<style>([\s\S]*?)<\/style>/.exec(chat)[1];
  const markup = /<!--chat-->([\s\S]*?)<!--\/chat-->/.exec(chat)[1];
  return fillTemplate(context, webview, media("orbit.html").split("{{chatStyle}}").join(style).split("{{chatMarkup}}").join(markup), {
    appIcon: "app-icon.png", orbitUri: "orbit.js", keplersUri: "keplers.js", deskUri: "desk.js", globeUri: "globe.js", sessionUri: "session.js", diffUri: "diff.js", sessionMapUri: "sessionMap.js", diffCss: "diff.css", asideUri: "aside.js", voiceUri: "voice.js", viewerUri: "viewer.js", asideCss: "aside.css", avatarUri: "avatar.js", teamsUri: "teams.js", backlogUri: "backlog.js",
    oncallUri: "oncall.js", knowledgeUri: "knowledge.js", knowledgeCss: "knowledge.css", researchUri: "research.js", researchCss: "research.css", holodeckUri: "holodeck.js", holodeckCss: "holodeck.css", marketplaceUri: "marketplace.js", marketplaceCss: "marketplace.css", newsUri: "news.js", newsCss: "news.css", introUri: "intro.js", introCss: "intro.css", figureUri: "figure.js", fontFraktur: "fonts/unifraktur_maguntia.ttf", settingsUri: "settings.js", settingsCss: "settings.css", gitUri: "git.js", gitCss: "git.css", mediaUri: "media.js", mediaCss: "media.css", kitCss: "kit.css", backlogCss: "backlog.css", oncallCss: "oncall.css", fontSans: "fonts/plex_sans.ttf", fontMono: "fonts/jetbrains_mono.ttf", fontDisplay: "fonts/space_grotesk.ttf",
    skyDesk: "sky/desk.jpg", skyWide: "sky/wide.jpg", skyPhone: "sky/phone.jpg",
  }, (nonce) => ({ pluginStyles: pluginStyleTags(ui.styles ?? []), pluginScripts: pluginScriptTags(ui.scripts ?? [], nonce) }));
}

// station: { station } — the orbit on one of its stations (Open Backlog, Open Watchdog), once its page
// is ready (orbit.js orbit:station).
let orbitStation = null;
function openOrbit(context, restored, station = null) {
  if (orbitPanel && !restored) {
    orbitPanel.reveal();
    if (station) orbitPanel.webview.postMessage({ type: "orbit:station", ...station });
    return;
  }
  orbitStation = station;
  const panel = restored || vscode.window.createWebviewPanel("keplerOrbit", "Orbit", vscode.ViewColumn.Active,
    Object.assign(webviewOptions(context), { retainContextWhenHidden: true }));
  orbitPanel = panel;
  panel.iconPath = vscode.Uri.file(path.join(context.extensionPath, "media", "icon.svg"));
  panel.webview.options = webviewOptions(context);
  const channel = hostChannel(context, panel, "orbit", {
    html: () => orbitHtml(context, panel.webview),
    onPage: (m) => {
      if (m.type === "ext:service") { onService(context, panel, m.action); return true; }
      if (m.type === "ready") { ideTo(panel); prefsTo(panel); } // a chat pane mounted: what the editor shows now
      if (m.type !== "orbit:ready" || !orbitStation) return;
      panel.webview.postMessage({ type: "orbit:station", ...orbitStation });
      orbitStation = null;
    },
  });
  orbitChannel = channel;
  panel.onDidDispose(() => {
    channel.dispose();
    if (orbitPanel === panel) { orbitPanel = null; orbitChannel = null; }
  });
}

// ── The server as a Windows logon task (Windows only): the orbit's settings install, restart and remove the task with
// its tray (scripts/install-autostart.ps1, scripts/tray.ps1). Here, not in the server: it works while the server does
// not run. Only when this extension runs from Kepler's own folder (a link from ~/.vscode/extensions). ──
function keplerRoot(context) {
  const root = path.dirname(fs.realpathSync(context.extensionPath));
  if (process.platform !== "win32") throw new Error("the logon task is for Windows; elsewhere use your system's service manager");
  if (!fs.existsSync(path.join(root, "scripts", "install-autostart.ps1"))) throw new Error(`this extension does not run from Kepler's folder (${root}): start the server from there`);
  return root;
}
function serviceScript(context, args) {
  const root = keplerRoot(context);
  return new Promise((resolve, reject) => execFile("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(root, "scripts", "install-autostart.ps1"), ...args],
    { cwd: root, windowsHide: true, timeout: 120_000 },
    (err, stdout, stderr) => (err ? reject(new Error((stderr || err.message).trim().split(/\r?\n/).filter(Boolean).slice(-2).join(" "))) : resolve(stdout.trim()))));
}
const serviceStatus = async (context) => JSON.parse(await serviceScript(context, ["-Status"]));
// action: status | install | uninstall | restart. The page hears { status } and, while one runs, { busy }; after it
// { note } (what the script said) or { error }.
async function onService(context, panel, action) {
  const reply = (m) => panel.webview.postMessage({ type: "ext:service", ...m });
  try {
    if (action === "status") { reply({ status: await serviceStatus(context) }); return; }
    if (action === "install" || action === "uninstall") {
      const status = await serviceStatus(context);
      const ask = action === "uninstall" ? "Uninstall the Kepler service? The server stops now and no longer starts when you log on."
        : status.up && !status.tray ? "Install Kepler as a service? The server running now stops and starts again in the background — from now on at every logon, with a tray icon."
        : "Install Kepler as a service? The server starts in the background at every logon, with a tray icon.";
      const pick = await vscode.window.showWarningMessage(ask, { modal: true }, action === "install" ? "Install" : "Uninstall");
      if (!pick) { reply({ status }); return; }
    } else if (action !== "restart") throw new Error(`no service action "${action}"`);
    reply({ busy: action });
    const note = await serviceScript(context, action === "install" ? [] : action === "uninstall" ? ["-Uninstall"] : ["-Restart"]);
    reply({ status: await serviceStatus(context), note });
  } catch (e) { reply({ error: e.message, status: await serviceStatus(context).catch(() => null) }); }
}

// The merge editor for a file in conflict: the git extension knows only this window's folders and the repos of open
// editors, so its repo is opened there first — git.openMergeEditor finds the file's merge state through it.
async function openMergeEditor(repo, file) {
  try {
    const git = vscode.extensions.getExtension("vscode.git");
    if (!git) throw new Error("VS Code's git extension is off");
    const api = (git.isActive ? git.exports : await git.activate()).getAPI(1);
    if (!(await api.openRepository(vscode.Uri.file(repo)))) throw new Error(`${repo} is no repository to VS Code`);
    await vscode.commands.executeCommand("git.openMergeEditor", vscode.Uri.file(file));
  } catch (e) {
    vscode.window.showErrorMessage(`Kepler: the merge editor did not open for ${file} — ${e.message}`);
  }
}

// Where a new session works: a folder of this window (the active editor's first), or another one.
async function pickSessionFolder() {
  const folders = vscode.workspace.workspaceFolders || [];
  const ed = vscode.window.activeTextEditor;
  const active = ed && vscode.workspace.getWorkspaceFolder(ed.document.uri);
  const items = folders
    .slice().sort((a, b) => (b === active) - (a === active))
    .map((f) => ({ label: f.name, description: f.uri.fsPath, folder: f.uri.fsPath }));
  items.push({ label: "$(folder-opened) Other folder…", other: true });
  const pick = await vscode.window.showQuickPick(items, { placeHolder: "Where should the session work?" });
  if (!pick) return null;
  if (!pick.other) return pick.folder;
  const uri = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, openLabel: "Start the session here" });
  return uri && uri[0] ? uri[0].fsPath : null;
}

// A new session in a folder the owner picks, on the provider and settings picked last; null when none is picked.
async function startNewSession(context) {
  const cwd = await pickSessionFolder();
  if (!cwd) return null;
  try { return await api("/api/sessions", { method: "POST", body: Object.assign(await startSettings(), { cwd }), timeout: 60000 }); }
  catch (e) { vscode.window.showErrorMessage("Kepler: " + e.message); return null; }
}

async function newSession(context) {
  const m = await startNewSession(context);
  if (m) openSessionTab(context, m);
}

// The sessions the server runs (their tab again), then the machine's recent ones (Resume): Claude's and Copilot's
// (marked), newest first. One another Claude client still has open is marked: resuming it here means two drivers. One
// the server kept from before its restart wakes as it ran (its model, effort and mode), the others resume on the
// settings picked last for their provider. An agent whose sessions could not be read says so in the list.
async function openSession(context) {
  let hosted, recent, errors;
  try {
    [{ sessions: hosted }, { sessions: recent, errors }] = await Promise.all([api("/api/sessions"), api("/api/sessions/recent", { timeout: 20000 })]);
  } catch (e) { return vscode.window.showErrorMessage("Kepler: " + e.message); }
  const ago = (ms) => { const m = Math.round((Date.now() - ms) / 60000); return m < 60 ? m + " min ago" : m < 1440 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + " d ago"; };
  const running = hosted.filter((s) => s.status !== "ended");
  const copilot = (r) => r.provider === "copilot";
  const items = [
    ...(running.length ? [{ label: "Running on the server", kind: vscode.QuickPickItemKind.Separator }] : []),
    ...running.map((s) => ({ label: "$(pulse) " + (s.title || "New session"), description: path.basename(s.cwd) + " · " + (copilot(s) ? "Copilot · " : "") + s.status, meta: s })),
    { label: "Recent", kind: vscode.QuickPickItemKind.Separator },
    ...recent.filter((r) => !r.hosted).map((r) => ({
      label: (copilot(r) ? "$(copilot) " : r.openElsewhere ? "$(window) " : "$(history) ") + r.title,
      description: (r.cwd ? path.basename(r.cwd) : "?") + " · " + ago(r.lastModified) + (copilot(r) ? " · Copilot" : "") + (r.dormant ? " · wakes as it ran" : "") + (r.openElsewhere ? " · open in another Claude client" : ""),
      recent: r,
    })),
    ...Object.entries(errors || {}).map(([provider, error]) => ({ label: (provider === "copilot" ? "Copilot" : provider) + "'s sessions were not read: " + error, kind: vscode.QuickPickItemKind.Separator })),
  ];
  const pick = await vscode.window.showQuickPick(items, { placeHolder: "Open a session", matchOnDescription: true });
  if (!pick) return;
  if (pick.meta) return openSessionTab(context, pick.meta);
  const r = pick.recent;
  if (!r.cwd) return vscode.window.showErrorMessage("Kepler: the folder that session ran in is unknown");
  let force = false;
  if (r.openElsewhere) {
    const ok = await vscode.window.showWarningMessage("Another Claude client has \"" + r.title + "\" open. Resume it here anyway? Two drivers interleave its transcript: close it there first.", { modal: true }, "Resume anyway");
    if (!ok) return;
    force = true;
  }
  try {
    // The wake route refuses a session another client has open; Resume anyway goes the resume way, with force.
    const meta = r.dormant && !force ? await api("/api/sessions/wake", { method: "POST", body: { sessionId: r.sessionId }, timeout: 60000 })
      : await api("/api/sessions", { method: "POST", body: Object.assign(await startSettings(r.provider), { cwd: r.cwd, resume: r.sessionId, force }), timeout: 60000 });
    openSessionTab(context, meta);
  } catch (e) { vscode.window.showErrorMessage("Kepler: " + e.message); }
}

// ── The IDE channel: Claude's edit in VS Code's diff editor, VS Code's Problems for the sessions ──
// One per window, no webview behind it: a client of the server's channels on the page "ide" (assistant/ide.js). The
// server tells it to show a diff (host:diff — assistant/editDiff.js computes both sides, null for the file on disk) or to
// close one (host:diffClose: its question was answered), and asks it for VS Code's Problems (host:diagnostics, answered
// with a host:reply; the server waits 5 s — the getDiagnostics tool of its Claude sessions). It says when this window
// gets the focus (ide:focus): a diff opens in the window the owner was in last.
function ideChannel() {
  const client = crypto.randomUUID();
  let ctrl = null, disposed = false;
  // Before the channel's hello there is no channel (410): what would go then is said again on the hello.
  const post = (...messages) => serverFetch("/api/orbit/channel/" + client, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages }), signal: AbortSignal.timeout(30000),
  }).catch(() => {});
  async function connect() {
    if (disposed || ctrl) return;
    const mine = new AbortController();
    ctrl = mine;
    try {
      const res = await serverFetch(`/api/orbit/channel?client=${client}&page=ide`, { signal: mine.signal });
      if (!res.ok) throw new Error(res.status + " " + res.statusText);
      for await (const block of sseBlocks(res.body)) {
        const event = /^event: (.+)$/m.exec(block)?.[1], data = /^data: (.+)$/m.exec(block)?.[1];
        if (!event || !data) continue;
        if (event === "hello") { post({ type: "host:visible", visible: true }, { type: "ide:focus", focused: vscode.window.state.focused }); continue; }
        const m = JSON.parse(data);
        if (m.type === "host:diff") showEditDiff(m).catch((e) => vscode.window.showErrorMessage(`Kepler: the diff of ${path.basename(m.file)} did not open — ${e.message}`));
        else if (m.type === "host:diffClose") closeEditDiff(m.id);
        else if (m.type === "host:diagnostics") post({ type: "host:reply", rid: m.rid, value: problemsOf(m) });
        else vscode.window.showErrorMessage(`Kepler: this extension has no answer to ${m.type} (older than the server it talks to?)`);
      }
    } catch { /* the server is down or restarted: tried again */ }
    finally {
      if (ctrl === mine) {
        ctrl = null;
        if (!mine.signal.aborted && !disposed) setTimeout(connect, 3000);
      }
    }
  }
  const focus = vscode.window.onDidChangeWindowState((st) => post({ type: "ide:focus", focused: st.focused }));
  connect();
  return {
    dispose() {
      disposed = true;
      focus.dispose();
      if (ctrl) { ctrl.abort(); ctrl = null; }
      post({ type: "host:bye" });
    },
  };
}

// VS Code's Problems as they are: of one file (uri as VS Code writes it, or a path), else of every file it knows. The
// severity stays VS Code's number (0 error … 3 hint); Kepler names, sorts and caps them (assistant/ide.js).
function problemsOf({ uri, path: file }) {
  const one = uri ? vscode.Uri.parse(uri) : file ? vscode.Uri.file(file) : null;
  const entries = one ? [[one, vscode.languages.getDiagnostics(one)]] : vscode.languages.getDiagnostics();
  return entries.flatMap(([u, ds]) => ds.map((d) => ({
    file: u.scheme === "file" ? u.fsPath : u.toString(), line: d.range.start.line + 1, column: d.range.start.character + 1,
    severity: d.severity, message: d.message, source: d.source ?? null, code: typeof d.code === "object" ? d.code.value : d.code ?? null,
  })));
}

// The diffs' texts: a side the server computed, served under its URI. "kepler-diff": an edit Claude asks for (its title
// actions Accept and Reject answer the question — package.json, resourceScheme == kepler-diff); "kepler-change": one
// made before, shown again. A side null is the file on disk itself.
const DIFF_SCHEMES = ["kepler-diff", "kepler-change"];
const diffTexts = new Map(); // uri → text
const editDiffs = new Map(); // diff id → { ask: { key, id } | null, right: the modified side's Uri }
const diffContent = {
  provideTextDocumentContent(uri) {
    const text = diffTexts.get(uri.toString());
    // A diff tab VS Code restored after a reload: its text went with the window.
    if (text === undefined) throw new Error("this diff is gone with the window's reload: Open diff in the chat shows it again");
    return text;
  },
};
async function showEditDiff(d) {
  const scheme = d.ask ? "kepler-diff" : "kepler-change";
  const side = (text, name) => {
    if (text === null) return vscode.Uri.file(d.file);
    const uri = vscode.Uri.from({ scheme, path: "/" + d.file.replace(/\\/g, "/"), query: `${name}=${d.id}` });
    diffTexts.set(uri.toString(), text);
    return uri;
  };
  const left = side(d.left, "before"), right = side(d.right, "after");
  editDiffs.set(d.id, { ask: d.ask, right });
  // A question's diff keeps the focus where it is (the owner may be typing in the chat), and stays open (not a preview).
  await vscode.commands.executeCommand("vscode.diff", left, right, d.title, { preview: !d.ask, preserveFocus: !!d.ask, viewColumn: vscode.ViewColumn.Beside });
  // Answered while it opened (the server answers some questions within seconds): closed again.
  if (d.ask && editDiffs.get(d.id)?.right.toString() !== right.toString()) closeDiffTabs(right);
}
function closeDiffTabs(right) {
  const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs)
    .filter((t) => t.input instanceof vscode.TabInputTextDiff && t.input.modified.toString() === right.toString());
  if (tabs.length) vscode.window.tabGroups.close(tabs);
}
function closeEditDiff(id) {
  const rec = editDiffs.get(id);
  if (!rec) return;
  editDiffs.delete(id);
  closeDiffTabs(rec.right);
}
// Accept / Reject on a question's diff (its title bar; the command gets the diff's modified side): the answer the
// chat's Allow / Deny would give, then the diff closes.
async function answerEditDiff(uri, allow) {
  const [id, rec] = [...editDiffs].find(([, r]) => r.ask && r.right.toString() === String(uri)) ?? [];
  if (!rec) { vscode.window.showErrorMessage("Kepler: this diff answers no open question."); return; }
  try {
    await api(`/api/sessions/${encodeURIComponent(rec.ask.key)}/asks/${encodeURIComponent(rec.ask.id)}`, { method: "POST", body: { allow } });
    closeEditDiff(id);
  } catch (e) { vscode.window.showErrorMessage("Kepler: " + e.message); }
}

// ── activate ─────────────────────────────────────────────────────────
async function activate(context) {
  accessToken = (await context.secrets.get(TOKEN_KEY)) || null;
  const orb = vscode.window.createStatusBarItem("kepler.orb", vscode.StatusBarAlignment.Right, 100);
  orb.name = "Kepler";
  orb.command = "kepler.menu";
  const orbModel = { mode: "idle", offline: false };
  renderOrb(orb, orbModel);
  orb.show();

  const net = new NetViewProvider(context);

  // Mode (idle/thinking/speaking/dnd) behind the orb: the state feed, every 1.5 s at least — the one timer that runs
  // while no view of Kepler shows. Back online, the assistant's name is read again (it may have been renamed).
  const orbState = stateFeed.subscribe(1500, (s) => {
    if (s.mode === "offline") {
      if (!orbModel.offline) { orbModel.offline = true; renderOrb(orb, orbModel); }
      return;
    }
    dndState = !!s.dnd;
    const changed = s.mode !== orbModel.mode || orbModel.offline;
    if (orbModel.offline) readAssistantName().then(() => renderOrb(orb, orbModel));
    orbModel.mode = s.mode;
    orbModel.offline = false;
    if (changed) renderOrb(orb, orbModel);
  });
  orbState.visible(true);
  stateFeed.poll();
  readAssistantName().then(() => renderOrb(orb, orbModel));

  // Ticket keys on hover → knowledge-net facts
  const hover = vscode.languages.registerHoverProvider(
    { scheme: "file" },
    {
      async provideHover(doc, position) {
        const range = doc.getWordRangeAtPosition(position, TICKET_RE);
        if (!range) return;
        const key = doc.getText(range);
        let facts = [];
        try {
          const r = await api("/api/knowledge/entity/" + encodeURIComponent("ticket:" + key), { timeout: 6000 });
          facts = r.facts || [];
        } catch { return; }
        if (!facts.length) return;
        const md = new vscode.MarkdownString(
          "**Kepler knowledge · " + key + "** _(" + facts.length + " facts)_\n\n" +
          facts.slice(0, 6).map(f => "- " + f.content).join("\n")
        );
        return new vscode.Hover(md, range);
      },
    }
  );

  const cmds = [
    vscode.commands.registerCommand("kepler.menu", showMenu),
    vscode.commands.registerCommand("kepler.openGraph", () => vscode.commands.executeCommand("keplerNet.focus")),
    vscode.commands.registerCommand("kepler.openHud", () => openHud(context)),
    vscode.commands.registerCommand("kepler.toggleDnd", async () => { await setDnd(!dndState); stateFeed.poll(); }),
    // The same orbit in the default browser (the server serves it at /orbit).
    vscode.commands.registerCommand("kepler.openInBrowser", () =>
      vscode.env.openExternal(vscode.Uri.parse(cfg().serverUrl + "/orbit"))),
    vscode.commands.registerCommand("kepler.ask", async () => {
      const q = await vscode.window.showInputBox({ prompt: "Ask " + assistantLabel(), placeHolder: "What do you know about …" });
      if (!q || !q.trim()) return;
      await askKepler(q.trim(), busyLine("is thinking…"), q.trim());
    }),
    vscode.commands.registerCommand("kepler.analyzeSelection", () => askAboutSelection("analyze")),
    vscode.commands.registerCommand("kepler.ticketDraft", () => askAboutSelection("ticket")),
    // The orbit on one of its stations.
    vscode.commands.registerCommand("kepler.openBacklog", () => openOrbit(context, null, { station: "backlog" })),
    vscode.commands.registerCommand("kepler.openWatchdog", () => openOrbit(context, null, { station: "oncall" })),
    vscode.commands.registerCommand("kepler.reloadViews", () => {
      net.reload();
      // The orbit and the session tabs too: their pages again, from the media files (and the plugins' UI) as they are now.
      if (orbitChannel) orbitChannel.load();
      for (const panel of new Set(sessionTabs.values())) panel.webview.html = sessionTabHtml(context, panel.webview);
    }),
    // The remote-access token of a server on another machine (Settings › Phone & remote shows it there).
    vscode.commands.registerCommand("kepler.setToken", async () => {
      const t = await vscode.window.showInputBox({ prompt: "The server's remote-access token (empty: none — a server on this machine needs none)", password: true, ignoreFocusOut: true });
      if (t === undefined) return;
      accessToken = t.trim() || null;
      if (accessToken) await context.secrets.store(TOKEN_KEY, accessToken); else await context.secrets.delete(TOKEN_KEY);
      vscode.window.setStatusBarMessage(accessToken ? "Kepler: token saved" : "Kepler: token removed", 4000);
      stateFeed.poll();
    }),
    vscode.commands.registerCommand("kepler.applyWorkbench", () => applyWorkbench(context)),
    vscode.commands.registerCommand("kepler.revertWorkbench", () => revertWorkbench(context)),
    vscode.commands.registerCommand("kepler.newSession", () => newSession(context)),
    vscode.commands.registerCommand("kepler.openSession", () => openSession(context)),
    vscode.commands.registerCommand("kepler.openOrbit", () => openOrbit(context)),
    vscode.commands.registerCommand("kepler.pairPhone", () => pairPhone()),
    vscode.commands.registerCommand("kepler.acceptEdit", (uri) => answerEditDiff(uri, true)),
    vscode.commands.registerCommand("kepler.rejectEdit", (uri) => answerEditDiff(uri, false)),
  ];

  context.subscriptions.push(
    orb, hover, ...cmds,
    vscode.window.registerWebviewViewProvider("keplerNet", net, {
      // The net is a running simulation — keep it alive while collapsed.
      webviewOptions: { retainContextWhenHidden: true },
    }),
    // A session tab after a reload: back on its session (the webview kept its key).
    vscode.window.registerWebviewPanelSerializer("keplerSession", { deserializeWebviewPanel: async (panel, state) => openSessionTab(context, state && state.meta, panel) }),
    vscode.window.registerWebviewPanelSerializer("keplerOrbit", { deserializeWebviewPanel: async (panel) => openOrbit(context, panel) }),
    ...DIFF_SCHEMES.map((scheme) => vscode.workspace.registerTextDocumentContentProvider(scheme, diffContent)),
    // A diff's side closed: its text goes (a diff opened again computes its own), and a change's diff with it — its Open
    // diff has a new id each time and nothing else closes it; its query names it (showEditDiff).
    // A question's stays until the server closes it (host:diffClose), as its Accept and Reject need it.
    vscode.workspace.onDidCloseTextDocument((doc) => {
      if (!DIFF_SCHEMES.includes(doc.uri.scheme)) return;
      diffTexts.delete(doc.uri.toString());
      const id = /^(?:before|after)=(.+)$/.exec(doc.uri.query)?.[1];
      if (editDiffs.has(id) && !editDiffs.get(id).ask) editDiffs.delete(id);
    }),
    ideChannel(),
    { dispose: () => orbState.dispose() },
    // What his editor shows, for the session tabs (ideTrack): undefined — a webview took the focus — keeps the file.
    vscode.window.onDidChangeActiveTextEditor(ideTrack),
    vscode.window.onDidChangeTextEditorSelection((e) => ideTrack(e.textEditor)),
    vscode.window.tabGroups.onDidChangeTabs(ideClosed),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("kepler.attachSelection") || e.affectsConfiguration("kepler.attachOpenFile")) ideTell();
      if (e.affectsConfiguration("kepler.escapeStopsClaude")) { for (const panel of new Set(sessionTabs.values())) prefsTo(panel); if (orbitPanel) prefsTo(orbitPanel); }
      // Open streams stay with the server they started on: a window reload connects everything to the new one.
      if (e.affectsConfiguration("kepler.serverUrl")) {
        vscode.window.showInformationMessage(`Kepler: reload the window to connect to ${cfg().serverUrl}.`, "Reload window")
          .then((pick) => { if (pick) vscode.commands.executeCommand("workbench.action.reloadWindow"); });
      }
    })
  );
  ideTrack(vscode.window.activeTextEditor);
}

// ── Pair a phone ─────────────────────────────────────────────────────
// The server's QR code (POST /api/orbit/pair → { url, payload, svg }): its address and its remote-access token, which
// the Kepler app scans. The phone reaches the server over the LAN or a VPN such as Tailscale (config remote.publicUrl).
async function pairPhone() {
  let pairing;
  try { pairing = await api("/api/orbit/pair", { method: "POST" }); }
  catch (e) { vscode.window.showErrorMessage("Kepler: no pairing — " + e.message); return; }
  const panel = vscode.window.createWebviewPanel("keplerPair", "Pair a phone", vscode.ViewColumn.Active, { enableScripts: false });
  const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  panel.webview.html = `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;">
<style>body{font:14px system-ui,sans-serif;color:#E6EBF2;background:#0A0E18;display:grid;place-items:center;min-height:90vh;margin:0}
main{display:grid;gap:14px;justify-items:center;text-align:center;max-width:440px}.qr{background:#fff;padding:14px;border-radius:14px;width:280px}
.qr svg{display:block;width:100%;height:auto}code{font:14px ui-monospace,monospace;color:#9FD6FF}small{color:#8C98B3}</style></head>
<body><main><h2 style="margin:0">Pair a phone or tablet</h2><div class="qr">${pairing.svg}</div>
<div>Scan it in the Kepler app. The phone will talk to <code>${esc(pairing.url)}</code>.</div>
<small>The code carries this server's remote-access token: whoever scans it can use this server. Keep it to yourself, and
change the token in Settings › Phone &amp; remote if it got out.</small></main></body></html>`;
}

// ── Kepler HUD webview (idle / thinking / speaking) ──────────────────
let hudPanel = null;

function openHud(context) {
  if (hudPanel) { hudPanel.reveal(vscode.ViewColumn.Beside); return; }
  hudPanel = vscode.window.createWebviewPanel(
    "keplerHud", "Kepler", vscode.ViewColumn.Beside,
    Object.assign(webviewOptions(context), { retainContextWhenHidden: true })
  );
  hudPanel.webview.html = webviewHtml(context, hudPanel.webview, "hud.html", { scriptUri: "hud.js" });

  // The state feed every 500 ms while the HUD shows — the whole point is reacting live —, each change of it. Hidden,
  // the page hears so and rests.
  const panel = hudPanel;
  const stateSub = stateFeed.subscribe(500, (s) => panel.webview.postMessage({ type: "state", state: s, assistant }));
  const visibility = () => { panel.webview.postMessage({ type: "visible", visible: panel.visible }); stateSub.visible(panel.visible); };
  visibility();
  panel.onDidChangeViewState(visibility);
  hudPanel.onDidDispose(() => { stateSub.dispose(); hudPanel = null; }, null, context.subscriptions);
}

function deactivate() {}

module.exports = { activate, deactivate };
