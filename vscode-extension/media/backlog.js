// Kepler's own backlog (assistant/localBacklog.js) — the epics as filters, the stories by horizon (a
// list where it is narrow, Now / Next / Later / Done side by side once it is wide), the story chosen in a sheet over the
// board. The orbit's Backlog station (orbit.js;  — the Kepler view's tab before). Its host
// (assistant/orbitHost.js) loads the board (/api/backlog-admin) and runs the edits. The sheet and the epic form are drawn
// only when they open, never by a reload of the board, so what the owner types survives a change of the board underneath
// (the chat's backlog tools, the phone). Its style: media/backlog.css.
//
// mountBacklog({ root, sheet, overlay, post, state, keep, active, onCount }):
//   root, sheet, overlay — the board's element, the story sheet's, the epic form's (all in a .bl)
//   post(m)              — to the host: { type: "op", … }
//   state, keep(patch)   — what the board kept (its filters) and a call that keeps more
//   active             — whether the board shows: it draws and takes keys only then
//   onCount(mark)        — the board's mark: what stands on Now, else on Next ("2 now")
// It returns { render, receive(m), escape }: receive takes the host's board, boardOffline and opDone; escape
// closes the epic form, else the sheet, and says whether one was open (a page that takes Esc first asks it).
function mountBacklog({ root, sheet: pane, overlay, post, state, keep: keepState, active, onCount }) {
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const icon = (d, size = 14, width = 1.6) => `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

const HORIZONS = [["now", "Now"], ["next", "Next"], ["later", "Later"]];
const COLUMNS = [...HORIZONS, ["done", "Done"]];
const SIZES = ["S", "M", "L", "XL"];
let data = null;                         // { board, epics, items }
let offline = false;
let filter = state.filter ?? null;     // an epic key, or null for all
let query = state.query ?? "";         // the search: id, title, Jira story
let repoFilter = state.repo ?? "";     // a repo, or "" for all
let doneOpen = state.doneOpen === true; // Done unfolded in the list (side by side it always is)
// The phone (the touch views, media/host-client.js): one horizon at a time, its tabs above it, a swipe to the next.
const phone = document.documentElement.dataset.device === "phone";
let lane = state.lane ?? "now";
let form = null;                         // the sheet: { mode: "new" | "edit", item, horizon, saving, confirm, op }
let epicForm = null;                     // the epic form: { mode: "new" | "edit", key, saving, op }
let lastHtml = "";                       // the board as last drawn: the same again is not drawn

const option = (value, label, sel) => `<option value="${esc(value)}"${value === sel ? " selected" : ""}>${esc(label)}</option>`;
const keep = () => keepState({ filter, query, repo: repoFilter, doneOpen, lane });
const byOrder = (a, b) => a.order - b.order || a.id.localeCompare(b.id);
const day = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "");

function shown(i) {
  if (filter && i.epic !== filter) return false;
  if (repoFilter && i.repo !== repoFilter) return false;
  const q = query.trim().toLowerCase();
  return !q || [i.id, i.title, i.link].some((x) => String(x ?? "").toLowerCase().includes(q));
}

// The board's mark: what stands on Now, else on Next.
function count() {
  if (!data) return;
  const open = data.items.filter((i) => i.status !== "done");
  const now = open.filter((i) => i.horizon === "now").length, next = open.filter((i) => i.horizon === "next").length;
  onCount(now ? `${now} now` : next ? `${next} next` : "");
}

function render() {
  count();
  if (!active()) return;
  if (drag) { renderLater = true; return; }
  if (offline) { root.innerHTML = lastHtml = `<div class="offline">Kepler is not reachable on localhost:8081.</div>`; return; }
  if (!data) { root.innerHTML = lastHtml = `<div class="offline">Loading the backlog…</div>`; return; }
  if (filter && !data.epics.some((e) => e.key === filter)) filter = null;
  // A redraw must not eat the caret in the search.
  const typing = document.activeElement?.id === "q" ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;

  const n = (key) => data.items.filter((i) => i.status !== "done" && (!key || i.epic === key)).length;
  const chip = (key, label, title) => `<button class="chip${filter === key ? " sel" : ""}${key && !n(key) ? " empty-epic" : ""}" data-filter="${esc(key ?? "")}"${title ? ` title="${esc(title)}"` : ""}>${esc(label)} <span class="n">${n(key)}</span></button>`;
  const bar = `<div class="bl-bar">
      <label class="search">${icon(`<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/>`, 13)}<input id="q" type="search" placeholder="Filter stories" aria-label="Filter stories" autocomplete="off" value="${esc(query)}"></label>
      <select id="repoFilter" aria-label="Repo">${option("", "All repos", repoFilter)}${repos().map((r) => option(r, r, repoFilter)).join("")}</select>
      <button class="btn primary" data-new-item="next"${data.epics.length ? "" : ` disabled title="Make an epic first"`}>+ Story</button>
    </div>
    <div class="chips">${chip(null, "All")}${data.epics.map((e) => chip(e.key, e.key, e.name)).join("")}<button class="chip add" data-new-epic>+ Epic</button></div>`;

  const epic = filter && data.epics.find((e) => e.key === filter);
  const ofEpic = epic ? data.items.filter((i) => i.epic === epic.key) : [];
  const linked = ofEpic.filter((i) => i.link).length;
  const epicRow = epic ? `<div class="epicrow"><span class="key">${esc(epic.key)}</span><span class="name">${esc(epic.name)}</span>
      <span class="count">${linked} linked · ${ofEpic.length - linked} own</span>
      <button class="btn sm" data-edit-epic="${esc(epic.key)}">Rename</button>
      <button class="btn sm danger" data-remove-epic="${esc(epic.key)}"${ofEpic.length ? ` disabled title="An epic goes only empty — it still has stories"` : ""}>Delete</button></div>` : "";

  const mine = data.items.filter(shown);
  const column = ([key, label]) => {
    const all = key === "done"
      ? mine.filter((i) => i.status === "done").sort((a, b) => String(b.doneAt ?? "").localeCompare(String(a.doneAt ?? "")))
      : mine.filter((i) => i.status !== "done" && i.horizon === key).sort(byOrder);
    const items = key === "done" ? all.slice(0, 20) : all;
    if (key === "done") {
      const latest = all[0] ? ` · latest: ${all[0].title.slice(0, 40)}, ${day(all[0].doneAt)}` : "";
      return `<div class="col done${doneOpen ? "" : " closed"}" data-drop="done"><button class="colhead" data-done-toggle aria-expanded="${doneOpen}"><b>DONE</b><span class="n">${all.length}</span><span class="hint" style="margin-left:auto">${esc(doneOpen ? "" : latest)}</span></button>
          ${items.map(card).join("")}${all.length > items.length ? `<button class="more">${all.length - items.length} more</button>` : ""}</div>`;
    }
    const add = `<button class="ib bare add" data-new-item="${key}" title="A new story for ${label}" aria-label="A new story for ${label}"${data.epics.length ? "" : " disabled"}>${icon(`<path d="M8 3v10M3 8h10"/>`, 13)}</button>`;
    return `<div class="col ${key}" data-drop="${key}"><div class="colhead"><b>${label.toUpperCase()}</b><span class="n">${items.length}</span>${add}</div>
        ${items.length ? items.map(card).join("") : `<div class="emptydrop">${key === "now" ? "Nothing now — drag a story here" : "nothing"}</div>`}</div>`;
  };
  // The phone's lanes: a tab each with its count, the chosen one below (Done unfolded).
  const inLane = (key) => mine.filter((i) => (key === "done" ? i.status === "done" : i.status !== "done" && i.horizon === key)).length;
  const lanes = `<div class="lanes" role="tablist" aria-label="Horizon">${COLUMNS.map(([key, label]) => `<button type="button" role="tab" aria-selected="${key === lane}" data-lane="${key}">${label}${key === "done" ? "" : ` <span class="n">${inLane(key)}</span>`}</button>`).join("")}</div>`;
  if (phone && lane === "done") doneOpen = true;
  const board = !data.epics.length
    ? `<p class="hint" style="margin:16px 12px">Start with an epic — a key like SHOP or OPS names its stories (SHOP-01, …).</p>`
    : phone ? `${lanes}<div class="board one">${column(COLUMNS.find(([key]) => key === lane) ?? COLUMNS[0])}</div>`
    : `<div class="board">${COLUMNS.map(column).join("")}</div>`;

  const html = bar + epicRow + board;
  if (html !== lastHtml) {
    lastHtml = html;
    root.innerHTML = html;
    if (typing) { const q = document.getElementById("q"); q.focus(); q.setSelectionRange(...typing); }
  }
}

// The repos the board's stories name: the repo filter's choices and the form's suggestions.
const repos = () => [...new Set(data.items.map((i) => i.repo).filter(Boolean))].sort();

// Who has the story: its assignee.
function whoLine(i) {
  if (i.status === "done") return "";
  return i.assignee ? `<span class="who">for ${esc(i.assignee)}</span>` : "";
}

// The board's mark: a story to the concept board (assistant/board), drawn by the architecture mode.
function card(i) {
  const epic = data.epics.find((e) => e.key === i.epic);
  const tags = [
    i.link ? `<span class="tg link" title="Linked Jira story">${esc(i.link)}</span>` : "",
    i.repo ? `<span class="tg">${esc(i.repo)}</span>` : "",
    i.kind === "content" ? `<span class="tg kind">no code</span>` : i.kind === "analysis" ? `<span class="tg kind">analyse first</span>` : "",
  ].join("");
  const done = i.status === "done";
  return `<button class="story${done ? " done" : ""}${form?.item?.id === i.id ? " sel" : ""}" data-item="${esc(i.id)}" draggable="true" title="${esc(i.desc.slice(0, 400))}">
      <span class="top"><span class="id">${esc(i.id)}</span>${epic && !done ? `<span class="ep">${esc(epic.name.length > 24 ? epic.key : epic.name)}</span>` : ""}${done ? `<span class="when">${esc(day(i.doneAt))}</span>` : i.size ? `<span class="size">${esc(i.size)}</span>` : ""}</span>
      <span class="st">${esc(i.title)}</span>
      ${tags && !done ? `<span class="tags">${tags}</span>` : ""}
      ${whoLine(i)}
    </button>`;
}

// ---- the sheet: a story, or a new one -----------------------------------------------------

function openItem(i, horizon = "next") {
  form = { mode: i ? "edit" : "new", item: i, horizon: i?.horizon ?? horizon, saving: false, confirm: false, op: null };
  const epics = data.epics.map((e) => option(e.key, `${e.key} · ${e.name}`, i?.epic ?? filter ?? data.epics[0]?.key)).join("");
  const sizes = [...new Set([...SIZES, ...(i?.size ? [i.size] : [])])];
  const open = i && i.status !== "done";
  pane.innerHTML = `
      <div class="phead"><span class="id">${i ? esc(i.id) : "New story"}</span><span class="state">${i?.status === "done" ? `done ${esc(day(i.doneAt))}` : ""}</span>
        <button class="ib bare" data-close title="Close (Esc)" aria-label="Close">${icon(`<path d="M4 4l8 8M12 4l-8 8"/>`)}</button></div>
      <label class="field"><span>Title</span><input id="fTitle" type="text" autocomplete="off" value="${esc(i?.title ?? "")}" placeholder="What should be done"></label>
      <div class="field"><span>Horizon</span><div class="hseg" role="group" aria-label="Horizon">
        ${HORIZONS.map(([k, l]) => `<button data-horizon="${k}" aria-pressed="${k === form.horizon}">${l}</button>`).join("")}</div></div>
      <div class="pair">
        <label class="field"><span>Epic</span><select id="fEpic"${i ? ` disabled title="A story keeps its epic"` : ""}>${epics}</select></label>
        <label class="field"><span>Size</span><select id="fSize">${option("", "—", i?.size ?? "")}${sizes.map((z) => option(z, z, i?.size ?? "")).join("")}</select></label>
      </div>
      <label class="field"><span>Repo</span><input id="fRepo" type="text" autocomplete="off" list="fRepos" value="${esc(i?.repo ?? "")}" placeholder="—"><datalist id="fRepos">${repos().map((r) => `<option value="${esc(r)}"></option>`).join("")}</datalist></label>
      <label class="field"><span>Jira story</span><input id="fLink" class="code" type="text" autocomplete="off" value="${esc(i?.link ?? "")}" placeholder="None — a story of our own">
        <span class="hint">The key of a Jira story, e.g. PROJ-123.</span></label>
      <div class="pair">
        <label class="field"><span>Assignee</span><input id="fAssignee" type="text" autocomplete="off" value="${esc(i?.assignee ?? "")}" placeholder="—"></label>
        <label class="field"><span>Kind</span><select id="fKind">${option("", "Code", i?.kind ?? "")}${option("content", "No code", i?.kind ?? "")}${option("analysis", "Analyse first", i?.kind ?? "")}</select></label>
      </div>
      <label class="field grow"><span>Description</span><textarea id="fDesc" placeholder="The goal, where, done when … (markdown)">${esc(i?.desc ?? "")}</textarea></label>
      <div class="pfoot"><span class="err" id="fErr"></span>
        <button class="btn primary" data-save>Save</button>
        ${i ? `<button class="btn" data-status="${open ? "done" : "open"}">${open ? "Mark done" : "Reopen"}</button>` : ""}
        ${open ? `<button class="ib" data-move="-1" title="Up within its horizon" aria-label="Up within its horizon">↑</button><button class="ib" data-move="1" title="Down within its horizon" aria-label="Down within its horizon">↓</button>` : ""}
        ${i ? `<button class="btn danger" data-remove>Delete</button>` : ""}
      </div>`;
  render();
  document.getElementById("fTitle").focus();
}

function closePane() { form = null; pane.innerHTML = ""; render(); }
const v = (id) => document.getElementById(id)?.value ?? "";
function busy(box, f, on) {
  f.saving = on;
  for (const b of box.querySelectorAll(".pfoot button, .ovfoot button")) b.disabled = on;
  const e = box.querySelector(".err");
  if (on && e) e.textContent = "";
}
function send(f, op, fields) { f.op = op; post({ type: "op", op, ...fields }); }

function saveItem() {
  if (!form || form.saving) return;
  const body = { title: v("fTitle"), desc: v("fDesc"), horizon: form.horizon, repo: v("fRepo").trim() || null, assignee: v("fAssignee").trim() || null, size: v("fSize") || null, kind: v("fKind") || null, link: v("fLink").trim().toUpperCase() || null };
  busy(pane, form, true);
  if (form.mode === "new") send(form, "addItem", { body: { ...body, epic: v("fEpic") } });
  else send(form, "editItem", { id: form.item.id, body });
}

// Up or down among the open stories of its horizon (as the board shows them): an order between its new neighbours.
function move(step) {
  const i = data.items.find((x) => x.id === form.item.id);
  if (!i) return;
  const list = data.items.filter((x) => x.status !== "done" && x.horizon === i.horizon && shown(x)).sort(byOrder);
  const at = list.findIndex((x) => x.id === i.id), to = at + step;
  if (to < 0 || to >= list.length) return;
  const a = list[to], b = list[to + step];
  const order = b ? (a.order + b.order) / 2 : a.order + step;
  busy(pane, form, true);
  send(form, "editItem", { id: i.id, body: { order }, keep: true });
}

// ---- the epic form ------------------------------------------------------------------------

function openEpic(key) {
  const e = key ? data.epics.find((x) => x.key === key) : null;
  epicForm = { mode: e ? "edit" : "new", key: e?.key ?? null, saving: false, op: null };
  overlay.innerHTML = `<div class="ov" role="dialog" aria-modal="true"><div class="ovbox">
      <div class="ovhead"><span class="ovt">${e ? esc(e.key) : "New epic"}</span><button class="ib bare" data-close title="Close (Esc)" aria-label="Close">${icon(`<path d="M4 4l8 8M12 4l-8 8"/>`)}</button></div>
      <div class="ovbody">
        ${e ? "" : `<label>Key<input id="eKey" class="code" type="text" autocomplete="off" maxlength="10" placeholder="SHOP"></label>
        <p class="hint">2-10 capital letters and digits; it names the stories (AMCON-01). Whether a story belongs to a Jira story is set on the story.</p>`}
        <label>Name<input id="eName" type="text" autocomplete="off" value="${esc(e?.name ?? "")}" placeholder="What the epic is about"></label>
      </div>
      <div class="ovfoot"><span class="err"></span><button class="btn" data-close>Cancel</button><button class="btn primary" data-save>Save</button></div>
    </div></div>`;
  document.getElementById(e ? "eName" : "eKey").focus();
}
function closeEpic() { epicForm = null; overlay.innerHTML = ""; }
function saveEpic() {
  if (!epicForm || epicForm.saving) return;
  busy(overlay, epicForm, true);
  if (epicForm.mode === "new") send(epicForm, "addEpic", { body: { key: v("eKey").trim().toUpperCase(), name: v("eName") } });
  else send(epicForm, "editEpic", { key: epicForm.key, body: { name: v("eName") } });
}

// ---- drag and drop: a story to another horizon, to Done (ticked off), out of Done (open again), or to its place ----

let drag = null;          // { id } while a card is dragged
let renderLater = false;  // a reload that came during the drag
const dropline = document.createElement("div");
dropline.className = "dropline";

function endDrag() {
  drag = null;
  dropline.remove();
  for (const el of root.querySelectorAll(".dragging, .col.over")) el.classList.remove("dragging", "over");
  if (renderLater) { renderLater = false; render(); }
}
// Where in a column the card lands: before the first other card whose middle is below the pointer.
function landing(col, y) {
  const cards = [...col.querySelectorAll(".story[data-item]")].filter((c) => c.dataset.item !== drag.id);
  const before = cards.find((c) => { const r = c.getBoundingClientRect(); return y < r.top + r.height / 2; }) ?? null;
  return { cards, before };
}
root.addEventListener("dragstart", (ev) => {
  const c = ev.target.closest?.(".story[data-item]");
  if (!c) return;
  drag = { id: c.dataset.item };
  ev.dataTransfer.effectAllowed = "move";
  ev.dataTransfer.setData("text/plain", drag.id);
  requestAnimationFrame(() => c.classList.add("dragging"));
});
root.addEventListener("dragend", () => { if (drag) endDrag(); });
root.addEventListener("dragover", (ev) => {
  const col = drag && ev.target.closest?.(".col[data-drop]");
  if (!col) return;
  ev.preventDefault();
  ev.dataTransfer.dropEffect = "move";
  for (const el of root.querySelectorAll(".col.over")) if (el !== col) el.classList.remove("over");
  col.classList.add("over");
  // Done is sorted by when: a place there means nothing.
  if (col.dataset.drop === "done") { dropline.remove(); return; }
  const { before } = landing(col, ev.clientY);
  if (before) col.insertBefore(dropline, before); else col.append(dropline);
});
root.addEventListener("drop", (ev) => {
  const col = drag && ev.target.closest?.(".col[data-drop]");
  if (!col) return;
  ev.preventDefault();
  const i = data.items.find((x) => x.id === drag.id);
  const to = col.dataset.drop;
  const { cards, before } = landing(col, ev.clientY);
  endDrag();
  if (!i) return;
  let body;
  if (to === "done") {
    if (i.status === "done") return;
    body = { status: "done" };
  } else {
    // An order between its new neighbours, as ↑ / ↓ in the sheet make one.
    const list = cards.map((c) => data.items.find((x) => x.id === c.dataset.item)).filter(Boolean);
    const at = before ? list.findIndex((x) => x.id === before.dataset.item) : list.length;
    const prev = list[at - 1], next = list[at];
    const order = prev && next ? (prev.order + next.order) / 2 : prev ? prev.order + 1 : next ? next.order - 1 : i.order;
    if (i.status !== "done" && i.horizon === to && order === i.order) return;
    body = { horizon: to, order, ...(i.status === "done" ? { status: "open" } : {}) };
  }
  // Shown at once; the reload after the edit confirms it, or puts it back where it was.
  Object.assign(i, body, body.status === "done" ? { doneAt: new Date().toISOString() } : body.status === "open" ? { doneAt: null } : {});
  if (form?.item?.id === i.id && body.horizon) {
    form.horizon = body.horizon;
    for (const btn of pane.querySelectorAll("[data-horizon]")) btn.setAttribute("aria-pressed", String(btn.dataset.horizon === form.horizon));
  }
  render();
  post({ type: "op", op: "editItem", id: i.id, body, drag: true });
});

// ---- events -------------------------------------------------------------------------------

root.addEventListener("click", (ev) => {
  // The card's board mark, before the card itself opens its story.
  if (ev.target.closest("[data-done-toggle]")) { doneOpen = !doneOpen; keep(); render(); return; }
  const ln = ev.target.closest("[data-lane]");
  if (ln) { lane = ln.dataset.lane; keep(); render(); return; }
  const t = ev.target.closest("[data-filter],[data-new-epic],[data-new-item],[data-edit-epic],[data-remove-epic],[data-item]");
  if (!t || t.disabled) return;
  if (t.dataset.filter !== undefined) { filter = t.dataset.filter || null; keep(); render(); }
  else if (t.hasAttribute("data-new-epic")) openEpic(null);
  else if (t.dataset.newItem) openItem(null, t.dataset.newItem);
  else if (t.dataset.editEpic) openEpic(t.dataset.editEpic);
  else if (t.dataset.removeEpic) post({ type: "op", op: "removeEpic", key: t.dataset.removeEpic });
  else if (t.dataset.item) openItem(data.items.find((i) => i.id === t.dataset.item));
});
// The phone: a swipe across the board goes to the lane beside (a story is moved in its sheet, not dragged).
let swipe = null;
root.addEventListener("touchstart", (ev) => { swipe = phone && ev.touches.length === 1 && ev.target.closest(".board") ? { x: ev.touches[0].clientX, y: ev.touches[0].clientY } : null; }, { passive: true });
root.addEventListener("touchend", (ev) => {
  if (!swipe) return;
  const dx = ev.changedTouches[0].clientX - swipe.x, dy = ev.changedTouches[0].clientY - swipe.y;
  swipe = null;
  if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
  const i = COLUMNS.findIndex(([key]) => key === lane), to = COLUMNS[i + (dx < 0 ? 1 : -1)];
  if (to) { lane = to[0]; keep(); render(); }
}, { passive: true });
root.addEventListener("input", (ev) => {
  if (ev.target.id === "q") { query = ev.target.value; keep(); render(); }
  else if (ev.target.id === "repoFilter") { repoFilter = ev.target.value; keep(); render(); }
});

pane.addEventListener("click", (ev) => {
  const t = ev.target.closest("button");
  if (!t || !form) return;
  if (t.hasAttribute("data-close")) closePane();
  else if (t.dataset.horizon) {
    form.horizon = t.dataset.horizon;
    for (const b of pane.querySelectorAll("[data-horizon]")) b.setAttribute("aria-pressed", String(b.dataset.horizon === form.horizon));
  }
  else if (t.hasAttribute("data-save")) saveItem();
  else if (t.dataset.status) { busy(pane, form, true); send(form, "editItem", { id: form.item.id, body: { status: t.dataset.status } }); }
  else if (t.dataset.move) move(Number(t.dataset.move));
  else if (t.hasAttribute("data-remove")) {
    // Two clicks: the first asks.
    if (!form.confirm) { form.confirm = true; t.textContent = "Really delete?"; return; }
    busy(pane, form, true);
    send(form, "removeItem", { id: form.item.id });
  }
});

// The backdrop closes the epic form only on a click that also started there (not a text selection dragged out of a field).
let downOnBackdrop = false;
overlay.addEventListener("mousedown", (ev) => { downOnBackdrop = ev.target.classList.contains("ov"); });
overlay.addEventListener("click", (ev) => {
  if ((downOnBackdrop && ev.target.classList.contains("ov")) || ev.target.closest("[data-close]")) { closeEpic(); return; }
  if (ev.target.closest("[data-save]")) saveEpic();
});

document.addEventListener("keydown", (ev) => {
  if (!active()) return;
  const f = epicForm ? "epic" : form ? "item" : null;
  if (!f) return;
  if (ev.key === "Escape") escape();
  else if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); if (f === "epic") saveEpic(); else saveItem(); }
});

function receive(m) {
  if (m.type === "boardOffline") { offline = true; render(); return; }
  if (m.type === "board") { offline = false; data = m.data; render(); return; }
  if (m.type !== "opDone" || m.drag) return;
  // An epic: saved closes its form (a new one becomes the filter); refused: it stays and says why.
  if (epicForm?.op) {
    const f = epicForm;
    if (!m.ok) { busy(overlay, f, false); overlay.querySelector(".err").textContent = m.error; f.op = null; return; }
    if (f.op === "addEpic" && m.data?.key) { filter = m.data.key; keep(); }
    closeEpic();
    return;
  }
  if (!form?.op) return;
  const op = form.op;
  form.op = null;
  if (!m.ok) { busy(pane, form, false); document.getElementById("fErr").textContent = m.error; return; }
  // Saved: the sheet shows the story as it now is (a new one gets its id); deleted: it closes; moved: it stays as it is.
  if (op === "removeItem") closePane();
  else if (m.keep) busy(pane, form, false);
  else openItem(m.data);
}

function escape() {
  if (epicForm) closeEpic(); else if (form) closePane(); else return false;
  return true;
}

// Whether a story's sheet or the epic form shows (the touch views: a detail, the phone's bar goes).
const detail = () => !!(form || epicForm);

return { render, receive, escape, detail };
}
