// media/teams.js — the Teams station's message helpers (media/orbit.js draws the station): a message's pictures and GIFs
// out of its sanitized HTML (teams/teams.js extractMessageRich), its words as rich text — the owner's mentions, the Jira
// keys Kepler resolved with their status, links —, runs of one sender's messages, a person's initials and colour. No DOM:
// test/orbit/teamsRich.test.js loads it with a window of its own.
(function () {
  const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const unent = (s) => String(s ?? "").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const attr = (tag, name) => {
    const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
    return m ? unent(m[1] ?? m[2]) : null;
  };

  // What of a message's images is a picture to show, and how: Teams' own (the attachment proxy's path — the host reads
  // it as data), a GIF from Giphy (the page's policy lets its hosts in: Teams' GIF picker is Giphy's), an inline raster
  // image. Anything else stays what it was: its alt text (an emoji's character).
  const ATTACHMENT = /^\/api\/teams\/attachment\/[^\s"'<>]+$/;
  const GIF = /^https:\/\/(?:media\d{0,2}|i)\.giphy\.com\/[^\s"'<>]+$/i;
  const DATA = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i;
  const pictureKind = (src) => (ATTACHMENT.test(src ?? "") ? "attachment" : GIF.test(src ?? "") ? "gif" : DATA.test(src ?? "") ? "data" : null);

  // The pictures in a message's HTML, each once, in order: [{ kind, src, alt, w, h }].
  function picturesIn(html) {
    const out = [], seen = new Set();
    for (const tag of String(html ?? "").match(/<img\b[^>]*>/gi) ?? []) {
      const src = attr(tag, "src"), kind = pictureKind(src);
      if (!kind || seen.has(src)) continue;
      seen.add(src);
      const n = (v) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? Math.round(x) : null; };
      out.push({ kind, src, alt: attr(tag, "alt") || null, w: n(attr(tag, "width")), h: n(attr(tag, "height")) });
    }
    return out;
  }

  const URL_RE = String.raw`\bhttps?:\/\/[^\s<>"'\x60]+[^\s<>"'\x60.,;:!?)\]}]`;
  const KEY_RE = String.raw`\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b`;
  const PR_RE = /https:\/\/[^\s/<>"'`]+\/[\w.-]+\/[\w.-]+\/pull\/\d+/g;
  const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  // The Jira keys and pull-request links in some texts, each once — what the station asks Kepler to resolve.
  function refsIn(texts) {
    const keys = new Set(), prs = new Set();
    for (const t of texts) {
      for (const k of String(t ?? "").match(new RegExp(KEY_RE, "g")) ?? []) keys.add(k);
      for (const u of String(t ?? "").match(PR_RE) ?? []) prs.add(u);
    }
    return { keys: [...keys], prs: [...prs] };
  }

  // A Jira status as a pill's colour: done green, under way amber, the rest quiet — by Jira's category, else its words.
  function statusTone(ref) {
    const c = ref?.statusCategory, s = String(ref?.status ?? "");
    if (c === "done" || /^(done|closed|resolved|fixed|released)$/i.test(s)) return "ok";
    if (c === "indeterminate" || /progress|review|test|doing|blocked/i.test(s)) return "prog";
    return "new";
  }
  const keyTitle = (r) => [r.status, r.assignee, r.title].filter(Boolean).join(" · ") + (r.from === "sync" ? " (as last synced)" : "");

  // A message's words as HTML: escaped; links as the station opens them (data-href); "@<name>" where the owner is
  // mentioned (mentions: how each mention of them reads); a Jira key Kepler resolved (refs: key → its issue) with its
  // status on hover. Everything else is text.
  function richText(text, { mentions = [], refs = new Map() } = {}) {
    const names = [...new Set(mentions.filter(Boolean))].sort((a, b) => b.length - a.length).map(reEsc);
    const re = new RegExp(`(${URL_RE})|(${names.length ? `@(?:${names.join("|")})` : "(?!)"})|(${KEY_RE})`, "g");
    const s = String(text ?? "");
    let out = "", at = 0, m;
    while ((m = re.exec(s))) {
      out += esc(s.slice(at, m.index));
      at = m.index + m[0].length;
      if (m[1]) out += `<a class="lnk" data-href="${esc(m[1])}" title="${esc(m[1])}">${esc(m[1])}</a>`;
      else if (m[2]) out += `<span class="tm-at">${esc(m[2])}</span>`;
      else {
        const r = refs.get(m[3]);
        out += r ? `<span class="tm-key ${statusTone(r)}"${r.url ? ` data-href="${esc(r.url)}"` : ""} title="${esc(keyTitle(r))}">${esc(m[3])}</span>` : esc(m[3]);
      }
    }
    return out + esc(s.slice(at));
  }

  // Runs: one sender's messages in a row, the same day, none more than gapMs after the one before — drawn under one
  // name and time. mine(m), who(m): the caller's reading of a message.
  function runsOf(msgs, { mine, who, gapMs = 10 * 60_000 }) {
    const runs = [];
    for (const m of msgs) {
      const t = Date.parse(m.ts), own = !!mine(m), name = who(m), last = runs.at(-1), prev = last?.msgs.at(-1);
      const same = last && last.mine === own && last.sender === name && new Date(prev.ts).toDateString() === new Date(t).toDateString()
        && t - Date.parse(prev.ts) <= gapMs;
      if (same) last.msgs.push(m);
      else runs.push({ mine: own, sender: name, ts: m.ts, msgs: [m] });
    }
    return runs;
  }

  // A name as names are compared (assistant/teamsContext.js nameKey): "(ext.)" aside, "Last First, DEPT" as "First
  // Last", case and diacritics folded, the words in any order.
  function nameKey(s) {
    let n = String(s ?? "").replace(/\([^)]*\)|\[[^\]]*\]/g, " ").trim();
    const dept = /^([^,]+),\s*[A-Z0-9][A-Z0-9-]*$/.exec(n);
    if (dept) n = dept[1];
    return n.normalize("NFD").replace(/\p{M}/gu, "").replace(/ł/g, "l").replace(/ß/g, "ss").toLowerCase()
      .split(/[^a-z0-9]+/).filter(Boolean).sort().join(" ");
  }
  // Initials for an avatar: the first and the last word's first letters ("Weber Dana, ENG-42" is Dana Weber: DW).
  function initials(name) {
    let n = String(name ?? "").replace(/\([^)]*\)|\[[^\]]*\]/g, " ").trim();
    const dept = /^([^,]+),\s*[A-Z0-9][A-Z0-9-]*$/.exec(n);
    if (dept) { const w = dept[1].trim().split(/\s+/); n = [w.at(-1), ...w.slice(0, -1)].join(" "); }
    const w = n.split(/[\s,]+/).filter((x) => /\p{L}|\p{N}/u.test(x));
    if (!w.length) return "?";
    return (w.length === 1 ? [...w[0]].slice(0, 2).join("") : [...w[0]][0] + [...w.at(-1)][0]).toUpperCase();
  }
  // A person's colour, the same for them everywhere (their name's hash into the station's palette).
  const PALETTE = ["#7CC8FF", "#FFB86B", "#5FD7A0", "#B79BFF", "#FF8FC7", "#9FB4D8", "#C8A2FF", "#6FD6D0"];
  function colorOf(name) {
    const k = nameKey(name);
    let h = 2166136261;
    for (let i = 0; i < k.length; i++) { h ^= k.charCodeAt(i); h = Math.imul(h, 16777619); }
    return PALETTE[(h >>> 0) % PALETTE.length];
  }

  window.KeplerTeams = { esc, picturesIn, pictureKind, refsIn, richText, statusTone, runsOf, nameKey, initials, colorOf };
})();
