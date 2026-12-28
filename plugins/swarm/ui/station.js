// The Swarm station: the catalog of topics to follow (what the swarm carries and what the owner's net knows, by
// category), the sharing — the lessons waiting for the owner's OK, each topic's circle, the rules, a preview of the next
// lessons, what was left out and why, everything shared — and the inbox of lessons that came in, to vote on, take into
// the net, or mute their author.
// Everything under .sws; it talks to the plugin's server (server.js) only.
(() => {
  const K = window.KeplerOrbit;
  if (!K) return;
  const PLUGIN = "swarm";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ICON = `<svg width="20" height="20" viewBox="0 0 64 64" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" opacity=".7"><path d="M32 32L18 21M32 32l14-11M32 32l-13 13M32 32l13 13M32 32V15"/></g><g fill="currentColor"><circle cx="32" cy="32" r="6"/><circle cx="18" cy="21" r="4"/><circle cx="46" cy="21" r="4"/><circle cx="19" cy="45" r="4"/><circle cx="45" cy="45" r="4"/><circle cx="32" cy="15" r="3.5"/></g></svg>`;
  const ago = (sec) => {
    if (!sec) return "";
    const d = Math.floor((Date.now() / 1000 - sec) / 86_400);
    return d <= 0 ? "today" : d === 1 ? "yesterday" : d < 14 ? `${d} d ago` : d < 60 ? `${Math.round(d / 7)} w ago` : `${Math.round(d / 30)} mo ago`;
  };
  const dateOf = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleDateString(undefined, { day: "numeric", month: "short" }); };

  K.registerStation({ plugin: PLUGIN, id: "swarm", title: "Swarm", icon: ICON, group: "know", mount });

  function mount(root, api) {
    const st = {
      tab: "catalog", data: {}, note: "", busy: false,
      cat: "all", show: "all", sort: "active", q: "",
      preview: null, armed: null,
      incircle: null, inorder: "newest", inTopic: null, mutedOpen: false,
    };
    root.innerHTML = '<div class="sws"></div>';
    const el = root.firstChild;
    const typing = () => el.contains(document.activeElement) && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);

    async function load(tab = st.tab) {
      try {
        st.data[tab] = await api.send(tab, tab === "inbox" ? { circle: st.incircle, order: st.inorder, topic: st.inTopic } : null);
        st.data.header = st.data[tab];
      } catch (e) { st.note = e.message; }
      if (tab === st.tab) draw();
    }
    async function act(msg, data, { reload = st.tab, done = "" } = {}) {
      st.busy = true; draw();
      try { const r = await api.send(msg, data); st.note = done; st.busy = false; if (reload) await load(reload); return r; }
      catch (e) { st.note = e.message; st.busy = false; draw(); return null; }
    }

    // ── the head: the circles, the counts, the tabs ──
    function head() {
      const h = st.data.header;
      const relays = (list, label, cls) => (list?.length ? `<span class="sws-circ ${cls}"><i class="${list.some((r) => r.up) ? "up" : ""}"></i>${esc(label)} · <b>${list.filter((r) => r.up).length}/${list.length}</b> relays</span>` : "");
      const team = h?.team ? relays(h.relays.team, h.team.name, "team") : '<span class="sws-circ off"><i></i>Team · no relay</span>';
      const inbox = st.data.inbox?.lessons?.filter((l) => (Date.now() / 1000 - l.createdAt) < 86_400).length;
      return `<div class="sws-head">
        <h1>${ICON}Swarm</h1>
        <div class="sws-circles">${h ? relays(h.relays.public, "Public", "pub") : ""}${h ? team : ""}</div>
        ${h ? `<div class="sws-tally"><b>${h.shared}</b> shared${h.pending ? ` · <b class="wait">${h.pending}</b> waiting for your OK` : ""} · <b>${h.received}</b> in · following <b>${h.following}</b></div>` : ""}
      </div>
      <div class="sws-tabs" role="tablist">${[["catalog", "Catalog"], ["share", `Share${h?.pending ? `<span class="n wait">${h.pending} waiting</span>` : ""}`], ["inbox", `Inbox${inbox ? `<span class="n">${inbox} new</span>` : ""}`]]
        .map(([k, n]) => `<button type="button" role="tab" class="sws-tab" aria-selected="${st.tab === k}" data-tab="${k}">${n}</button>`).join("")}</div>`;
    }

    // ── Catalog ──
    const groupOf = (t) => (t.teamOnly ? "Team only" : t.category ?? "Being sorted");
    function catalogList(d) {
      const q = st.q.trim().toLowerCase();
      const list = d.topics.filter((t) => (st.cat === "all" ? !t.teamOnly : groupOf(t) === st.cat)
        && (st.show !== "following" || t.following) && (st.show !== "net" || t.facts) && (st.show !== "new" || t.swarm.public?.lessons || t.swarm.team?.lessons)
        && (!q || `${t.name} ${t.swarm.public?.sample ?? ""} ${t.swarm.team?.sample ?? ""}`.toLowerCase().includes(q)));
      const lessons = (t) => (t.swarm.public?.lessons ?? 0) + (t.swarm.team?.lessons ?? 0);
      const last = (t) => Math.max(t.swarm.public?.lastAt ?? 0, t.swarm.team?.lastAt ?? 0);
      return list.sort(st.sort === "az" ? (a, b) => a.name.localeCompare(b.name) : st.sort === "facts" ? (a, b) => b.facts - a.facts || a.name.localeCompare(b.name)
        : (a, b) => lessons(b) - lessons(a) || last(b) - last(a) || b.facts - a.facts);
    }
    function card(t, team) {
      const p = t.swarm.public, tm = t.swarm.team;
      const stats = [p?.lessons ? `<span><b>${p.lessons}</b> lesson${p.lessons === 1 ? "" : "s"}</span><span><b>${p.authors}</b> Kepler${p.authors === 1 ? "" : "s"}</span><span class="fresh">${ago(p.lastAt)}</span>` : "<span>no lessons in the swarm yet</span>",
        tm?.lessons ? `<span class="team"><b>${tm.lessons}</b> from ${esc(team?.name ?? "the team")}</span>` : "", t.facts ? `<span><b>${t.facts}</b> fact${t.facts === 1 ? "" : "s"} in your net</span>` : ""].join("");
      const sample = tm?.sample ?? p?.sample;
      const shares = t.state === "public" ? '<span class="sws-pill pub">you share · public</span>' : t.state === "team" ? `<span class="sws-pill team">you share · ${esc(team?.name ?? "team")}</span>` : "";
      const followable = !t.teamOnly || team;
      return `<article class="sws-card${t.following ? " following" : ""}${t.teamOnly ? " locked" : ""}">
        <div class="t"><div><h3>${esc(t.name)}</h3><div class="c">${esc(groupOf(t))}</div></div>${shares}</div>
        <div class="sws-stats">${stats}</div>
        ${t.teamOnly && !team ? `<p class="sws-sample none">Team only: ${esc(t.publicWhy)}. Its lessons come from your team's relay once one is set up.</p>`
          : sample ? `<p class="sws-sample"><span>${esc(sample)}</span></p>` : '<p class="sws-sample none">Nobody has shared a lesson on it yet.</p>'}
        <div class="a"><button type="button" class="sws-btn sm ${t.following ? "on" : "pri"}" data-follow="${esc(t.tag)}" data-on="${!t.following}"${st.busy || !followable ? " disabled" : ""}>${t.following ? "Following ✓" : "Follow"}</button>
          ${t.following && (p?.lessons || tm?.lessons) ? `<button type="button" class="sws-btn sm sws-ghost" data-read="${esc(t.tag)}">Read in the inbox</button>` : ""}</div>
      </article>`;
    }
    function catalogCards() {
      const d = st.data.catalog;
      return catalogList(d).map((t) => card(t, d.team)).join("") || '<p class="sws-quiet">No topic matches.</p>';
    }
    function catalog() {
      const d = st.data.catalog;
      if (!d) return '<p class="sws-quiet">Loading the catalog…</p>';
      const counts = new Map();
      for (const t of d.topics) counts.set(groupOf(t), (counts.get(groupOf(t)) ?? 0) + 1);
      const cats = [["All topics", "all", d.topics.filter((t) => !t.teamOnly).length], ...[...d.categories, "Being sorted"].map((c) => [c, c, counts.get(c) ?? 0]).filter(([, , n]) => n)];
      const young = d.topics.filter((t) => t.swarm.public?.lessons).length;
      const seg = (key, opts) => `<div class="sws-seg" role="group">${opts.map(([v, n]) => `<button type="button" aria-pressed="${st[key] === v}" data-${key}="${v}">${n}</button>`).join("")}</div>`;
      return `<div class="sws-top">
          <label class="sws-search"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input id="swsQ" type="search" placeholder="Search topics or lessons" value="${esc(st.q)}"></label>
          ${seg("show", [["all", "All"], ["following", "Following"], ["net", "In your net"], ["new", "In the swarm"]])}
          ${seg("sort", [["active", "Most active"], ["facts", "Most facts"], ["az", "A–Z"]])}
        </div>
        ${young < 10 ? `<div class="sws-note"><b>The swarm is young.</b> ${young ? `${young} topic${young === 1 ? " carries" : "s carry"} lessons so far` : "No topic carries lessons yet"}; the rest come from your own net. Follow them and their lessons come in as soon as someone shares one.</div>` : ""}
        <div class="sws-cat">
          <nav class="sws-cats" aria-label="Categories">${cats.map(([n, c, k]) => `<button type="button" aria-pressed="${st.cat === c}" data-cat="${esc(c)}">${esc(n)}<span>${k}</span></button>`).join("")}
            ${counts.get("Team only") ? `<hr><button type="button" class="lock" aria-pressed="${st.cat === "Team only"}" data-cat="Team only">Team only<span>${counts.get("Team only")}</span></button>` : ""}</nav>
          <div class="sws-cards" id="swsCards">${catalogCards()}</div>
        </div>`;
    }

    // ── Share ──
    // A lesson waiting for the owner's OK: every field as it would be signed (the kind, the time, the key and the
    // signature are added when it is), the second judge's verdict, the fact it came from (never sent), the last error.
    function waiting(w, team) {
      const key = `${w.circle}:${w.memoryId}`, isTeam = w.circle === "team";
      const tags = w.tags.map((t) => `<code>${esc(JSON.stringify(t))}</code>`).join("");
      const judge = w.judge ? `${w.judge.clean ? "clean" : "not clean"} — ${esc(w.judge.why)}` : "none: the team's own relay";
      return `<article class="sws-ok${isTeam ? " team" : ""}">
        <div class="m"><span class="sws-pill ${isTeam ? "team" : "pub"}">${isTeam ? esc(team?.name ?? "team") : "public"}</span>
          <span>${isTeam ? "to your team's relay only" : "to every Kepler, public for good"}</span>${w.signed ? '<span class="sgn">signed · no relay confirmed it yet</span>' : ""}
          <span class="sp"></span><time>${esc(dateOf(w.queuedAt))}</time></div>
        <dl class="sws-ev"><dt>Content</dt><dd class="tx">${esc(w.content)}</dd><dt>Tags</dt><dd class="tg">${tags}</dd><dt>Second check</dt><dd>${judge}</dd></dl>
        ${w.fact ? `<details class="sws-fact"><summary>The fact it came from${w.source ? ` · ${esc(w.source)}` : ""} — stays on this machine</summary><p>${esc(w.fact)}</p></details>` : ""}
        ${w.error ? `<p class="sws-err">${esc(w.error)}</p>` : ""}
        <div class="acts"><button type="button" class="sws-btn sm pri" data-approve="${w.memoryId}" data-circle="${w.circle}"${st.busy ? " disabled" : ""}>${st.armed === `ok:${key}` ? "Click again to publish" : w.signed ? "Send again" : "Approve and publish"}</button>
          <button type="button" class="sws-btn sm sws-ghost" data-reject="${w.memoryId}" data-circle="${w.circle}"${st.busy ? " disabled" : ""}>${st.armed === `no:${key}` ? "Click again to reject" : "Reject"}</button></div>
      </article>`;
    }
    function preview(t) {
      const p = st.preview;
      if (!p || p.tag !== t.tag) return "";
      const body = p.loading ? '<p class="sws-quiet">Writing the next lessons… nothing is sent.</p>'
        : p.error ? `<p class="sws-err">${esc(p.error)}</p>`
        : !p.items.length ? '<p class="sws-quiet">No fact on this topic waits to be shared (with the sources and rules you set).</p>'
        : p.items.map((i) => `<div class="sws-pvi"><span class="v ${i.go ? "go" : "no"}">${i.go ? "Would go out" : "Left out"}</span><div>${i.lesson ? (i.go ? esc(i.lesson) : `<s>${esc(i.lesson)}</s>`) : ""}${i.reason ? `<span class="why">${esc(i.reason)}</span>` : ""}<span class="src">from ${esc(i.source)}${i.createdAt ? `, ${esc(dateOf(i.createdAt))}` : ""}</span></div></div>`).join("");
      return `<tr class="sws-preview"><td colspan="6"><div class="sws-pv"><div class="sws-pvh"><span>The next lessons ${p.circle === "team" ? "for the team" : "in public"}, as they would go out — nothing is sent</span><button type="button" class="sws-btn sm sws-ghost" data-pvclose>Close</button></div>${body}</div></td></tr>`;
    }
    function share() {
      const d = st.data.share;
      if (!d) return '<p class="sws-quiet">Loading…</p>';
      const r = d.rules, team = d.team;
      const rows = d.topics.map((t) => {
        const seg = `<div class="sws-seg" role="group" aria-label="Circle of ${esc(t.name)}">
          <button type="button" aria-pressed="${t.state === "off"}" data-set="${esc(t.tag)}" data-to="off"${st.busy ? " disabled" : ""}>Off</button>
          <button type="button" class="team" aria-pressed="${t.state === "team"}" data-set="${esc(t.tag)}" data-to="team"${!team || st.busy ? ` disabled title="${team ? "" : "No team relay set up"}"` : ""}>${esc(team?.name ?? "Team")}</button>
          <button type="button" class="pub" aria-pressed="${t.state === "public"}" data-set="${esc(t.tag)}" data-to="public"${!t.publicOk || st.busy ? ` disabled title="${esc(t.publicOk ? "" : `Not public: ${t.publicWhy}`)}"` : ""}>Public</button></div>`;
        const pvCircle = t.state === "team" || (!t.publicOk && team) ? "team" : t.publicOk ? "public" : null;
        return `<tr><td><span class="nm">${esc(t.name)}</span>${t.publicOk ? "" : `<span class="why">${t.teamOnly ? "team only" : "public after the check"} · ${esc(t.publicWhy)}</span>`}</td>
          <td class="n">${t.facts}</td><td>${seg}</td><td class="n">${t.shared}</td><td class="n">${t.left}</td>
          <td class="r">${pvCircle ? `<button type="button" class="sws-btn sm ${st.preview?.tag === t.tag ? "on" : "sws-ghost"}" data-pv="${esc(t.tag)}" data-circle="${pvCircle}"${st.preview?.loading ? " disabled" : ""}>Preview</button>` : ""}</td></tr>${preview(t)}`;
      }).join("");
      const sources = Object.entries(d.sourceNames).map(([k, n]) => `<button type="button" class="sws-chip src" aria-pressed="${r.sources.includes(k)}" data-src="${k}"${st.busy ? " disabled" : ""}>${esc(n)}</button>`).join("");
      const never = r.neverShare.map((w) => `<span class="sws-chip">${esc(w)}<button type="button" class="rm" data-unnever="${esc(w)}" aria-label="Remove ${esc(w)}"${st.busy ? " disabled" : ""}>×</button></span>`).join("");
      const left = d.leftOut.map((g) => `<div class="sws-lrow"><div><b>${esc(g.reason.split(": ")[0])}:</b> ${esc(g.reason.split(": ").slice(1).join(": "))}${g.example?.fact ? `<span class="f">“${esc(g.example.fact)}”</span>` : ""}</div><div class="c">${g.count}</div></div>`).join("")
        || '<p class="sws-quiet">Nothing was left out in the last 30 days.</p>';
      const shared = d.sharedLessons.map((s) => `<div class="sws-shr${s.revoked ? " gone" : ""}"><span class="sws-pill ${s.circle === "team" ? "team" : "pub"}">${s.circle === "team" ? esc(team?.name ?? "team") : "public"}</span><span class="tx" title="${esc(s.lesson)}">${esc(s.lesson)}</span><time>${esc(dateOf(s.at))}</time>
        ${s.revoked ? '<span class="sws-quiet">revoked</span>' : `<button type="button" class="sws-btn sm sws-ghost" data-revoke="${s.memoryId}" data-circle="${s.circle}"${st.busy ? " disabled" : ""}>${st.armed === `${s.circle}:${s.memoryId}` ? "Click again" : "Revoke"}</button>`}</div>`).join("")
        || '<p class="sws-quiet">Nothing shared yet.</p>';
      return `<div class="sws-share">
        <div class="sws-stack">
          <div class="sws-panel">
            <h2>What may go out</h2>
            <div class="sws-row"><div><div class="l">Only checked facts</div><div class="h">Your notes and the facts a fact check or you confirmed. Session facts are often wrong until checked.</div></div>
              <button type="button" class="sws-sw" role="switch" aria-checked="${r.onlyChecked}" aria-label="Only checked facts" data-checked${st.busy ? " disabled" : ""}></button></div>
            <div><div class="l">Sources</div><div class="sws-chips">${sources}</div><p>Mail, Teams, Jira and on-call never.</p></div>
            <div><div class="l">Never share</div><div class="sws-chips">${never}<input id="swsNever" class="sws-add" placeholder="+ Add a word" aria-label="Add a word never to share"></div>
              <p>Your employer, customers, code names — in public lessons. Names, repositories, hosts and secrets are refused anyway.</p></div>
            <div class="sws-row"><div class="l">Lessons a day</div><label class="sws-limit"><input id="swsPerDay" type="number" min="0" max="200" value="${r.maxPerDay}" aria-label="Lessons a day"><span>today ${r.today.public + r.today.team}</span></label></div>
          </div>
          <div class="sws-panel">
            <h2>Team circle</h2>
            ${team ? `<p>Lessons on ${esc(team.name)} topics go only to your team's relay, never to a public one, and may name your systems, repositories and tickets. People, addresses and secrets never.</p>`
              : "<p>Lessons on team topics go only to your team's own relay and may name your systems, repositories and tickets. Set one up in Settings › Plugins › Swarm (Team relay, Team name, Team relay token), then restart Kepler.</p>"}
          </div>
        </div>
        <div class="sws-stack">
          <div><div class="sws-k">Waiting for your OK <span class="n">${d.pending.length}</span> <span class="dim">· signed and sent only when you approve</span></div>
            <div class="sws-list">${d.pending.map((w) => waiting(w, team)).join("") || '<p class="sws-quiet">Nothing waits. Lessons on the topics you share wait here for your OK; none goes out without it.</p>'}</div></div>
          <div><div class="sws-k">Topics and their circle</div>
            <div class="sws-tblwrap"><table class="sws-tbl"><thead><tr><th>Topic</th><th class="n">Facts</th><th>Circle</th><th class="n">Shared</th><th class="n">Left out</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></div>
          <div><div class="sws-k">Left out, and why <span class="dim">· last 30 days</span></div><div class="sws-list">${left}</div></div>
          <div><div class="sws-k">Shared <span class="n">${d.sharedLessons.filter((s) => !s.revoked).length}</span></div><div class="sws-list">${shared}</div></div>
        </div>
      </div>`;
    }

    // ── Inbox ──
    function inbox() {
      const d = st.data.inbox;
      if (!d) return '<p class="sws-quiet">Loading…</p>';
      const team = d.team;
      // The server leaves out muted authors and other topics before its limit.
      const shown = d.lessons, hidden = d.hidden;
      const seg = (key, opts) => `<div class="sws-seg" role="group">${opts.map(([v, n, dis]) => `<button type="button" aria-pressed="${st[key] === v}" data-${key}="${v ?? ""}"${dis ? " disabled" : ""}>${n}</button>`).join("")}</div>`;
      const cards = shown.map((l) => `<article class="sws-les${l.circle === "team" ? " team" : ""}${l.taken ? " taken" : ""}">
          <div class="m"><span class="sws-pill ${l.circle === "team" ? "team" : "pub"}">${l.circle === "team" ? esc(team?.name ?? "team") : "public"}</span><span>${esc(l.topics.join(", "))}${l.version ? ` · v${esc(l.version)}` : ""}</span><span>·</span><span class="who" title="${esc(l.pubkey)}">${esc(l.author)}</span><span>(${l.byAuthor} lesson${l.byAuthor === 1 ? "" : "s"} from them)</span><span>·</span><span>${ago(l.createdAt)}</span></div>
          <p>${esc(l.content)}</p>
          <div class="acts">
            <button type="button" class="sws-btn sm vote up" aria-pressed="${l.myVote === 1}" data-vote="${esc(l.eventId)}" data-up="1"${st.busy ? " disabled" : ""}>👍 Worked for me</button>
            <button type="button" class="sws-btn sm vote down" aria-pressed="${l.myVote === -1}" data-vote="${esc(l.eventId)}" data-up="0"${st.busy ? " disabled" : ""}>👎 Wrong</button>
            <span class="rank">${l.up || l.down ? `confirmed by <b>${l.up}</b>${l.down ? ` · <span class="bad">called wrong by ${l.down}</span>` : ""}` : "nobody has judged it yet"}</span>
            <span class="sp"></span>
            ${l.taken ? '<span class="sws-pill ok">in your net</span>' : `<button type="button" class="sws-btn sm" data-take="${esc(l.eventId)}"${st.busy ? " disabled" : ""}>Take into my net</button>`}
            <button type="button" class="sws-btn sm sws-ghost" data-mute="${esc(l.pubkey)}"${st.busy ? " disabled" : ""}>Mute author</button>
          </div></article>`).join("");
      const muted = st.mutedOpen ? `<div class="sws-panel sws-muted"><h2>Muted authors</h2>${d.muted.map((m) => `<div class="sws-row"><span class="who" title="${esc(m.pubkey)}">${esc(m.author)}</span><span class="sws-quiet">since ${esc(dateOf(m.at))}</span><button type="button" class="sws-btn sm" data-unmute="${esc(m.pubkey)}">Hear again</button></div>`).join("") || '<p>Nobody is muted.</p>'}</div>` : "";
      return `<div class="sws-top">
          ${seg("incircle", [[null, "All"], ["team", esc(team?.name ?? "Team"), !team], ["public", "Public"]])}
          ${seg("inorder", [["newest", "Newest"], ["confirmed", "Most confirmed"]])}
          ${st.inTopic ? `<span class="sws-chip on">${esc(st.inTopic)}<button type="button" class="rm" data-intopic aria-label="Show every topic">×</button></span>` : ""}
          <button type="button" class="sws-link" data-mutedopen>${d.muted.length} author${d.muted.length === 1 ? "" : "s"} muted${hidden ? ` · ${hidden} lesson${hidden === 1 ? "" : "s"} hidden` : ""}</button>
        </div>${muted}
        <div class="sws-feed">${cards || `<p class="sws-quiet">${d.lessons.length ? "No lesson matches." : "No lesson has come in yet. Follow topics in the catalog; lessons on them come in as soon as someone shares one."}</p>`}</div>`;
    }

    function draw() {
      const view = st.tab === "share" ? share() : st.tab === "inbox" ? inbox() : catalog();
      el.innerHTML = `${head()}<section class="sws-view" role="tabpanel">${view}</section>${st.note ? `<div class="sws-toast" role="status">${esc(st.note)}<button type="button" data-unnote aria-label="Dismiss">×</button></div>` : ""}`;
    }

    el.addEventListener("click", async (e) => {
      const b = e.target.closest("button");
      if (!b || b.disabled) return;
      const ds = b.dataset;
      if (ds.tab) { st.tab = ds.tab; st.note = ""; draw(); load(ds.tab); return; }
      if (ds.unnote !== undefined) { st.note = ""; draw(); return; }
      // catalog
      if (ds.cat) { st.cat = ds.cat; draw(); return; }
      if (ds.show) { st.show = ds.show; draw(); return; }
      if (ds.sort) { st.sort = ds.sort; draw(); return; }
      if (ds.follow) { await act("follow", { tag: ds.follow, on: ds.on === "true" }, { reload: "catalog" }); return; }
      if (ds.read) { st.tab = "inbox"; st.inTopic = ds.read; draw(); load("inbox"); return; }
      // share
      if (ds.set) { await act("set", { tag: ds.set, to: ds.to }, { reload: "share" }); return; }
      if (ds.pv) {
        if (st.preview?.tag === ds.pv && !st.preview.loading) { st.preview = null; draw(); return; }
        st.preview = { tag: ds.pv, circle: ds.circle, loading: true }; draw();
        try { const r = await api.send("preview", { tag: ds.pv, circle: ds.circle }); st.preview = { ...r, loading: false }; }
        catch (err) { st.preview = { tag: ds.pv, circle: ds.circle, error: err.message }; }
        draw(); return;
      }
      if (ds.pvclose !== undefined) { st.preview = null; draw(); return; }
      if (ds.checked !== undefined) { await act("rules", { onlyChecked: b.getAttribute("aria-checked") !== "true" }, { reload: "share" }); return; }
      if (ds.src) {
        const now = st.data.share.rules.sources, next = now.includes(ds.src) ? now.filter((s) => s !== ds.src) : [...now, ds.src];
        await act("rules", { sources: next }, { reload: "share" }); return;
      }
      if (ds.unnever) { await act("rules", { neverShare: st.data.share.rules.neverShare.filter((w) => w !== ds.unnever) }, { reload: "share" }); return; }
      // Approve and reject each take a second click; a refusal or a relay that confirms nothing shows on the lesson too.
      if (ds.approve || ds.reject) {
        const key = `${ds.approve ? "ok" : "no"}:${ds.circle}:${ds.approve ?? ds.reject}`;
        if (st.armed !== key) { st.armed = key; draw(); setTimeout(() => { if (st.armed === key) { st.armed = null; draw(); } }, 4000); return; }
        st.armed = null;
        const r = await act(ds.approve ? "approve" : "reject", { memoryId: Number(ds.approve ?? ds.reject), circle: ds.circle },
          { reload: "share", done: ds.approve ? "Published: signed and sent to the relays." : "Rejected: this fact is never offered again." });
        if (!r) load("share");
        return;
      }
      if (ds.revoke) {
        const key = `${ds.circle}:${ds.revoke}`;
        if (st.armed !== key) { st.armed = key; draw(); setTimeout(() => { if (st.armed === key) { st.armed = null; draw(); } }, 4000); return; }
        st.armed = null;
        await act("revoke", { memoryId: Number(ds.revoke), circle: ds.circle }, { reload: "share", done: "Revoked: a request to every relay of that circle." }); return;
      }
      // inbox
      if (ds.incircle !== undefined) { st.incircle = ds.incircle || null; draw(); load("inbox"); return; }
      if (ds.inorder) { st.inorder = ds.inorder; draw(); load("inbox"); return; }
      if (ds.intopic !== undefined) { st.inTopic = null; draw(); load("inbox"); return; }
      if (ds.mutedopen !== undefined) { st.mutedOpen = !st.mutedOpen; draw(); return; }
      if (ds.vote) { await act("vote", { eventId: ds.vote, up: ds.up === "1" }, { reload: "inbox", done: ds.up === "1" ? "Thanks — your vote went to the relays." : "Marked wrong — your vote went to the relays." }); return; }
      if (ds.take) {
        const r = await act("take", { eventId: ds.take }, { reload: "inbox" });
        if (r) { st.note = "Taken into your net as a fact of your own."; draw(); }
        return;
      }
      if (ds.mute) { await act("mute", { pubkey: ds.mute, on: true }, { reload: "inbox", done: "Muted: their lessons are hidden here and left out of your knowledge search." }); return; }
      if (ds.unmute) { await act("mute", { pubkey: ds.unmute, on: false }, { reload: "inbox" }); return; }
    });
    // The search narrows the cards without redrawing the field; the words never to share and the day's limit save on
    // Enter or when the field is left.
    el.addEventListener("input", (e) => {
      if (e.target.id !== "swsQ") return;
      st.q = e.target.value;
      const cards = el.querySelector("#swsCards");
      if (cards) cards.innerHTML = catalogCards();
    });
    el.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      if (e.target.id === "swsNever" && e.target.value.trim()) act("rules", { neverShare: [...st.data.share.rules.neverShare, e.target.value.trim()] }, { reload: "share" });
      if (e.target.id === "swsPerDay") e.target.blur();
    });
    el.addEventListener("change", (e) => {
      // An emptied field is no limit of 0: it is left as it was.
      if (e.target.id === "swsPerDay") { if (e.target.value.trim() === "") draw(); else act("rules", { maxPerDay: Number(e.target.value) }, { reload: "share" }); }
    });

    // Read again every minute while it shows — not while the owner types in it.
    const timer = setInterval(() => { if (api.active() && !typing() && !st.busy && !st.preview?.loading) load(); }, 60_000);
    draw();
    return {
      render: () => { load(); if (st.tab !== "inbox") load("inbox"); },
      escape: () => {
        if (st.preview) { st.preview = null; draw(); return true; }
        if (st.mutedOpen) { st.mutedOpen = false; draw(); return true; }
        return false;
      },
      close: () => clearInterval(timer),
    };
  }
})();
