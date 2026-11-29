// media/holodeck.js — the orbit's Holodeck station: a fast 3D renderer of glowing holograms. A hologram is drawn part by
// part as its lines stream in: assistant/holodeck/ checks each line on the server, assistant/orbitHost.js follows a
// build and posts orbit:holo with the lines the page lacks. A system (components, flows as light running along links)
// or an object (real proportions); explode, section, labels, a part's card. three.js comes from media/vendor/three,
// imported on first use. The orbit offers it on the PC only (not on touch yet).
(function () {
  "use strict";
  const VENDOR = new URL("vendor/three/", document.currentScript.src).href;
  let lib = null;
  const loadThree = () => (lib ??= Promise.all([
    import(VENDOR + "three.module.min.js"), import(VENDOR + "OrbitControls.js"), import(VENDOR + "CSS2DRenderer.js"),
    import(VENDOR + "ConvexGeometry.js"), import(VENDOR + "RoundedBoxGeometry.js"),
  ]).then(([THREE, oc, css, cv, rb]) => ({
    THREE, OrbitControls: oc.OrbitControls, CSS2DRenderer: css.CSS2DRenderer, CSS2DObject: css.CSS2DObject,
    ConvexGeometry: cv.ConvexGeometry, RoundedBoxGeometry: rb.RoundedBoxGeometry,
  })).catch((e) => { lib = null; throw e; }));

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const fmt = (ms) => (ms == null ? "–" : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  class LineError extends Error {}

  window.mountHolodeck = function mountHolodeck({ root, post, active }) {
    root.innerHTML = `
      <form class="hd-bar" autocomplete="off">
        <input class="hd-in" name="subject" placeholder="A system or a thing — your own service, Kafka, V8 engine" aria-label="What to build">
        <span class="hd-seg" role="group" aria-label="Lens">
          <button type="button" data-lens="auto" aria-pressed="true" title="Software and concepts as a system, physical things as an object">Auto</button><button type="button" data-lens="system" aria-pressed="false" title="Components and flows">System</button><button type="button" data-lens="object" aria-pressed="false" title="The physical thing, in real proportions">Object</button>
        </span>
        <label class="hd-pick" title="The model that designs it — kept for the next builds, by voice too"><span>Model</span><select data-model disabled><option>…</option></select></label>
        <label class="hd-pick" title="How long it thinks before the first part: Off about 2 s, Medium about 9 s, High about 30 s"><span>Thinking</span><select data-thinking disabled><option>…</option></select></label>
        <button type="submit" class="hd-go">Build</button>
      </form>
      <div class="hd-recent" aria-label="Recent holograms"></div>
      <div class="hd-stage">
        <canvas class="hd-canvas" aria-label="Hologram. Drag to turn, scroll to zoom, click a part; again: its group."></canvas>
        <div class="hd-labels"></div>
        <div class="hd-head"><div class="hd-eye">Holodeck</div><div class="hd-title"></div><div class="hd-sum"></div><div class="hd-status"></div></div>
        <dl class="hd-metrics" hidden>
          <div><dt>Model</dt><dd data-m="model">–</dd></div>
          <div><dt>First part</dt><dd data-m="part">–</dd></div>
          <div><dt>Complete</dt><dd data-m="done">–</dd></div>
          <div><dt>Parts</dt><dd data-m="parts">–</dd></div>
          <div><dt>Rejected</dt><dd data-m="rej">–</dd></div>
        </dl>
        <div class="hd-empty">Name a system or a thing above. Your own systems are drawn from the atlas and the knowledge net; the rest from general knowledge. Asking by voice or in the chat works too.</div>
        <div class="hd-card" hidden><div class="hd-ck"></div><div class="hd-cn"></div><div class="hd-cp"></div><p class="hd-ci"></p><button type="button" class="hd-crm" data-card-remove title="Take it out of the hologram, with all that sits in it">Remove</button><button type="button" class="hd-x" data-card-close aria-label="Close">×</button></div>
        <div class="hd-knew" hidden></div>
        <div class="hd-change" hidden>
          <div class="hd-kh">Add to it or connect parts</div>
          <ol class="hd-changes"></ol>
          <form class="hd-cform" autocomplete="off">
            <input class="hd-cin" name="change" placeholder="An oxygen atom · connect hydrogen and oxygen" aria-label="What to add or connect">
            <button type="submit" class="hd-go">Add</button>
          </form>
          <p class="hd-dim hd-chint"></p>
        </div>
        <div class="hd-tools" role="toolbar" aria-label="View">
          <label class="hd-tr">Explode <input type="range" data-explode min="0" max="100" value="0"></label>
          <span class="hd-tg"><button type="button" data-section aria-pressed="false">Section</button><span class="hd-seg" role="group" aria-label="Section axis"><button type="button" data-axis="x" aria-pressed="false">x</button><button type="button" data-axis="y" aria-pressed="false">y</button><button type="button" data-axis="z" aria-pressed="true">z</button></span><input type="range" data-section-pos min="-100" max="100" value="0" disabled aria-label="Section position"></span>
          <span class="hd-tr">Labels <span class="hd-seg" role="group" aria-label="Labels"><button type="button" data-label="off" aria-pressed="false">Off</button><button type="button" data-label="main" aria-pressed="true">Main</button><button type="button" data-label="all" aria-pressed="false">All</button></span></span>
          <button type="button" data-spin aria-pressed="${!reduce}">Spin</button>
          <button type="button" data-fit>Fit</button>
          <button type="button" data-change aria-pressed="false" title="Add parts to it or connect them — or say it in the chat">＋ Add</button>
          <button type="button" data-knew aria-pressed="false" title="What was known about it, and what was refused">Knew</button>
        </div>
      </div>`;
    const $ = (sel) => root.querySelector(sel);
    const ui = {
      form: $(".hd-bar"), input: $(".hd-in"), recent: $(".hd-recent"), stage: $(".hd-stage"), canvas: $(".hd-canvas"), labels: $(".hd-labels"),
      title: $(".hd-title"), eye: $(".hd-eye"), sum: $(".hd-sum"), status: $(".hd-status"), metrics: $(".hd-metrics"), empty: $(".hd-empty"),
      card: $(".hd-card"), knew: $(".hd-knew"), explode: $("[data-explode]"), sectionPos: $("[data-section-pos]"),
      model: $("[data-model]"), thinking: $("[data-thinking]"),
      change: $(".hd-change"), changes: $(".hd-changes"), cform: $(".hd-cform"), cin: $(".hd-cin"), chint: $(".hd-chint"),
    };

    let lens = "auto";
    let picks = null;   // the model and thinking the pickers show: { model, thinking, models, thinkingLabels, assistantName } (the host's)
    let asked = null;   // a change sent from here until the hologram shows it: { id, text }, or { id, text, error } refused
    let items = [];     // the recent holograms
    let view = null;    // the hologram shown: { id, subject, next (lines drawn), data (the host's last word), clientRejected }
    let waiting = null; // a subject this page asked to build, until its hologram's id comes
    let gl = null, glReady = null, glError = null;
    const backlog = []; // lines that came before three.js was in

    // ── what the page says without the 3D side ──
    function setStatus(text, state = "") { ui.status.textContent = text; ui.status.className = `hd-status ${state}`; }
    const modelLabel = (id) => picks?.models.find((m) => m.id === id)?.label ?? id;
    const who = () => picks?.assistantName ?? "the assistant";
    // The pickers: the models, and the thinking the picked one takes (Opus 5.5 and Fable 5.1 always think, Haiku 4.5
    // never). Options are redrawn only when they change, so an open list stays open.
    const drawnOptions = new Map();
    function drawPicks() {
      if (!picks) return;
      const fill = (sel, opts) => {
        const html = opts.map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join("");
        if (drawnOptions.get(sel) !== html) { sel.innerHTML = html; drawnOptions.set(sel, html); }
      };
      fill(ui.model, picks.models.map((m) => [m.id, m.label]));
      const m = picks.models.find((x) => x.id === picks.model);
      fill(ui.thinking, (m?.thinking ?? []).map((t) => [t, picks.thinkingLabels?.[t] ?? t]));
      ui.model.value = picks.model;
      ui.thinking.value = picks.thinking;
      ui.model.disabled = ui.thinking.disabled = false;
    }
    function savePicks() { post({ type: "orbit:holoSettings", model: picks.model, thinking: picks.thinking }); }
    // The recent ones: a name opens it, × (or Del on it) deletes it — not while it is being built.
    function drawRecent() {
      ui.recent.innerHTML = items.slice(0, 10).map((i) => {
        const building = i.status === "gathering" || i.status === "writing";
        const name = i.title || i.subject;
        return `<span class="hd-chip${view?.id === i.id ? " on" : ""}${i.status === "failed" ? " bad" : ""}">`
          + `<button type="button" class="hd-cl" data-id="${esc(i.id)}" title="${esc(`${i.subject}${i.lens ? ` · ${i.lens}` : ""}${i.parts ? ` · ${i.parts} parts` : ""}`)}">${esc(name)}${building ? " …" : ""}</button>`
          + (building ? "" : `<button type="button" class="hd-cx" data-del="${esc(i.id)}" title="Delete" aria-label="Delete ${esc(name)}">×</button>`)
          + "</span>";
      }).join("");
    }
    function remove(id) {
      items = items.filter((i) => i.id !== id);
      if (view?.id === id) { reset(); view = null; setStatus(""); }
      drawHead();
      post({ type: "orbit:holoDelete", id });
    }
    function drawHead() {
      const d = view?.data;
      ui.empty.hidden = !!(view || waiting);
      ui.eye.textContent = d?.lensUsed ? `Holodeck · ${d.lensUsed}` : "Holodeck";
      ui.title.textContent = d?.title ?? view?.subject ?? waiting?.subject ?? "";
      ui.sum.textContent = view?.summary ?? "";
      ui.metrics.hidden = !d;
      if (d) {
        const t = d.timings ?? {};
        const rejected = (d.rejected?.length ?? 0) + (view.clientRejected?.length ?? 0);
        const model = ui.metrics.querySelector('[data-m="model"]');
        model.textContent = d.model ? `${modelLabel(d.model)} · ${d.thinking}` : "–";
        model.title = d.model ? `${d.model}, thinking ${d.thinking}` : "";
        ui.metrics.querySelector('[data-m="part"]').textContent = t.firstPart != null ? fmt(t.firstPart) : d.status === "gathering" || d.status === "writing" ? "…" : "–";
        ui.metrics.querySelector('[data-m="done"]').textContent = t.done != null ? fmt(t.done) : d.status === "failed" ? "–" : "…";
        ui.metrics.querySelector('[data-m="parts"]').textContent = String(gl?.partCount() ?? 0);
        const rej = ui.metrics.querySelector('[data-m="rej"]');
        rej.textContent = String(rejected);
        rej.className = rejected ? "bad" : "";
      }
      drawRecent();
      if (!ui.knew.hidden) drawKnew();
      if (!ui.change.hidden) drawChanges();
    }
    function statusOf(d) {
      if (!d) return ["", ""];
      const last = d.changes?.at(-1);
      if (d.status === "writing" && last?.status === "writing") return [`Adding “${last.text}”…`, "busy"];
      const c = d.context;
      const knew = c ? (c.units || c.facts ? `knew ${c.units} atlas units, ${c.facts} facts` : "no stored knowledge — general knowledge") : "";
      if (d.status === "gathering") return [`Looking up what ${who()} knows…`, "busy"];
      if (d.status === "writing" && d.timings?.firstText == null) return [d.thinking && d.thinking !== "off" ? `Thinking first (${d.thinking})… ${knew}` : `Designing… ${knew}`, "busy"];
      if (d.status === "writing") return [`Building… ${knew}`, "busy"];
      if (d.status === "failed") return [`Failed: ${d.error ?? "no reason given"}`, "err"];
      return [[`Complete`, knew, c?.note].filter(Boolean).join(" · "), "ok"];
    }
    // What the assistant knew about it (the atlas, the knowledge net), and the lines refused — on the server and here.
    function drawKnew() {
      const d = view?.data, c = d?.context;
      const refused = [...(d?.rejected ?? []).map((r) => ({ ...r, where: "server" })), ...(view?.clientRejected ?? []).map((r) => ({ ...r, where: "drawing" }))];
      ui.knew.innerHTML = !d ? '<p class="hd-dim">Nothing built yet.</p>'
        : `<div class="hd-kh">What ${esc(who())} knew${c ? ` · ${c.units} atlas units · ${c.facts} facts` : ""}</div>`
          + (c?.note ? `<p class="hd-warn">${esc(c.note)}</p>` : "")
          + (c?.known ? `<pre class="hd-pre">${esc(c.known)}</pre>` : '<p class="hd-dim">Nothing stored about it: drawn from general knowledge.</p>')
          + (refused.length ? `<div class="hd-kh">Refused · ${refused.length}</div>` + refused.map((r) => `<div class="hd-rej"><b>${esc(r.error)}</b> <i>${r.where}</i>${r.raw ? `<code>${esc(r.raw)}</code>` : ""}</div>`).join("") : "");
    }

    // Add to it or connect parts: each change asked and what came of it; the field takes one on a finished hologram.
    function resultOf(c) {
      if (c.status === "sent") return ["sent…", "busy"];
      if (c.status === "writing") return ["adding…", "busy"];
      if (c.status === "not-taken") return [`not taken: ${c.error}`, "bad"];
      if (c.status === "failed") return [`failed: ${c.error ?? "no reason given"}`, "bad"];
      const n = (t) => c.added.filter((a) => a.t === t).length;
      const got = [[n("part"), "part"], [n("grp"), "group"], [n("link"), "link"]].filter(([k]) => k).map(([k, w]) => `+${k} ${w}${k > 1 ? "s" : ""}`);
      if (c.removed?.length) got.push(`−${c.removed.length} taken away`);
      return [[got.length ? got.join(", ") : "nothing added", c.refused?.length ? `${c.refused.length} refused` : "", c.timings?.done ? fmt(c.timings.done) : ""].filter(Boolean).join(" · "), ""];
    }
    function drawChanges() {
      const d = view?.data;
      const list = [...(d?.changes ?? [])];
      if (asked && asked.id === view?.id) list.push({ text: asked.text, status: asked.error ? "not-taken" : "sent", error: asked.error });
      ui.changes.innerHTML = list.map((c) => { const [text, state] = resultOf(c); return `<li><q>${esc(c.text)}</q><span class="${state}">${esc(text)}</span></li>`; }).join("");
      const ready = d?.status === "done" && !(asked && !asked.error && asked.id === view?.id);
      ui.cin.disabled = ui.cform.querySelector("button").disabled = !ready;
      ui.chint.textContent = !view ? "Build a hologram or open one, then add to it here — or say it in the chat: “connect the two”."
        : !d || ready ? "" : d.status === "failed" ? "Nothing came through to add to." : "Wait until it is complete.";
    }
    function toggleChange(on) {
      ui.change.hidden = !on;
      $("[data-change]").setAttribute("aria-pressed", String(on));
      if (!on) return;
      toggleKnew(false);
      drawChanges();
      if (!ui.cin.disabled) ui.cin.focus();
    }
    // Remove on a part's card: the first click asks (the button says what goes), a second within 4 s takes it away —
    // a del line from the host, drawn when it comes.
    let armed = null;
    function removeSelected(button) {
      const s = gl?.selection();
      if (!s || !view) return;
      if (view.data?.status !== "done") { setStatus("Wait until it is complete.", "err"); return; }
      if (armed?.id !== s.id || Date.now() - armed.at > 4000) {
        armed = { id: s.id, at: Date.now() };
        button.textContent = s.kind === "grp" ? `Remove “${s.name}” and its ${s.parts} part${s.parts === 1 ? "" : "s"}?` : `Remove “${s.name}”?`;
        button.classList.add("armed");
        return;
      }
      armed = null;
      gl.select(null);
      setStatus(`Taking away “${s.name}”…`, "busy");
      post({ type: "orbit:holoRemove", id: view.id, part: s.id });
    }
    function removeFailed(id, error) {
      if (view?.id === id) setStatus(`Could not take it away: ${error}`, "err");
    }
    // The host could not take a change from here (a hologram still building, a pair the model cannot do).
    function changeFailed(id, text, error) {
      if (asked?.id !== id || asked.text !== text) return;
      asked = { ...asked, error };
      setStatus(`The change did not go in: ${error}`, "err");
      drawChanges();
    }

    // ── the 3D side, once three.js is in ──
    function ensureGl() {
      glReady ??= loadThree().then((l) => {
        gl = createGl(l, ui, { onSelect: drawHead, onReject: (r) => { view?.clientRejected.push(r); drawHead(); } });
        for (const line of backlog.splice(0)) gl.apply(line);
        if (view?.data?.status === "done" || view?.data?.status === "failed") gl.finished();
        drawHead();
        return gl;
      }).catch((e) => {
        glReady = null;
        glError = e;
        setStatus(`The 3D engine did not load: ${e.message}`, "err");
        throw e;
      });
      return glReady;
    }
    let running = false;
    function loop() {
      if (running) return;
      running = true;
      const frame = (now) => {
        if (!active() || !gl) { running = false; return; }
        gl.frame(now);
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }
    function render() {
      drawHead();
      if (!active()) return;
      ensureGl().then(() => { gl.resize(); loop(); }).catch(() => {});
    }
    new ResizeObserver(() => { if (gl && active()) gl.resize(); }).observe(ui.stage);

    function reset() {
      backlog.length = 0;
      gl?.reset();
      ui.card.hidden = true;
    }
    function apply(lines) {
      for (const line of lines) {
        if (line.t === "obj" && view) view.summary = line.summary;
        if (gl) gl.apply(line); else backlog.push(line);
      }
    }
    function adopt(id, subject) {
      reset();
      view = { id, subject, next: 0, data: null, clientRejected: [], summary: "" };
      waiting = null;
    }

    // The host's word about a hologram: its state and the lines since the page's last.
    function receive(d) {
      if (!d?.id) return;
      if (view?.id !== d.id) {
        if (!(waiting && d.subject === waiting.subject && (d.status === "gathering" || d.status === "writing" || d.from === 0))) return; // not the one shown
        adopt(d.id, d.subject);
      }
      if (d.from > view.next) { reset(); view.next = 0; post({ type: "orbit:holoOpen", id: view.id }); return; } // lines missed: all of them again
      const fresh = d.lines.slice(view.next - d.from);
      view.next = d.next;
      view.data = d;
      const latest = d.changes?.at(-1);
      if (asked?.id === d.id && !asked.error && latest?.text === asked.text && Date.parse(latest.at) >= asked.sentAt - 5000) asked = null; // it shows now
      apply(fresh);
      const [text, state] = statusOf(d);
      setStatus(text, state);
      if ((d.status === "done" || d.status === "failed") && gl) gl.finished();
      drawHead();
      if (active() && !gl && !glError) render();
    }
    function list(next) { items = next ?? []; drawRecent(); }
    // A build started anywhere (a voice or chat turn, this page): shown from its first line.
    function show(id, subject) {
      if (view?.id === id) return;
      if (waiting && subject !== waiting.subject) return; // this page waits for its own
      adopt(id, subject);
      setStatus("Starting…", "busy");
      drawHead();
    }
    // One built before: all its lines from the host.
    function open(id) {
      if (view?.id === id) { render(); return; }
      const i = items.find((x) => x.id === id);
      adopt(id, i?.subject ?? "");
      setStatus("Loading…", "busy");
      post({ type: "orbit:holoOpen", id });
      drawHead();
      render();
    }
    function build(subject) {
      subject = String(subject ?? "").trim();
      if (!subject) return;
      reset();
      view = null;
      waiting = { subject };
      setStatus("Starting…", "busy");
      drawHead();
      post({ type: "orbit:holoBuild", subject, lens, ...(picks && { model: picks.model, thinking: picks.thinking }) });
      render();
    }
    // The host's word on the pickers (saved, or as Settings left them).
    function settings(s) {
      if (!s?.models) return;
      picks = s;
      drawPicks();
      drawHead();
    }
    // A build the server refused before it began: said where it would have shown.
    function failed(subject, error) {
      if (waiting?.subject !== subject) return;
      waiting = null;
      setStatus(`Failed: ${error}`, "err");
      drawHead();
    }
    function escape() {
      if (gl?.hasSelection()) { gl.select(null); return true; }
      if (!ui.change.hidden) { toggleChange(false); return true; }
      if (!ui.knew.hidden) { toggleKnew(false); return true; }
      return false;
    }
    function toggleKnew(on) {
      ui.knew.hidden = !on;
      $("[data-knew]").setAttribute("aria-pressed", String(on));
      if (on) { toggleChange(false); drawKnew(); }
    }

    // ── the controls ──
    ui.form.addEventListener("submit", (e) => { e.preventDefault(); build(ui.input.value); ui.input.value = ""; });
    root.querySelectorAll("[data-lens]").forEach((b) => b.addEventListener("click", () => {
      lens = b.dataset.lens;
      root.querySelectorAll("[data-lens]").forEach((o) => o.setAttribute("aria-pressed", String(o === b)));
    }));
    // A model that cannot think as picked takes the least it can (Off → Low on Opus 5.5, anything → Off on Haiku 4.5).
    ui.model.addEventListener("change", () => {
      const m = picks?.models.find((x) => x.id === ui.model.value);
      if (!m) return;
      picks = { ...picks, model: m.id, thinking: m.thinking.includes(picks.thinking) ? picks.thinking : m.thinking[0] };
      drawPicks();
      savePicks();
    });
    ui.thinking.addEventListener("change", () => {
      if (!picks) return;
      picks = { ...picks, thinking: ui.thinking.value };
      savePicks();
    });
    ui.recent.addEventListener("click", (e) => {
      const del = e.target.closest("[data-del]");
      if (del) { remove(del.dataset.del); return; }
      const b = e.target.closest("[data-id]");
      if (b) open(b.dataset.id);
    });
    ui.recent.addEventListener("keydown", (e) => {
      const b = e.key === "Delete" && e.target.closest(".hd-chip")?.querySelector("[data-del]");
      if (b) { e.preventDefault(); remove(b.dataset.del); }
    });
    ui.explode.addEventListener("input", () => gl?.setExplode(Number(ui.explode.value) / 100));
    $("[data-section]").addEventListener("click", (e) => {
      const on = e.currentTarget.getAttribute("aria-pressed") !== "true";
      e.currentTarget.setAttribute("aria-pressed", String(on));
      ui.sectionPos.disabled = !on;
      gl?.setSection({ on });
    });
    root.querySelectorAll("[data-axis]").forEach((b) => b.addEventListener("click", () => {
      root.querySelectorAll("[data-axis]").forEach((o) => o.setAttribute("aria-pressed", String(o === b)));
      const btn = $("[data-section]");
      if (btn.getAttribute("aria-pressed") !== "true") { btn.setAttribute("aria-pressed", "true"); ui.sectionPos.disabled = false; }
      gl?.setSection({ on: true, axis: b.dataset.axis });
    }));
    ui.sectionPos.addEventListener("input", () => gl?.setSection({ pos: Number(ui.sectionPos.value) / 100 }));
    root.querySelectorAll("[data-label]").forEach((b) => b.addEventListener("click", () => {
      root.querySelectorAll("[data-label]").forEach((o) => o.setAttribute("aria-pressed", String(o === b)));
      gl?.setLabels(b.dataset.label);
    }));
    $("[data-spin]").addEventListener("click", (e) => {
      const on = e.currentTarget.getAttribute("aria-pressed") !== "true";
      e.currentTarget.setAttribute("aria-pressed", String(on));
      gl?.setSpin(on);
    });
    $("[data-fit]").addEventListener("click", () => gl?.fit(true));
    $("[data-knew]").addEventListener("click", () => toggleKnew(ui.knew.hidden));
    $("[data-change]").addEventListener("click", () => toggleChange(ui.change.hidden));
    ui.cform.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = ui.cin.value.trim();
      if (!text || !view || view.data?.status !== "done") return;
      asked = { id: view.id, text, sentAt: Date.now() };
      ui.cin.value = "";
      setStatus(`Adding “${text}”…`, "busy");
      post({ type: "orbit:holoChange", id: view.id, change: text, ...(picks && { model: picks.model, thinking: picks.thinking }) });
      drawChanges();
    });
    $("[data-card-close]").addEventListener("click", () => gl?.select(null));
    $("[data-card-remove]").addEventListener("click", (e) => removeSelected(e.currentTarget));
    drawHead();

    return { render, receive, list, show, open, build, escape, settings, failed, changeFailed, removeFailed };
  };

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  // The 3D side: a tree of groups and parts, every node placed under every copy of its parent; links between them.
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  function createGl(lib, ui, { onSelect, onReject }) {
    const { THREE, OrbitControls, CSS2DRenderer, CSS2DObject, ConvexGeometry, RoundedBoxGeometry } = lib;
    const OBJECT_RADIUS = 3.2;   // every hologram is scaled to this, as on the concept board
    const FLOOR_Y = -4;
    const HOME_DIR = new THREE.Vector3(6.2, 3.1, 7.6).normalize();
    const STICK = new THREE.CylinderGeometry(1, 1, 1, 16, 1, true); // a solid link: radius 1, length 1 along y, scaled per pair
    const STICK_UP = new THREE.Vector3(0, 1, 0);
    const deg = THREE.MathUtils.degToRad;
    const PALETTE = { ice: "#7cc8ff", white: "#e6f4ff", amber: "#ffb86b", red: "#ff6b6b", green: "#6bffb8", violet: "#b58cff" };
    const TIME = { value: 0 };
    const POINT_SCALE = { value: 1 }; // pixels per world unit at depth 1

    const renderer = new THREE.WebGLRenderer({ canvas: ui.canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    renderer.setClearColor(0x000000, 0);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, 1, 0.05, 400);
    camera.position.copy(HOME_DIR).multiplyScalar(14);
    const controls = new OrbitControls(camera, ui.canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 1.5;
    controls.maxDistance = 80;
    controls.autoRotate = !reduce;
    controls.autoRotateSpeed = 0.55;
    const labelRenderer = new CSS2DRenderer({ element: ui.labels });

    function resize() {
      const r = ui.stage.getBoundingClientRect();
      const w = Math.round(r.width), h = Math.round(r.height);
      if (w < 2 || h < 2) return;
      renderer.setSize(w, h, false);
      labelRenderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      POINT_SCALE.value = (h * renderer.getPixelRatio()) / (2 * Math.tan(deg(camera.fov) / 2));
    }

    // Light on glass: rgb adds to what is behind, alpha veils it a little.
    function lightOnGlass(m) {
      m.transparent = true;
      m.depthWrite = false;
      m.blending = THREE.CustomBlending;
      m.blendEquation = THREE.AddEquation;
      m.blendSrc = THREE.OneFactor;
      m.blendDst = THREE.OneFactor;
      m.blendSrcAlpha = THREE.OneFactor;
      m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
      return m;
    }
    const LOOK = {
      holo: { fill: 0.12, rim: 0.95, veil: 0.07, line: 0.55 },
      glass: { fill: 0.025, rim: 0.5, veil: 0.02, line: 0.18 },
      wire: { fill: 0, rim: 0, veil: 0, line: 0.6 },
    };
    // A part assembles with a scan sweeping up through it.
    const REVEAL = `
      uniform float revealY;
      uniform float revealBand;
      float revealEdge(float y) {
        if (y > revealY) discard;
        return smoothstep(revealY - revealBand, revealY, y);
      }`;
    const PULSE = "(1.0 + pulse * 0.5 * (0.5 + 0.5 * sin(time * 3.2)))";

    function bodyMaterial(color, look, u) {
      const k = LOOK[look];
      return lightOnGlass(new THREE.ShaderMaterial({
        uniforms: { color: { value: new THREE.Color(PALETTE[color]) }, time: TIME, fill: { value: k.fill }, rim: { value: k.rim }, veil: { value: k.veil }, ...u },
        vertexShader: `
          #include <clipping_planes_pars_vertex>
          varying vec3 vNormal;
          varying vec3 vView;
          varying vec3 vWorld;
          void main() {
            vec4 world = modelMatrix * vec4(position, 1.0);
            vec4 mvPosition = viewMatrix * world;
            vWorld = world.xyz;
            vNormal = normalize(normalMatrix * normal);
            vView = normalize(-mvPosition.xyz);
            gl_Position = projectionMatrix * mvPosition;
            #include <clipping_planes_vertex>
          }`,
        fragmentShader: `
          #include <clipping_planes_pars_fragment>
          uniform vec3 color;
          uniform float time;
          uniform float fill;
          uniform float rim;
          uniform float veil;
          uniform float highlight;
          uniform float spawn;
          uniform float pulse;
          varying vec3 vNormal;
          varying vec3 vView;
          varying vec3 vWorld;
          ${REVEAL}
          void main() {
            #include <clipping_planes_fragment>
            float edge = revealEdge(vWorld.y);
            float fresnel = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 2.2);
            float scan = 0.8 + 0.2 * sin(vWorld.y * 18.0 - time * 2.5);
            float lit = (fill + fresnel * rim) * scan * (1.0 + highlight * 0.9) * (1.0 + spawn * 1.6) * ${PULSE} + edge * 1.4;
            gl_FragColor = vec4(color * lit, veil + fresnel * rim * 0.12);
          }`,
        side: THREE.DoubleSide,
        clipping: true,
      }));
    }

    function lineMaterial(color, look, u) {
      return lightOnGlass(new THREE.ShaderMaterial({
        uniforms: { color: { value: new THREE.Color(PALETTE[color]) }, opacity: { value: LOOK[look].line }, time: TIME, ...u },
        vertexShader: `
          #include <clipping_planes_pars_vertex>
          varying vec3 vWorld;
          void main() {
            vec4 world = modelMatrix * vec4(position, 1.0);
            vec4 mvPosition = viewMatrix * world;
            vWorld = world.xyz;
            gl_Position = projectionMatrix * mvPosition;
            #include <clipping_planes_vertex>
          }`,
        fragmentShader: `
          #include <clipping_planes_pars_fragment>
          uniform vec3 color;
          uniform float opacity;
          uniform float time;
          uniform float highlight;
          uniform float spawn;
          uniform float pulse;
          varying vec3 vWorld;
          ${REVEAL}
          void main() {
            #include <clipping_planes_fragment>
            float edge = revealEdge(vWorld.y);
            float a = opacity * (1.0 + highlight) * (1.0 + spawn * 1.5) * ${PULSE};
            gl_FragColor = vec4(color * (a + edge), a * 0.15);
          }`,
        clipping: true,
      }));
    }

    function pointsMaterial(color, u, size = 0.05, twinkle = 1) {
      return lightOnGlass(new THREE.ShaderMaterial({
        uniforms: { color: { value: new THREE.Color(PALETTE[color]) }, size: { value: size }, twinkle: { value: twinkle }, time: TIME, scale: POINT_SCALE, ...u },
        vertexShader: `
          #include <clipping_planes_pars_vertex>
          uniform float size;
          uniform float scale;
          attribute float seed;
          varying float vSeed;
          varying vec3 vWorld;
          void main() {
            vec4 world = modelMatrix * vec4(position, 1.0);
            vec4 mvPosition = viewMatrix * world;
            vWorld = world.xyz;
            vSeed = seed;
            gl_PointSize = size * scale / -mvPosition.z;
            gl_Position = projectionMatrix * mvPosition;
            #include <clipping_planes_vertex>
          }`,
        fragmentShader: `
          #include <clipping_planes_pars_fragment>
          uniform vec3 color;
          uniform float time;
          uniform float twinkle;
          uniform float highlight;
          uniform float spawn;
          uniform float pulse;
          varying float vSeed;
          varying vec3 vWorld;
          ${REVEAL}
          void main() {
            #include <clipping_planes_fragment>
            revealEdge(vWorld.y);
            float d = length(gl_PointCoord - 0.5);
            if (d > 0.5) discard;
            float tw = mix(1.0, 0.55 + 0.45 * sin(time * 2.0 + vSeed * 40.0), twinkle);
            float a = smoothstep(0.5, 0.0, d) * tw * (1.0 + highlight * 0.8) * (1.0 + spawn) * ${PULSE};
            gl_FragColor = vec4(color * a, a * 0.1);
          }`,
        clipping: true,
      }));
    }

    // A link is a quadratic Bézier a → c → b drawn in the shader, so moving its ends costs three uniforms.
    const BEZIER = `
      uniform vec3 a;
      uniform vec3 c;
      uniform vec3 b;
      vec3 bezier(float s) { return mix(mix(a, c, s), mix(c, b, s), s); }`;

    function linkLineMaterial(color, u) {
      return lightOnGlass(new THREE.ShaderMaterial({
        uniforms: { color: { value: new THREE.Color(PALETTE[color]) }, ...u },
        vertexShader: `
          #include <clipping_planes_pars_vertex>
          ${BEZIER}
          attribute float s;
          varying float vS;
          void main() {
            vS = s;
            vec4 mvPosition = viewMatrix * vec4(bezier(s), 1.0);
            gl_Position = projectionMatrix * mvPosition;
            #include <clipping_planes_vertex>
          }`,
        fragmentShader: `
          #include <clipping_planes_pars_fragment>
          uniform vec3 color;
          uniform float drawn;
          uniform float highlight;
          varying float vS;
          void main() {
            #include <clipping_planes_fragment>
            if (vS > drawn) discard;
            float a = 0.34 * (1.0 + highlight);
            gl_FragColor = vec4(color * a, a * 0.2);
          }`,
        clipping: true,
      }));
    }

    function linkDotMaterial(color, u) {
      return lightOnGlass(new THREE.ShaderMaterial({
        uniforms: { color: { value: new THREE.Color(PALETTE[color]) }, time: TIME, scale: POINT_SCALE, ...u },
        vertexShader: `
          #include <clipping_planes_pars_vertex>
          ${BEZIER}
          uniform float time;
          uniform float scale;
          uniform float drawn;
          uniform float both;
          attribute float phase;
          attribute float back;
          varying float vFade;
          void main() {
            float s = fract(time * 0.3 + phase);
            if (both > 0.5 && back > 0.5) s = 1.0 - s;
            vFade = drawn >= 1.0 ? smoothstep(0.0, 0.08, s) * smoothstep(1.0, 0.92, s) : 0.0;
            vec4 mvPosition = viewMatrix * vec4(bezier(s), 1.0);
            gl_PointSize = 0.09 * scale / -mvPosition.z;
            gl_Position = projectionMatrix * mvPosition;
            #include <clipping_planes_vertex>
          }`,
        fragmentShader: `
          #include <clipping_planes_pars_fragment>
          uniform vec3 color;
          uniform float highlight;
          varying float vFade;
          void main() {
            #include <clipping_planes_fragment>
            float d = length(gl_PointCoord - 0.5);
            if (d > 0.5 || vFade <= 0.0) discard;
            float k = smoothstep(0.5, 0.0, d) * vFade * (1.0 + highlight);
            gl_FragColor = vec4(color * k * 1.4, k * 0.15);
          }`,
        clipping: true,
      }));
    }

    const PICK_MATERIAL = new THREE.MeshBasicMaterial({ visible: false });

    // The fading HUD grid under the hologram (the concept board's floor).
    {
      const material = lightOnGlass(new THREE.ShaderMaterial({
        uniforms: { color: { value: new THREE.Color(PALETTE.ice) } },
        vertexShader: `
          varying vec3 vWorld;
          void main() {
            vec4 world = modelMatrix * vec4(position, 1.0);
            vWorld = world.xyz;
            gl_Position = projectionMatrix * viewMatrix * world;
          }`,
        fragmentShader: `
          uniform vec3 color;
          varying vec3 vWorld;
          void main() {
            vec2 cell = abs(fract(vWorld.xz / 2.0 - 0.5) - 0.5) / fwidth(vWorld.xz / 2.0);
            float line = 1.0 - min(min(cell.x, cell.y), 1.0);
            vec2 major = abs(fract(vWorld.xz / 10.0 - 0.5) - 0.5) / fwidth(vWorld.xz / 10.0);
            float majorLine = 1.0 - min(min(major.x, major.y), 1.0);
            float fade = exp(-pow(length(vWorld.xz * vec2(0.05, 0.06)), 2.0));
            float light = (line * 0.10 + majorLine * 0.16) * fade;
            gl_FragColor = vec4(color * light, 0.0);
          }`,
      }));
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), material);
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = FLOOR_Y;
      floor.raycast = () => {};
      scene.add(floor);
    }

    const objectRoot = new THREE.Group();
    scene.add(objectRoot);

    // Section plane: keeps what lies at or below the cut along the chosen axis.
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
    const section = { on: false, axis: "z", pos: 0 };
    const sectionGroup = new THREE.Group();
    {
      const pts = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([x, y]) => new THREE.Vector3(x, y, 0));
      const frame = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts),
        lightOnGlass(new THREE.LineBasicMaterial({ color: new THREE.Color(PALETTE.amber).multiplyScalar(0.75) })));
      const film = new THREE.Mesh(new THREE.PlaneGeometry(1, 1),
        lightOnGlass(new THREE.MeshBasicMaterial({ color: new THREE.Color(PALETTE.amber).multiplyScalar(0.05), side: THREE.DoubleSide })));
      frame.raycast = () => {};
      film.raycast = () => {};
      sectionGroup.add(frame, film);
      sectionGroup.visible = false;
      scene.add(sectionGroup);
    }

    // ── geometry, copies, placement ──
    const AXIS_VEC = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], "-x": [-1, 0, 0], "-y": [0, -1, 0], "-z": [0, 0, -1] };
    const UP = new THREE.Vector3(0, 1, 0);
    const DEPTH = new THREE.Vector3(0, 0, 1);
    const POLY = { 4: THREE.TetrahedronGeometry, 8: THREE.OctahedronGeometry, 12: THREE.DodecahedronGeometry, 20: THREE.IcosahedronGeometry };

    function geometryFor(p, coarse) {
      const seg = coarse ? 20 : 48;
      let g;
      switch (p.shape) {
        case "box": {
          const [w, h, d] = p.size;
          const round = p.round ? Math.min(p.round, Math.min(w, h, d) * 0.49) : 0;
          g = round > 0 ? new RoundedBoxGeometry(w, h, d, coarse ? 1 : 3, round) : new THREE.BoxGeometry(w, h, d);
          break;
        }
        case "cylinder": {
          const [rt, rb] = Array.isArray(p.r) ? p.r : [p.r, p.r];
          g = new THREE.CylinderGeometry(rt, rb, p.h, p.sides ?? seg, 1, !!p.open);
          break;
        }
        case "cone": g = new THREE.ConeGeometry(p.r, p.h, p.sides ?? seg); break;
        case "sphere": g = new THREE.SphereGeometry(p.r, seg, Math.max(8, seg / 2)); break;
        case "torus":
          g = new THREE.TorusGeometry(p.r, p.tube, coarse ? 8 : 16, Math.round(seg * 1.5));
          g.rotateX(Math.PI / 2); // its axis along y, like every round shape
          break;
        case "capsule": g = new THREE.CapsuleGeometry(p.r, p.h, coarse ? 4 : 8, seg); break;
        case "lathe": g = new THREE.LatheGeometry(p.profile.map(([r, y]) => new THREE.Vector2(r, y)), seg); break;
        case "extrude": {
          const shape = new THREE.Shape(p.outline.map(([x, y]) => new THREE.Vector2(x, y)));
          for (const hole of p.holes ?? []) shape.holes.push(new THREE.Path(hole.map(([x, y]) => new THREE.Vector2(x, y))));
          g = new THREE.ExtrudeGeometry(shape, { depth: p.depth, bevelEnabled: false, curveSegments: 12 });
          g.translate(0, 0, -p.depth / 2);
          break;
        }
        case "tube": {
          const curve = new THREE.CatmullRomCurve3(p.path.map((v) => new THREE.Vector3(...v)));
          g = new THREE.TubeGeometry(curve, Math.max(24, p.path.length * 14), p.r, coarse ? 6 : 12, false);
          break;
        }
        case "hull": g = new ConvexGeometry(p.points.map((v) => new THREE.Vector3(...v))); break;
        case "poly": g = new POLY[p.faces](p.r, 0); break;
        default: throw new LineError(`no shape "${p.shape}"`);
      }
      if (p.axis) {
        const q = new THREE.Quaternion().setFromUnitVectors(p.shape === "extrude" ? DEPTH : UP, new THREE.Vector3(...AXIS_VEC[p.axis]));
        g.applyQuaternion(q);
      }
      return g;
    }

    function hashId(s) {
      let h = 2166136261;
      for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
      return h >>> 0;
    }

    function cloudGeometry(r, count, seed) {
      let state = seed || 1;
      const rnd = () => {
        state = (state + 0x6D2B79F5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const pos = new Float32Array(count * 3);
      const seeds = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        let x, y, w;
        do { x = rnd() * 2 - 1; y = rnd() * 2 - 1; w = rnd() * 2 - 1; } while (x * x + y * y + w * w > 1);
        pos[i * 3] = x * r;
        pos[i * 3 + 1] = y * r;
        pos[i * 3 + 2] = w * r;
        seeds[i] = rnd();
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      g.setAttribute("seed", new THREE.BufferAttribute(seeds, 1));
      return g;
    }

    // A glyph: text on a card drawn into a canvas, shown as a sprite that faces the viewer.
    function glyphCard(text) {
      const px = 88;
      const font = `600 ${px}px "Kepler Mono", "JetBrains Mono", ui-monospace, Consolas, monospace`;
      const c = document.createElement("canvas");
      const g = c.getContext("2d");
      g.font = font;
      const w = Math.ceil(g.measureText(text).width + px * 1.1);
      const h = Math.round(px * 1.7);
      c.width = w;
      c.height = h;
      g.font = font;
      g.beginPath();
      g.roundRect(3, 3, w - 6, h - 6, h * 0.22);
      g.fillStyle = "rgba(255,255,255,0.07)";
      g.fill();
      g.strokeStyle = "rgba(255,255,255,0.6)";
      g.lineWidth = 4;
      g.stroke();
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.shadowColor = "rgba(255,255,255,0.7)";
      g.shadowBlur = px * 0.18;
      g.fillStyle = "#fff";
      g.fillText(text, w / 2, h / 2 + px * 0.04);
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      return { tex, aspect: h / w };
    }

    const fxOf = (spec) => new Set([spec.fx ?? []].flat());

    // A ring or disk turning around its own axis looks still; three lights on its rim show it turning.
    function spinMarkers(spec, geo) {
      const axis = new THREE.Vector3(...AXIS_VEC[spec.axis ?? (spec.shape === "extrude" ? "z" : "y")]);
      const r = spec.shape === "torus" ? spec.r
        : spec.shape === "lathe" ? Math.max(...spec.profile.map(([pr]) => pr))
        : Array.isArray(spec.r) ? Math.max(...spec.r)
        : typeof spec.r === "number" ? spec.r
        : geo.boundingSphere.radius * 0.8;
      const u1 = new THREE.Vector3().crossVectors(axis, Math.abs(axis.y) < 0.9 ? UP : new THREE.Vector3(1, 0, 0)).normalize();
      const u2 = new THREE.Vector3().crossVectors(axis, u1).normalize();
      const n = 3;
      const pos = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const p = u1.clone().multiplyScalar(Math.cos(a) * r).addScaledVector(u2, Math.sin(a) * r);
        pos.set([p.x, p.y, p.z], i * 3);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      g.setAttribute("seed", new THREE.BufferAttribute(new Float32Array(n), 1));
      return g;
    }

    // One matrix per copy: mirror × repeat. The copy's own placement goes inside it.
    function copiesOf(spec) {
      const out = [];
      const n = spec.repeat?.n ?? 1;
      for (const m of spec.mirror ? [null, spec.mirror] : [null]) {
        for (let k = 0; k < n; k++) {
          const pre = new THREE.Matrix4();
          if (m) pre.makeScale(m === "x" ? -1 : 1, m === "y" ? -1 : 1, m === "z" ? -1 : 1);
          const r = new THREE.Matrix4();
          if (spec.repeat?.axis) {
            const arc = spec.repeat.arc ?? 360;
            const angle = arc >= 360 ? (360 * k) / n : (arc * k) / (n - 1);
            r.makeRotationAxis(new THREE.Vector3(...AXIS_VEC[spec.repeat.axis]), deg(angle));
          } else if (spec.repeat?.step) {
            const [sx, sy, sz] = spec.repeat.step;
            r.makeTranslation(sx * k, sy * k, sz * k);
          }
          out.push(pre.multiply(r));
        }
      }
      return out;
    }

    const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _qs = new THREE.Quaternion(), _s = new THREE.Vector3(), _e = new THREE.Euler(), _m = new THREE.Matrix4();
    function placeHolder(h, t) {
      const { spec, pre, fx } = h.userData;
      const [px, py, pz] = spec.pos ?? [0, 0, 0];
      const [ex, ey, ez] = spec.explode ?? [0, 0, 0];
      const [rx, ry, rz] = spec.rot ?? [0, 0, 0];
      const [sx, sy, sz] = spec.scale ?? [1, 1, 1];
      _p.set(px + ex * t, py + ey * t, pz + ez * t);
      if (fx.has("float") && !reduce) _p.y += Math.sin(TIME.value * 1.3 + h.userData.phase) * h.userData.bob;
      _q.setFromEuler(_e.set(deg(rx), deg(ry), deg(rz), "XYZ"));
      if (fx.has("spin") && !reduce) _q.multiply(_qs.setFromAxisAngle(h.userData.spinAxis, TIME.value * 0.9 + h.userData.phase));
      _s.set(sx, sy, sz);
      _m.compose(_p, _q, _s);
      h.matrix.multiplyMatrices(pre, _m);
      h.matrixWorldNeedsUpdate = true;
    }

    // ── the model ──
    const nodes = new Map();
    const links = [];
    const animated = new Set();
    const anims = [];
    const contentBox = new THREE.Box3();
    let root = null, header = null, objRadius = OBJECT_RADIUS, partCount = 0;
    let explodeT = 0, explodeTarget = 0;
    let hovered = null, selected = null, labelMode = "main";

    function disposeLink(L) {
      for (const P of L.pairs) {
        if (P.stick) { scene.remove(P.stick); P.stick.material.dispose(); continue; }
        scene.remove(P.line, P.dots);
        P.line.geometry.dispose();
        P.line.material.dispose();
        P.dots.geometry.dispose();
        P.dots.material.dispose();
      }
      L.label?.removeFromParent();
    }
    function reset() {
      for (const n of nodes.values()) for (const d of n.disposables ?? []) d.dispose();
      for (const L of links) disposeLink(L);
      links.length = 0;
      objectRoot.clear();
      ui.labels.replaceChildren();
      nodes.clear();
      animated.clear();
      anims.length = 0;
      root = { id: "", kind: "root", depth: 0, spec: { name: "Top level" }, parent: null, holders: [objectRoot], children: [] };
      header = null;
      partCount = 0;
      hovered = null;
      selected = null;
      contentBox.makeEmpty();
      renderCard();
      updateSection();
    }

    function parentOf(spec) {
      if (!spec.in) return root;
      const p = nodes.get(spec.in);
      if (!p || p.kind !== "grp") throw new LineError(`no group "${spec.in}"`);
      return p;
    }

    function instance(node, parent, copies, fill) {
      const spinAxis = new THREE.Vector3(...AXIS_VEC[node.spec.axis ?? (node.spec.shape === "extrude" ? "z" : "y")]);
      const phase = (hashId(node.id) % 628) / 100;
      for (const inst of parent.holders) {
        for (const pre of copies) {
          const h = new THREE.Object3D();
          h.matrixAutoUpdate = false;
          h.userData = { spec: node.spec, pre, fx: node.fx, spinAxis, phase, bob: objRadius * 0.012 };
          fill?.(h);
          placeHolder(h, explodeT);
          inst.add(h);
          node.holders.push(h);
        }
      }
    }

    function register(node, parent) {
      parent.children.push(node);
      nodes.set(node.id, node);
      if (node.fx.has("spin") || node.fx.has("float")) animated.add(node);
    }

    function addGroup(spec) {
      const parent = parentOf(spec);
      const copies = copiesOf(spec);
      const node = { id: spec.id, kind: "grp", spec, parent, depth: parent.depth + 1, fx: fxOf(spec), holders: [], children: [], perParent: copies.length, info: null };
      instance(node, parent, copies);
      register(node, parent);
      return node;
    }

    const glyphWidth = (text) => Math.max(...(header?.size ?? [1])) * 0.075 * (0.4 + 0.1 * text.length);

    function addPart(spec) {
      const parent = parentOf(spec);
      const look = spec.look ?? "holo";
      const color = spec.color ?? "ice";
      const fx = fxOf(spec);
      const copies = copiesOf(spec);
      const u = {
        revealY: { value: -1e6 }, revealBand: { value: 0.35 }, highlight: { value: 0 },
        spawn: { value: reduce ? 0 : 1 }, pulse: { value: fx.has("pulse") ? 1 : 0 },
      };
      const node = {
        id: spec.id, kind: "part", spec, parent, depth: parent.depth + 1, look, color, fx, u,
        holders: [], children: [], perParent: copies.length, info: null, disposables: [],
      };
      let fill;
      if (spec.shape === "glyph") {
        const { tex, aspect } = glyphCard(spec.text);
        const mat = new THREE.SpriteMaterial({ map: tex, color: new THREE.Color(PALETTE[color]), transparent: true, opacity: reduce ? 1 : 0, depthWrite: false, blending: THREE.AdditiveBlending });
        node.glyphMat = mat;
        node.baseColor = mat.color.clone();
        node.disposables.push(tex, mat);
        const w = spec.width ?? glyphWidth(spec.text);
        fill = (h) => {
          const sprite = new THREE.Sprite(mat);
          sprite.scale.set(w, w * aspect, 1);
          sprite.userData.node = node;
          h.add(sprite);
        };
      } else if (spec.shape === "cloud") {
        const geo = cloudGeometry(spec.r, spec.count ?? 220, hashId(spec.id));
        geo.computeBoundingBox();
        geo.computeBoundingSphere();
        const mat = pointsMaterial(color, u);
        const pickGeo = new THREE.SphereGeometry(spec.r, 12, 8);
        node.geo = geo;
        node.disposables.push(geo, mat, pickGeo);
        fill = (h) => {
          const pts = new THREE.Points(geo, mat);
          pts.raycast = () => {};
          const pick = new THREE.Mesh(pickGeo, PICK_MATERIAL);
          pick.userData.node = node;
          h.add(pts, pick);
        };
      } else {
        let geo;
        try {
          geo = geometryFor(spec, look === "wire");
        } catch (e) {
          throw e instanceof LineError ? e : new LineError(`could not build the ${spec.shape}: ${e.message}`);
        }
        if (!geo?.attributes.position?.count) throw new LineError(`the ${spec.shape} came out empty`);
        geo.computeBoundingBox();
        geo.computeBoundingSphere();
        const edges = new THREE.EdgesGeometry(geo, look === "wire" ? 1 : 30);
        const body = look === "wire" ? null : bodyMaterial(color, look, u);
        const lines = lineMaterial(color, look, u);
        node.geo = geo;
        node.disposables.push(geo, edges, lines);
        if (body) node.disposables.push(body);
        let markerGeo = null, markerMat = null;
        if (fx.has("spin")) {
          markerGeo = spinMarkers(spec, geo);
          markerMat = pointsMaterial(color, u, 0.14, 0);
          node.disposables.push(markerGeo, markerMat);
        }
        fill = (h) => {
          const pick = new THREE.Mesh(geo, body ?? PICK_MATERIAL);
          pick.userData.node = node;
          const seg = new THREE.LineSegments(edges, lines);
          seg.raycast = () => {};
          h.add(pick, seg);
          if (markerGeo) {
            const marks = new THREE.Points(markerGeo, markerMat);
            marks.raycast = () => {};
            h.add(marks);
          }
        };
      }
      instance(node, parent, copies, fill);
      register(node, parent);
      partCount++;
      return node;
    }

    // A del line: the node goes with everything in it, their labels, and every link to any of them.
    function removeNode(id) {
      const node = nodes.get(id);
      if (!node) throw new LineError(`del of an id not drawn ("${id}")`);
      const gone = new Set();
      const collect = (n) => { gone.add(n); for (const c of n.children) collect(c); };
      collect(node);
      for (let i = links.length - 1; i >= 0; i--) {
        if (!gone.has(links[i].from) && !gone.has(links[i].to)) continue;
        disposeLink(links[i]);
        links.splice(i, 1);
      }
      for (let i = anims.length - 1; i >= 0; i--) if (gone.has(anims[i].node) || (anims[i].link && !links.includes(anims[i].link))) anims.splice(i, 1);
      for (const n of gone) {
        n.label?.removeFromParent(); // its own element leaves the page only when it is removed itself
        for (const h of n.holders) h.removeFromParent();
        for (const d of n.disposables ?? []) d.dispose();
        nodes.delete(n.id);
        animated.delete(n);
        if (n.kind === "part") partCount--;
      }
      node.parent.children = node.parent.children.filter((c) => c !== node);
      if (gone.has(hovered)) setHover(null);
      if (gone.has(selected)) select(null);
    }

    function revealNode(node) {
      const start = performance.now();
      if (node.glyphMat) {
        anims.push({ node, fade: true, start, dur: reduce ? 0 : 600 });
        return;
      }
      objectRoot.updateMatrixWorld(true);
      const box = new THREE.Box3();
      for (const h of node.holders) box.expandByObject(h);
      if (box.isEmpty()) { node.u.revealY.value = 1e6; return; }
      anims.push({ node, from: box.min.y - 0.4, to: box.max.y + 0.4, start, dur: reduce ? 0 : 700 });
    }

    // Links: from every end point to the other side's — a flow a curve with light running along it, a solid one a stick.
    function centerOf(objects) {
      const box = new THREE.Box3();
      for (const o of objects) box.expandByObject(o);
      return box.getCenter(new THREE.Vector3());
    }
    function endsOf(node, each) {
      if (each && node.holders.length > 1 && node.holders.length <= 12) return node.holders.map((h) => centerOf([h]));
      return [centerOf(node.holders)];
    }
    function pairsOf(A, B) {
      if (A.length === B.length) return A.map((p, i) => [p, B[i]]);
      const flip = A.length < B.length;
      const [big, small] = flip ? [B, A] : [A, B];
      return big.map((p) => {
        let best = small[0];
        for (const q of small) if (q.distanceToSquared(p) < best.distanceToSquared(p)) best = q;
        return flip ? [best, p] : [p, best];
      });
    }
    function placeLink(L) {
      const pairs = pairsOf(endsOf(L.from, L.spec.each), endsOf(L.to, L.spec.each));
      L.pairs.forEach((P, i) => {
        const [a, b] = pairs[i] ?? pairs[0];
        P.u.a.value.copy(a);
        P.u.b.value.copy(b);
        P.u.c.value.copy(a).add(b).multiplyScalar(0.5);
        if (P.stick) placeStick(P.stick, a, b, L.r, L.u.drawn.value);
        else P.u.c.value.y += a.distanceTo(b) * 0.22;
      });
      if (L.label) {
        const { a, b, c } = L.pairs[0].u;
        L.label.position.copy(a.value).multiplyScalar(0.25).addScaledVector(c.value, 0.5).addScaledVector(b.value, 0.25);
      }
    }
    // A solid link is a straight stick from a toward b, as far as it has drawn (a bond, a joint, a rod, a cable).
    function placeStick(stick, a, b, r, drawn) {
      const d = new THREE.Vector3().subVectors(b, a);
      const len = d.length() * drawn;
      stick.visible = len > 1e-4;
      if (!stick.visible) return;
      stick.position.copy(a).addScaledVector(d, drawn / 2);
      stick.quaternion.setFromUnitVectors(STICK_UP, d.normalize());
      stick.scale.set(r, len, r);
    }
    // As thick as a fifth of its thinner end, never more than a 25th of the hologram.
    function stickRadius(from, to) {
      const size = (n) => {
        const box = new THREE.Box3().setFromObject(n.holders[0]);
        return box.isEmpty() ? Infinity : box.getBoundingSphere(new THREE.Sphere()).radius;
      };
      return Math.min(0.2 * Math.min(size(from), size(to)), OBJECT_RADIUS / 25);
    }
    function placeLinks() {
      if (!links.length) return;
      objectRoot.updateMatrixWorld(true);
      for (const L of links) placeLink(L);
    }
    function addLink(spec) {
      const from = nodes.get(spec.from);
      const to = nodes.get(spec.to);
      if (!from || !to) throw new LineError(`a link to an id not drawn ("${!from ? spec.from : spec.to}")`);
      objectRoot.updateMatrixWorld(true);
      const count = Math.min(12, pairsOf(endsOf(from, spec.each), endsOf(to, spec.each)).length);
      const color = spec.color ?? "ice";
      const shared = { drawn: { value: reduce ? 1 : 0 }, highlight: { value: 0 }, both: { value: spec.both ? 1 : 0 } };
      const solid = spec.style === "solid";
      const L = { spec, from, to, color, u: shared, pairs: [], label: null, solid, r: solid ? stickRadius(from, to) : 0 };
      for (let i = 0; i < count; i++) {
        const u = { ...shared, a: { value: new THREE.Vector3() }, b: { value: new THREE.Vector3() }, c: { value: new THREE.Vector3() } };
        if (solid) {
          // In the parts' own light, and nothing runs along it: it holds, it does not carry.
          const su = { revealY: { value: 1e6 }, revealBand: { value: 0.35 }, highlight: shared.highlight, spawn: { value: 0 }, pulse: { value: 0 } };
          const stick = new THREE.Mesh(STICK, bodyMaterial(color, "holo", su));
          stick.frustumCulled = false;
          scene.add(stick);
          L.pairs.push({ stick, u });
          continue;
        }
        const N = 48;
        const s = new Float32Array(N);
        for (let k = 0; k < N; k++) s[k] = k / (N - 1);
        const lg = new THREE.BufferGeometry();
        lg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(N * 3), 3));
        lg.setAttribute("s", new THREE.BufferAttribute(s, 1));
        const line = new THREE.Line(lg, linkLineMaterial(color, u));
        line.frustumCulled = false;
        const D = 7;
        const phase = new Float32Array(D), back = new Float32Array(D);
        for (let k = 0; k < D; k++) { phase[k] = k / D; back[k] = k % 2; }
        const dg = new THREE.BufferGeometry();
        dg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(D * 3), 3));
        dg.setAttribute("phase", new THREE.BufferAttribute(phase, 1));
        dg.setAttribute("back", new THREE.BufferAttribute(back, 1));
        const dots = new THREE.Points(dg, linkDotMaterial(color, u));
        dots.frustumCulled = false;
        scene.add(line, dots);
        L.pairs.push({ line, dots, u });
      }
      if (spec.label) {
        const el = document.createElement("div");
        el.className = "hd-lbl link";
        el.style.setProperty("--c", PALETTE[color]);
        el.textContent = spec.label;
        L.label = new CSS2DObject(el);
        scene.add(L.label);
      }
      links.push(L);
      placeLink(L);
      anims.push({ link: L, start: performance.now(), dur: reduce ? 0 : 600 });
      return L;
    }

    // ── labels, selection, the card ──
    function makeLabel(node) {
      if (node.glyphMat) return; // a glyph is its own label
      const el = document.createElement("div");
      el.className = `hd-lbl ${node.kind}`;
      el.textContent = node.spec.name + (node.perParent > 1 ? ` ×${node.perParent}` : "");
      const obj = new CSS2DObject(el);
      obj.center.set(0, 0.5);
      if (node.kind === "part") obj.position.copy(node.geo.boundingBox.getCenter(new THREE.Vector3()));
      node.holders[0].add(obj);
      node.label = obj;
    }
    function placeGroupLabels() {
      objectRoot.updateMatrixWorld(true);
      const box = new THREE.Box3();
      const c = new THREE.Vector3();
      for (const n of nodes.values()) {
        if (n.kind !== "grp" || !n.label) continue;
        const h = n.holders[0];
        box.makeEmpty();
        for (const child of h.children) if (child !== n.label) box.expandByObject(child);
        if (box.isEmpty()) continue;
        box.getCenter(c);
        c.y = box.max.y;
        n.label.position.copy(h.worldToLocal(c));
      }
    }
    function within(n, target) {
      for (let x = n; x; x = x.parent) if (x === target) return true;
      return false;
    }
    const touches = (L, t) => !!t && (within(L.from, t) || within(L.to, t) || within(t, L.from) || within(t, L.to));
    function applyLabels() {
      const mainDepth = header?.lens === "system" ? 2 : 1;
      for (const n of nodes.values()) {
        if (!n.label) continue;
        const forced = n === hovered || n === selected;
        n.label.visible = forced || labelMode === "all" || (labelMode === "main" && n.depth <= mainDepth);
      }
      for (const L of links) if (L.label) L.label.visible = labelMode !== "off" || touches(L, selected) || touches(L, hovered);
    }
    function countParts(n) {
      return n.children.reduce((sum, c) => sum + (c.kind === "part" ? 1 : countParts(c)), 0);
    }
    // Labels that would overlap on screen give way: the hovered or selected one first, then groups, links, parts.
    function declutter() {
      const shown = [];
      for (const n of nodes.values()) if (n.label?.visible) shown.push([n.label, (n === selected || n === hovered ? 1e4 : 0) + (n.kind === "grp" ? 300 + countParts(n) : 100 - n.depth)]);
      for (const L of links) if (L.label?.visible) shown.push([L.label, touches(L, selected) || touches(L, hovered) ? 9e3 : 150]);
      shown.sort((p, q) => q[1] - p[1]);
      const taken = [];
      for (const [label] of shown) {
        const r = label.element.getBoundingClientRect();
        if (!r.width) continue;
        const hit = taken.some((t) => r.left < t.right && r.right > t.left && r.top < t.bottom && r.bottom > t.top);
        label.element.classList.toggle("covered", hit);
        if (!hit) taken.push(r);
      }
    }
    function applyHighlights() {
      for (const n of nodes.values()) {
        if (n.kind !== "part") continue;
        let v = selected ? (within(n, selected) ? 1 : -0.6) : 0;
        if (hovered && within(n, hovered)) v = Math.max(v, 0.6);
        n.u.highlight.value = v;
        if (n.glyphMat) n.glyphMat.color.copy(n.baseColor).multiplyScalar(v < 0 ? 0.35 : 1 + 0.5 * v);
      }
      for (const L of links) L.u.highlight.value = selected ? (touches(L, selected) ? 0.9 : -0.6) : touches(L, hovered) ? 0.6 : 0;
    }
    function setHover(node) {
      if (node === hovered) return;
      hovered = node;
      ui.canvas.style.cursor = node ? "pointer" : "";
      applyHighlights();
      applyLabels();
    }
    function select(node) {
      selected = node;
      applyHighlights();
      applyLabels();
      renderCard();
      onSelect?.();
    }
    function pathOf(n) {
      const names = [];
      for (let p = n.parent; p && p !== root; p = p.parent) names.unshift(p.spec.name);
      return names.length ? names.join(" › ") : "Top level";
    }
    function renderCard() {
      if (!selected) { ui.card.hidden = true; return; }
      const n = selected;
      ui.card.querySelector(".hd-ck").textContent = n.kind === "grp"
        ? [`Group · ${countParts(n)} parts`, n.perParent > 1 ? `×${n.perParent}` : null].filter(Boolean).join(" · ")
        : [n.spec.shape, n.look !== "holo" ? n.look : null, n.perParent > 1 ? `×${n.perParent}` : null].filter(Boolean).join(" · ");
      ui.card.querySelector(".hd-cn").textContent = n.spec.name;
      const flows = links.filter((L) => touches(L, n) && L.spec.label).map((L) => `${L.from.spec.name} → ${L.to.spec.name}: ${L.spec.label}`);
      ui.card.querySelector(".hd-cp").textContent = [pathOf(n), ...flows.slice(0, 4)].join("\n");
      let info = n.info, from = null;
      for (let p = n.parent; !info && p && p !== root; p = p.parent) { info = p.info; from = p; }
      ui.card.querySelector(".hd-ci").textContent = info ? (from ? `${from.spec.name}: ${info}` : info) : "No info line for this one.";
      const remove = ui.card.querySelector("[data-card-remove]");
      remove.textContent = n.kind === "grp" ? "Remove the group" : "Remove";
      remove.classList.remove("armed");
      ui.card.hidden = false;
    }

    // ── camera ──
    let camTween = null;
    const explodeZoom = (t) => 1 + 0.45 * t;
    // Distance that fits a box of this size while the camera circles it: width from its xz diagonal, height from its own
    // height plus what the camera's elevation shows of its depth.
    function fitDistance(size) {
      const v = deg(camera.fov) / 2;
      const h = Math.atan(Math.tan(v) * camera.aspect);
      const rxz = 0.5 * Math.hypot(size.x, size.z);
      const el = Math.asin(HOME_DIR.y);
      const halfV = 0.5 * size.y * Math.cos(el) + rxz * Math.sin(el);
      return Math.max(rxz / Math.tan(h), halfV / Math.tan(v)) * 1.08 + rxz * 0.5;
    }
    function flyTo(target, position, instant) {
      if (instant || reduce) {
        camTween = null;
        controls.target.copy(target);
        camera.position.copy(position);
        return;
      }
      camTween = { t0: performance.now(), ms: 800, fromT: controls.target.clone(), toT: target.clone(), fromP: camera.position.clone(), toP: position.clone() };
    }
    function frameCamera(instant) {
      const size = new THREE.Vector3(...header.size).multiplyScalar(OBJECT_RADIUS / objRadius);
      flyTo(new THREE.Vector3(), HOME_DIR.clone().multiplyScalar(fitDistance(size) * explodeZoom(explodeT)), instant);
    }
    // After a build: re-aim only when it came out off-centre or off-size (force: the Fit button).
    function fit(force) {
      objectRoot.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(objectRoot);
      if (box.isEmpty()) return;
      contentBox.copy(box);
      const sphere = box.getBoundingSphere(new THREE.Sphere());
      const off = sphere.center.length() > 0.15 * OBJECT_RADIUS || Math.abs(sphere.radius - OBJECT_RADIUS) > 0.25 * OBJECT_RADIUS;
      if (!force && !off) return;
      const dir = camera.position.clone().sub(controls.target).normalize();
      flyTo(sphere.center, sphere.center.clone().addScaledVector(dir, fitDistance(box.getSize(new THREE.Vector3())) * explodeZoom(explodeT)));
    }

    // ── section ──
    function updateSection() {
      const box = contentBox.isEmpty() ? new THREE.Box3().setFromObject(objectRoot) : contentBox;
      if (!section.on || box.isEmpty()) {
        renderer.clippingPlanes = [];
        sectionGroup.visible = false;
        return;
      }
      const i = { x: 0, y: 1, z: 2 }[section.axis];
      const lo = box.min.getComponent(i), hi = box.max.getComponent(i);
      const c = lo + ((section.pos + 1) / 2) * (hi - lo);
      const n = new THREE.Vector3();
      n.setComponent(i, -1);
      plane.set(n, c);
      renderer.clippingPlanes = [plane];
      const size = box.getSize(new THREE.Vector3()).multiplyScalar(1.12);
      const center = box.getCenter(new THREE.Vector3());
      center.setComponent(i, c);
      sectionGroup.position.copy(center);
      sectionGroup.rotation.set(0, 0, 0);
      if (section.axis === "x") { sectionGroup.rotation.y = Math.PI / 2; sectionGroup.scale.set(size.z, size.y, 1); }
      else if (section.axis === "y") { sectionGroup.rotation.x = -Math.PI / 2; sectionGroup.scale.set(size.x, size.z, 1); }
      else sectionGroup.scale.set(size.x, size.y, 1);
      sectionGroup.visible = true;
    }

    // ── a line from the stream ──
    function apply(line) {
      try {
        if (line.t === "obj") {
          header = line;
          objRadius = 0.5 * Math.hypot(...line.size);
          objectRoot.scale.setScalar(OBJECT_RADIUS / objRadius);
          frameCamera(false);
          return;
        }
        if (!header) throw new LineError("a line before the header");
        if (line.t === "info") {
          const node = nodes.get(line.id);
          if (!node) throw new LineError(`info for an id not drawn ("${line.id}")`);
          node.info = line.text;
          if (selected === node || (selected && within(selected, node))) renderCard();
          return;
        }
        if (line.t === "link") { addLink(line); applyLabels(); applyHighlights(); return; }
        if (line.t === "del") { removeNode(line.id); placeGroupLabels(); placeLinks(); applyLabels(); applyHighlights(); return; }
        const node = line.t === "grp" ? addGroup(line) : addPart(line);
        if (node.kind === "part") revealNode(node);
        makeLabel(node);
        placeGroupLabels();
        placeLinks();
        applyLabels();
        applyHighlights();
      } catch (e) {
        if (!(e instanceof LineError)) console.error("[holodeck]", e);
        onReject?.({ error: e.message, raw: JSON.stringify(line).slice(0, 300) });
      }
    }
    function finished() {
      placeGroupLabels();
      fit(false);
      placeLinks();
      updateSection();
    }

    // ── pointer: hover, click to select (again: its group), double-click to focus ──
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let pointerDirty = false, downAt = null;
    function pick() {
      raycaster.setFromCamera(pointer, camera);
      let hits = raycaster.intersectObject(objectRoot, true).filter((h) => (h.object.isMesh || h.object.isSprite) && h.object.userData.node);
      if (section.on) hits = hits.filter((h) => plane.distanceToPoint(h.point) >= 0);
      const solid = hits.find((h) => h.object.userData.node.look !== "glass");
      return (solid ?? hits[0])?.object.userData.node ?? null;
    }
    const aim = (e) => {
      const r = ui.canvas.getBoundingClientRect();
      pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    };
    ui.canvas.addEventListener("pointermove", (e) => { aim(e); pointerDirty = e.pointerType === "mouse"; });
    ui.canvas.addEventListener("pointerleave", () => { pointerDirty = false; setHover(null); });
    ui.canvas.addEventListener("pointerdown", (e) => { downAt = [e.clientX, e.clientY]; });
    ui.canvas.addEventListener("pointerup", (e) => {
      if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) { downAt = null; return; }
      downAt = null;
      aim(e);
      const hit = pick();
      if (!hit) { select(null); return; }
      // Clicking the same spot again climbs: part → its group → the group's group → nothing.
      if (selected && within(hit, selected)) select(selected.parent !== root ? selected.parent : null);
      else select(hit);
    });
    ui.canvas.addEventListener("dblclick", () => {
      const node = pick();
      if (!node) return;
      select(node);
      objectRoot.updateMatrixWorld(true);
      const c = centerOf(node.holders);
      flyTo(c, camera.position.clone().sub(controls.target).add(c));
    });

    // ── the frame ──
    let last = performance.now(), declutterAt = 0;
    function frame(now) {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      TIME.value = now / 1000;
      for (let i = anims.length - 1; i >= 0; i--) {
        const a = anims[i];
        const k = a.dur ? Math.min(1, (now - a.start) / a.dur) : 1;
        const e = 1 - Math.pow(1 - k, 3);
        if (a.link) { a.link.u.drawn.value = e; if (a.link.solid) placeLink(a.link); if (k >= 1) anims.splice(i, 1); continue; }
        if (a.fade) { a.node.glyphMat.opacity = e; if (k >= 1) anims.splice(i, 1); continue; }
        a.node.u.revealY.value = k >= 1 ? 1e6 : a.from + (a.to - a.from) * e;
        a.node.u.spawn.value = reduce ? 0 : Math.max(0, 1 - (now - a.start) / (a.dur + 700));
        if (k >= 1 && a.node.u.spawn.value === 0) anims.splice(i, 1);
      }
      if (!reduce) for (const n of animated) for (const h of n.holders) placeHolder(h, explodeT);
      if (explodeT !== explodeTarget) {
        const prev = explodeT;
        explodeT += (explodeTarget - explodeT) * (reduce ? 1 : 1 - Math.exp(-dt * 6));
        if (Math.abs(explodeT - explodeTarget) < 5e-4) explodeT = explodeTarget;
        for (const n of nodes.values()) for (const h of n.holders) placeHolder(h, explodeT);
        if (!camTween) {
          const k = explodeZoom(explodeT) / explodeZoom(prev);
          camera.position.sub(controls.target).multiplyScalar(k).add(controls.target);
        }
        placeLinks();
        if (explodeT === explodeTarget) placeGroupLabels();
      }
      if (camTween) {
        const k = Math.min(1, (now - camTween.t0) / camTween.ms);
        const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
        controls.target.lerpVectors(camTween.fromT, camTween.toT, e);
        camera.position.lerpVectors(camTween.fromP, camTween.toP, e);
        if (k >= 1) camTween = null;
      }
      controls.update();
      if (pointerDirty) { pointerDirty = false; setHover(pick()); }
      renderer.render(scene, camera);
      labelRenderer.render(scene, camera);
      if (now - declutterAt > 150) { declutterAt = now; declutter(); }
    }

    reset();
    resize();
    return {
      frame, resize, reset, apply, finished, fit,
      partCount: () => partCount,
      selection: () => selected && { id: selected.id, name: selected.spec.name, kind: selected.kind, parts: selected.kind === "grp" ? countParts(selected) : 1 },
      hasSelection: () => !!selected,
      select,
      setExplode(t) { explodeTarget = t; if (reduce) explodeT = t - 1e-3; },
      setSection(patch) { Object.assign(section, patch); updateSection(); },
      setLabels(mode) { labelMode = mode; applyLabels(); },
      setSpin(on) { controls.autoRotate = on; },
    };
  }
})();
