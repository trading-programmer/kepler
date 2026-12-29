// media/changes.js — what a session changed: one page behind one button ("one solution, not five"), beside the chat, or over
// it where there is no room for both (the phone). On top every file as a bar, up what came, down what went; below, newest
// first, why something was changed in the session's own words, its files, and the check that ran after it. A tap on a bar or
// a file opens its code in place. While the session works the page follows: the step at work on top, and what it changed
// glides in once it is done. All of it from what Kepler keeps of each step (assistant/sessionChanges.js): no model.
//   mount({ chat, post, touch, jump, about, items, onShow }) — chat: the chat's element; post: to its host (orbitHost:
// changes, changedFile, changesSeen, openFile); jump(id): to a call in the chat; about(text): into the composer; explain(): the session asked to walk through it, where explains() says it can; items(): the
// chat's items (the step at work). The chat hands it the host's answers (onMessage), its session (setSession) and items (onItem).
(() => {
  "use strict";

  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  // Docked: the page's width at first, the least either side keeps, the splitter between them.
  const DOCK_W = 640, SHARE = 0.47, PAGE_MIN = 420, CHAT_MIN = 380, SPLIT = 20; // SHARE: of the whole, until the owner drags the line between them
  const RANGES = { new: "Since you last looked", day: "Today", all: "Whole session" }, SHORT = { new: "New", day: "Today", all: "All" }; // the phone's button
  const WORKS = new Set(["Bash", "PowerShell", "Edit", "MultiEdit", "Write", "NotebookEdit"]);
  const LINES = 160, BARS = 90, GROUPS_AT_ONCE = 40, FRESH_MS = 2600;
  const parts = (p) => { const s = String(p).replace(/\\/g, "/"), i = s.lastIndexOf("/"); return { dir: i > 0 ? s.slice(0, i) : "", name: s.slice(i + 1) }; };
  // What came and went; a call that only moved files says how many.
  const lines = (f) => (f.adds == null ? `<span class="cg-bin">${f.secret ? "changed" : "binary"}</span>` : `${f.adds ? `<span class="cg-a">+${f.adds}</span>` : ""}${f.dels ? `<span class="cg-d">−${f.dels}</span>` : ""}`)
    || (typeof f.files === "number" ? `<span class="cg-a">${f.files} file${f.files === 1 ? "" : "s"}</span>` : "");
  const idOf = (f) => `${f.root ?? ""}|${f.path}`, sides = (f) => `${f.a ?? ""}:${f.b ?? ""}`;

  // The files by where they are: by their folder; by the folder on top where that makes too many; by their repo last.
  const WHERES = [
    (f) => ({ key: `${f.root}|${parts(f.path).dir}`, name: parts(f.path).dir.split("/").pop() || f.repo || "files" }),
    (f) => { const top = parts(f.path).dir.split("/")[0]; return { key: `${f.root}|${top}`, name: top || f.repo || "files" }; },
    (f) => ({ key: String(f.root), name: f.repo || "files" }),
  ];
  function districts(files, most = 7) {
    for (const where of WHERES) {
      const by = new Map();
      for (const f of files) { const { key, name } = where(f); if (!by.has(key)) by.set(key, { name, files: [] }); by.get(key).files.push(f); }
      if (by.size <= most || where === WHERES.at(-1)) return [...by.values()];
    }
  }
  // A bar's two heights, in shares of what is there: by the root of the lines, so ten lines beside a thousand still show;
  // a change of a few lines alone stays a small one.
  function heights(f, max) {
    const h = (n) => (n ? Math.max(.06, Math.sqrt(n / Math.max(max, 20))) : 0);
    return f.adds == null ? [.12, 0] : [h(f.adds), h(f.dels)];
  }

  function mount({ chat, post, touch = false, jump = () => {}, about = () => {}, items = () => [], onShow = () => {}, explain = null, explains = () => true }) {
    const el = document.createElement("section");
    el.className = touch ? "cg touch" : "cg";
    el.hidden = true;
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "What this session changed");
    el.innerHTML = `
      <header class="cg-top">${touch ? '<button type="button" class="cg-back" data-close aria-label="Back to the chat"></button>' : ""}<i class="cg-live" hidden title="The session works"></i><h2>Changes</h2>
        <div class="cg-range"><button type="button" class="cg-pick" aria-haspopup="menu" aria-expanded="false"></button><div class="cg-menu" role="menu" hidden>${Object.entries(RANGES).map(([k, t]) => `<button type="button" role="menuitemradio" data-range="${k}">${t}</button>`).join("")}</div></div>
        ${explain ? `<button type="button" class="cg-walk" title="The session goes through it with you: the places that matter, and why">${touch ? "Explain" : "Walk me through it"}</button>` : ""}<span class="cg-sum"></span>${touch ? "" : '<button type="button" class="cg-x" data-close title="Close (Esc)" aria-label="Close">×</button>'}</header>
      <div class="cg-sky" aria-hidden="true"></div>
      <div class="cg-now"></div>
      <main class="cg-feed" tabindex="-1"><div class="cg-list"></div><div class="cg-others"></div></main>`;
    chat.append(el);
    const $ = (s) => el.querySelector(s), sky = $(".cg-sky"), feed = $(".cg-feed"), list = $(".cg-list"), nowEl = $(".cg-now"), othersEl = $(".cg-others"), menu = $(".cg-menu"), pick = $(".cg-pick");

    let key = null, working = false, range = "new", data = null, reqN = 0, asked = 0, target = null, told = "", timer = 0, shown = GROUPS_AT_ONCE;
    let dockW = null, docked = false, grown = 0;
    try { const w = JSON.parse(localStorage.getItem("kepler.changes") ?? "{}").w; if (w > 0) dockW = w; } catch { /* storage off */ }
    const texts = new Map(); // a file's two states → { before, after } | { binary } | { large } | { error }, once asked: null
    const open = new Map();  // "<group>|<file>" opened → { by: "owner" | "live", expanded, rows }
    const cards = new Map(); // a group's id → { node, sign }
    const fresh = new Map(); // a file → when it changed last, while the page looked
    let hands = false;       // the owner opened or closed something: nothing opens or closes by itself any more

    // ── beside the chat, or over it ──
    const splitter = document.createElement("div");
    splitter.className = "cg-split";
    splitter.setAttribute("role", "separator");
    splitter.setAttribute("aria-orientation", "vertical");
    splitter.title = "Drag: the chat's and the changes' width";
    chat.append(splitter);
    const fitW = (total) => Math.round(Math.max(PAGE_MIN, Math.min(dockW ?? total * SHARE, total - CHAT_MIN - SPLIT)));
    const setW = (w) => chat.style.setProperty("--cg-w", `${w}px`);
    const dockTold = (on) => chat.dispatchEvent(new CustomEvent("kepler:dock", { bubbles: true, detail: { on, width: grown } }));
    function dock() {
      if (touch) return;
      chat.classList.add("cg-docked");
      grown = (dockW ?? DOCK_W) + SPLIT;
      dockTold(true); // on a desk the chat's window grows by it (media/orbit.js)
      if (chat.clientWidth < CHAT_MIN + PAGE_MIN + SPLIT) { undock(); return; }
      setW(fitW(chat.clientWidth));
      docked = true;
    }
    function undock() {
      chat.classList.remove("cg-docked");
      chat.style.removeProperty("--cg-w");
      if (grown) dockTold(false);
      grown = 0;
      docked = false;
    }
    splitter.addEventListener("pointerdown", (e) => {
      if (!docked || e.button !== 0) return;
      e.preventDefault();
      splitter.setPointerCapture(e.pointerId);
      splitter.classList.add("drag");
      const move = (m) => { const r = chat.getBoundingClientRect(); dockW = Math.round(r.right - m.clientX - SPLIT / 2); setW(fitW(r.width)); };
      const up = () => {
        splitter.removeEventListener("pointermove", move);
        splitter.classList.remove("drag");
        dockW = fitW(chat.clientWidth);
        try { localStorage.setItem("kepler.changes", JSON.stringify({ w: dockW })); } catch { /* storage off */ }
      };
      splitter.addEventListener("pointermove", move);
      splitter.addEventListener("pointerup", up, { once: true });
      splitter.addEventListener("pointercancel", up, { once: true });
    });
    new ResizeObserver(() => { if (docked) { if (chat.clientWidth < CHAT_MIN + PAGE_MIN + SPLIT) undock(); else setW(fitW(chat.clientWidth)); } }).observe(chat);
    // Both sides beside each other once there is room: the code is drawn again when that changes.
    let two = false;
    new ResizeObserver(() => { const now = !touch && feed.clientWidth >= 1080; if (now !== two) { two = now; for (const c of cards.values()) c.sign = ""; if (data) drawList(); } }).observe(feed);

    // ── asking ──
    const midnight = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.toISOString(); };
    function load() {
      if (!key || el.hidden) return;
      asked = ++reqN;
      post({ type: "changes", req: asked, range, ...(range === "day" && { since: midnight() }) });
    }
    const soon = () => { clearTimeout(timer); timer = setTimeout(load, 200); };
    function read(f) {
      if (texts.has(sides(f))) return texts.get(sides(f));
      texts.set(sides(f), null);
      post({ type: "changedFile", req: `file ${sides(f)}`, root: f.root, a: f.a, b: f.b });
      return null;
    }

    // ── the head and the bars ──
    function drawHead() {
      $(".cg-live").hidden = !working;
      const t = data?.total, n = t?.files.length ?? 0;
      pick.textContent = (touch ? SHORT : RANGES)[data?.range ?? range];
      for (const b of menu.children) b.setAttribute("aria-checked", String(b.dataset.range === (data?.range ?? range)));
      if (explain) $(".cg-walk").hidden = !n || !explains();
      $(".cg-sum").innerHTML = n ? `<small>${n} file${n === 1 ? "" : "s"}</small>${lines({ adds: t.adds, dels: t.dels })}` : "";
    }
    function drawSky() {
      const files = data?.total.files ?? [];
      sky.hidden = files.length < 2;
      if (sky.hidden) { sky.innerHTML = ""; return; }
      const most = [...files].sort((a, b) => (b.adds + b.dels) - (a.adds + a.dels)).slice(0, BARS), left = files.filter((f) => most.includes(f));
      const max = Math.max(...left.map((f) => Math.max(f.adds ?? 0, f.dels ?? 0))), had = new Map([...sky.querySelectorAll(".cg-bar")].map((b) => [b.dataset.bar, b]));
      const old = new Set(had.keys());
      // Built anew around the bars there are: one that grows does so from where it stood.
      sky.replaceChildren(...districts(left).map((d) => {
        const g = document.createElement("div");
        g.className = "cg-dist";
        g.style.setProperty("--n", d.files.length);
        const label = document.createElement("label");
        label.textContent = d.name;
        g.append(label, ...d.files.map((f) => {
          let b = had.get(idOf(f));
          if (!b) { b = document.createElement("button"); b.type = "button"; b.tabIndex = -1; b.className = "cg-bar"; b.dataset.bar = idOf(f); b.innerHTML = "<i></i><u></u><span></span>"; b.lastChild.textContent = parts(f.path).name; }
          const [up, down] = heights(f, max);
          b.title = `${f.path} · ${f.adds == null ? "binary" : `+${f.adds} −${f.dels}`}`;
          requestAnimationFrame(() => { b.style.setProperty("--up", up); b.style.setProperty("--down", down); });
          return b;
        }));
        return g;
      }));
      if (old.size) for (const b of sky.querySelectorAll(".cg-bar")) if (!old.has(b.dataset.bar)) fresh.set(b.dataset.bar, Date.now());
      glow();
    }
    let glowTimer = 0;
    function glow() {
      const t = Date.now();
      let next = 0;
      for (const [f, at] of fresh) { if (t - at > FRESH_MS) fresh.delete(f); else next = FRESH_MS; }
      const newest = [...fresh.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      for (const b of sky.querySelectorAll(".cg-bar")) { b.classList.toggle("hot", fresh.has(b.dataset.bar)); b.classList.toggle("named", b.dataset.bar === newest); }
      clearTimeout(glowTimer);
      if (next) glowTimer = setTimeout(glow, next);
    }

    // ── the list ──
    const at = (iso) => { const d = new Date(iso), t = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); return d.toDateString() === new Date().toDateString() ? t : `${d.toLocaleDateString([], { day: "2-digit", month: "2-digit" })} ${t}`; };
    const STATUS = { A: "new", D: "deleted" };
    function fileHTML(g, f) {
      const o = open.get(`${g.id}|${idOf(f)}`), { dir, name } = parts(f.path), where = [f.repo && !g.oneRepo ? f.repo : null, dir].filter(Boolean).join(" · ");
      return `<div class="cg-file${o ? " open" : ""}" data-file="${esc(idOf(f))}"><button type="button" class="cg-fr" aria-expanded="${!!o}" title="${esc(f.path)}"><b>${esc(name)}</b><small>${esc(where)}</small>${
        STATUS[f.status] ? `<em>${STATUS[f.status]}</em>` : f.from ? `<em>was ${esc(parts(f.from).name)}</em>` : ""}${f.also.length ? `<em title="The same change there">also in ${esc(f.also.join(", "))}</em>` : ""}<span class="cg-n">${lines(f)}</span></button>${o ? '<div class="cg-code"></div>' : ""}</div>`;
    }
    const checkHTML = (c) => (c ? `<span class="cg-check${c.ok ? "" : " bad"}" title="${esc(c.command)}">${c.ok ? "✓" : "✗"} ${c.tests ? `${c.tests} test${c.tests === 1 ? "" : "s"} ${c.ok ? "green" : "red"}` : esc(c.command)}</span>` : "");
    const commitsHTML = (g) => (g.commits.length ? `<div class="cg-commit">${g.commits.map((c) => `<span><b>${esc(c.sha)}</b>${esc(c.subject)}</span>`).join("")}</div>` : "");
    function groupHTML(g) {
      if (!g.files.length) return commitsHTML(g); // its files are the groups' below it
      const labels = g.steps.map((s) => s.label).filter((l) => l && l !== g.title);
      return `<h3><button type="button" class="cg-why" data-jump="${esc(g.item)}" title="To this place in the chat">${esc(g.title)}</button><time>${at(g.at)}</time></h3>
        <div class="cg-st">${checkHTML(g.check)}${labels.slice(-3).map((l) => `<span>${esc(l)}</span>`).join("")}${labels.length > 3 ? `<span>+${labels.length - 3} more</span>` : ""}</div>
        ${g.files.map((f) => fileHTML(g, f)).join("")}${commitsHTML(g)}`;
    }
    // Which files stand open by themselves: the one changed last, while nobody touched the page; the others close again.
    function lead() {
      if (hands || feed.scrollTop > 8) return;
      for (const [k, o] of open) if (o.by === "live") open.delete(k);
      const g = data.groups.at(-1), f = g?.files.filter((x) => (x.adds ?? 0) + (x.dels ?? 0) > 0).at(-1);
      if (f) open.set(`${g.id}|${idOf(f)}`, { by: "live", expanded: new Set(), rows: working ? 24 : LINES });
    }
    const drawList = () => still(drawCards);
    function drawCards() {
      list.querySelector(".cg-wait")?.remove();
      const groups = [...data.groups].reverse(), have = new Set(groups.map((g) => g.id)), repos = new Set(data.total.files.map((f) => f.root));
      for (const [id, c] of cards) if (!have.has(id)) { c.node.remove(); cards.delete(id); }
      let before = null;
      groups.slice(0, shown).forEach((g, i) => {
        g.oneRepo = repos.size < 2;
        const sign = JSON.stringify([g.title, g.steps.length, g.check, g.commits, g.files.map((f) => [idOf(f), sides(f), f.also, open.has(`${g.id}|${idOf(f)}`)]), g.oneRepo, i === 0 && working]);
        let c = cards.get(g.id);
        if (!c) {
          c = { node: document.createElement("article"), sign: "", files: new Map() };
          c.node.className = "cg-card";
          c.node.dataset.group = g.id;
          cards.set(g.id, c);
          if (told) c.node.classList.add("in"); // came while the page looked
        }
        if (before ? before.nextSibling !== c.node : list.firstChild !== c.node) list.insertBefore(c.node, before ? before.nextSibling : list.firstChild);
        before = c.node;
        if (c.sign === sign) return;
        c.sign = sign;
        c.node.classList.toggle("now", i === 0 && working);
        c.node.classList.toggle("slim", !g.files.length);
        // An open file keeps its code until the new one is here.
        const codes = new Map([...c.node.querySelectorAll(".cg-file.open")].map((n) => [n.dataset.file, n.querySelector(".cg-code")]));
        c.node.innerHTML = groupHTML(g);
        for (const f of g.files) if (open.has(`${g.id}|${idOf(f)}`)) { if (codes.has(idOf(f))) boxOf(g, f).replaceWith(codes.get(idOf(f))); drawCode(g, f); }
      });
      list.querySelector(".cg-more")?.remove();
      if (groups.length > shown) list.insertAdjacentHTML("beforeend", `<button type="button" class="cg-more">${groups.length - shown} earlier</button>`);
      if (!groups.length) list.innerHTML = `<p class="cg-empty">Nothing changed${data.range === "day" ? " today" : " yet"}.</p>`; else list.querySelector(".cg-empty")?.remove();
      const o = data.others, on = othersEl.querySelector("details")?.open;
      othersEl.innerHTML = o.length ? `<details${on ? " open" : ""}><summary>${o.length} more file${o.length === 1 ? "" : "s"} changed meanwhile, not by a step of this session</summary>${o.map((f) => `<div class="cg-other"><b>${esc(parts(f.path).name)}</b><small>${esc([f.repo, parts(f.path).dir].filter(Boolean).join(" · "))}</small><span class="cg-n">${lines(f)}</span></div>`).join("")}</details>` : "";
    }
    // Whatever comes or grows above it, what the owner reads stays where it is.
    function still(work) {
      const stays = held(), top = stays?.getBoundingClientRect().top;
      work();
      if (stays?.isConnected) feed.scrollTop += stays.getBoundingClientRect().top - top;
    }
    // The card in the middle of the view, once the owner scrolled or opened something.
    function held() {
      if (!hands && feed.scrollTop <= 8) return null;
      const r = feed.getBoundingClientRect(), y = r.top + r.height * .4, all = [...list.querySelectorAll(".cg-card")];
      return all.find((c) => c.getBoundingClientRect().bottom > y) ?? all.at(-1) ?? null;
    }
    const boxOf = (g, f) => cards.get(g.id)?.node.querySelector(`[data-file="${CSS.escape(idOf(f))}"] .cg-code`);
    function drawCode(g, f) {
      const box = boxOf(g, f), o = open.get(`${g.id}|${idOf(f)}`), t = f.secret ? null : read(f);
      if (!box || !o) return;
      if (f.secret) { box.innerHTML = '<p class="cg-wait">Not shown here: by its name it holds secrets.</p>'; return; }
      if (!t) { if (!box.childElementCount) box.innerHTML = '<p class="cg-wait">…</p>'; return; }
      if (t.error || t.binary || t.large) { box.innerHTML = `<p class="cg-wait${t.error ? " bad" : ""}">${t.error ? esc(t.error) : t.binary ? "A binary file." : "Too large to show."}</p>`; return; }
      t.model ??= window.KeplerDiff.compare(t.before, t.after, f.path);
      box.innerHTML = `<div class="cg-diff${two ? " two" : ""}${working && !o.drawn ? " in" : ""}"></div><div class="cg-act"><button type="button" data-about>Ask about this</button><button type="button" data-jump="${esc(g.steps.at(-1).id)}">In chat ↗</button>${touch || f.status === "D" ? "" : '<button type="button" data-file-open>Open the file</button>'}</div>`;
      window.KeplerDiff.draw(box.firstChild, t.model, { two, expanded: o.expanded, rows: o.rows });
      o.drawn = true;
    }

    // ── the step at work ──
    function drawNow() {
      const all = working ? items() : [];
      let i = all.length - 1;
      while (i >= 0 && !(all[i].kind === "tool" && all[i].state === "running" && WORKS.has(all[i].name))) { if (all[i].kind === "user") i = 0; i--; }
      const it = all[i], html = it ? `<i class="ag-spin"></i><span>${esc(it.input?.description || `${it.name} ${parts(it.input?.file_path ?? it.input?.command ?? "").name}`.slice(0, 120))}</span>` : "";
      nowEl.hidden = !working; // its line is there as long as the session works, so nothing moves with each step
      if (nowEl.innerHTML !== html) nowEl.innerHTML = html;
    }

    // ── what the owner does ──
    const groupAt = (node) => data?.groups.find((g) => g.id === node.closest(".cg-card")?.dataset.group);
    const fileAt = (g, node) => g?.files.find((f) => idOf(f) === node.closest(".cg-file")?.dataset.file);
    const redraw = (g) => { cards.get(g.id).sign = ""; drawList(); };
    function show(g, f, { flash = false } = {}) {
      const at = data.groups.length - data.groups.indexOf(g);
      if (at > shown) shown = at;
      if (f) open.set(`${g.id}|${idOf(f)}`, { by: "owner", expanded: new Set(), rows: LINES });
      hands = true;
      if (cards.has(g.id)) cards.get(g.id).sign = "";
      drawList();
      const node = cards.get(g.id).node;
      (f ? node.querySelector(`[data-file="${CSS.escape(idOf(f))}"]`) : node).scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      if (flash) { node.classList.remove("flash"); void node.offsetWidth; node.classList.add("flash"); }
    }
    el.addEventListener("click", (e) => {
      const on = (s) => e.target.closest(s);
      if (!on(".cg-range")) toggleMenu(false);
      if (on("[data-close]")) { close(); return; }
      if (on(".cg-pick")) { toggleMenu(menu.hidden); return; }
      if (on(".cg-walk")) { if (!docked) close(); explain(); return; }
      const r = on("[data-range]");
      if (r) { range = r.dataset.range; shown = GROUPS_AT_ONCE; hands = false; told = ""; toggleMenu(false); open.clear(); load(); return; }
      if (on(".cg-more")) { shown += GROUPS_AT_ONCE; drawList(); return; }
      const bar = on(".cg-bar");
      if (bar) {
        const g = [...data.groups].reverse().find((x) => x.files.some((f) => idOf(f) === bar.dataset.bar));
        if (g) show(g, g.files.find((f) => idOf(f) === bar.dataset.bar));
        return;
      }
      const go = on("[data-jump]");
      if (go) { if (!docked) close(); jump(go.dataset.jump); return; }
      const g = groupAt(e.target), f = fileAt(g, e.target);
      if (!f) return;
      const k = `${g.id}|${idOf(f)}`, o = open.get(k);
      if (on(".cg-fr")) { hands = true; if (o) open.delete(k); else open.set(k, { by: "owner", expanded: new Set(), rows: LINES }); redraw(g); return; }
      if (on("[data-gap]")) { hands = true; o.expanded.add(Number(on("[data-gap]").dataset.gap)); drawCode(g, f); return; }
      if (on("[data-rest]")) { hands = true; o.rows = Infinity; drawCode(g, f); return; }
      if (on("[data-about]")) { if (!docked) close(); about(`${f.path} — “${g.title}”: `); return; }
      if (on("[data-file-open]")) post({ type: "openFile", path: f.root ? `${f.root}/${f.path}` : f.path, line: null });
    });
    function toggleMenu(on) { menu.hidden = !on; pick.setAttribute("aria-expanded", String(on)); }

    // ── open, close, told ──
    function show_() {
      if (!key || !el.hidden) return;
      el.hidden = false;
      dock();
      el.classList.remove("enter");
      void el.offsetWidth;
      el.classList.add("enter");
      if (!data) list.innerHTML = '<p class="cg-wait">…</p>';
      drawHead();
      load();
      feed.focus({ preventScroll: true });
      onShow(true);
    }
    // Closed, what it showed is seen: new no more.
    function close() {
      if (el.hidden) return;
      el.hidden = true;
      toggleMenu(false);
      if (docked) undock();
      clearTimeout(timer);
      if (data?.at && !(data.seen >= data.at)) post({ type: "changesSeen", key, at: data.at });
      reset();
      onShow(false);
    }
    function reset() {
      data = null; range = "new"; hands = false; told = ""; target = null; shown = GROUPS_AT_ONCE;
      open.clear(); cards.clear(); fresh.clear(); texts.clear();
      list.innerHTML = othersEl.innerHTML = sky.innerHTML = nowEl.innerHTML = "";
      feed.scrollTop = 0;
    }
    function onMessage(m) {
      if (m.data?.key !== key || el.hidden) return;
      if (m.type === "changedFile") {
        const s = String(m.req).slice(5);
        texts.set(s, m.data);
        still(() => { for (const g of data?.groups ?? []) for (const f of g.files) if (sides(f) === s && open.has(`${g.id}|${idOf(f)}`)) drawCode(g, f); });
        return;
      }
      if (m.req !== asked) return;
      if (m.data.error) { list.innerHTML = `<p class="cg-wait bad">${esc(m.data.error)}</p>`; cards.clear(); return; }
      const was = new Map((data?.total.files ?? []).map((f) => [idOf(f), `${f.adds}:${f.dels}`]));
      data = m.data;
      range = data.range; // nothing new, and it showed all of it: that stays, the next step does not take it away
      if (told) for (const f of data.total.files) if (was.get(idOf(f)) !== `${f.adds}:${f.dels}`) fresh.set(idOf(f), Date.now());
      const want = target;
      target = null;
      if (want) {
        const g = data.groups.find((x) => x.steps.some((s) => s.id === want));
        if (!g && data.range !== "all") { target = want; range = "all"; load(); return; }
        drawHead(); drawSky(); drawList(); drawNow();
        if (g) show(g, g.files.length === 1 ? g.files[0] : null, { flash: true });
      } else { lead(); drawHead(); drawSky(); drawList(); drawNow(); }
      told = "yes";
    }
    // The session's meta: its state, and its numbers — new ones, and the list is read again.
    let numbers = "";
    function setSession(m) {
      const k = m?.key ?? null;
      if (k !== key) { close(); key = k; numbers = ""; }
      const works = m?.status === "working", n = JSON.stringify(m?.changes ?? null), moved = n !== numbers, turned = works !== working;
      working = works;
      numbers = n;
      if (el.hidden) return;
      drawHead();
      drawNow();
      if (moved || turned) soon();
    }
    return {
      open: show_, close, toggle: () => (el.hidden ? show_() : close()), isOpen: () => !el.hidden, onMessage, setSession,
      // To what a call of the chat changed.
      openAt(id) { target = id; if (el.hidden) show_(); else load(); },
      onItem() { if (!el.hidden) drawNow(); },
      // Esc is the page's over the chat, docked only from inside it (from the composer it still stops a turn).
      takesEscape: () => !el.hidden && (!docked || el.contains(document.activeElement)),
    };
  }

  // The button in the chat's head: what it changed so far, brighter while the owner has not seen it; none, no button.
  function button(b, c, working) {
    b.hidden = !c;
    if (!c) return;
    b.innerHTML = `${working && c.fresh ? "<i></i>" : ""}<span>${c.files} file${c.files === 1 ? "" : "s"}</span>${c.adds || c.dels ? lines(c) : ""}`;
    b.classList.toggle("fresh", !!c.fresh);
  }

  globalThis.KeplerChanges = { mount, button, lines, districts, heights };
})();
