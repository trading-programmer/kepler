// The owner's sessions as somebody outside them sees them — the assistant in a talk (sessionTalk.js), another Kepler's
// sessions (keplers/sessions.js): which there are, what each is at, and the one that is meant.

import { koelner, levenshtein } from "./sttCorrect.js";

const short = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const asked = (it) => it.input?.questions?.map((q) => `${q.question}${q.options?.length ? ` (${q.options.map((o) => o.label).join(", ")})` : ""}`).join(" / ") || it.title || `use ${it.tool}?`;

// Kepler's own sessions, the ones asleep too: never the assistant's own conversation, nor what another client drives.
// said: the owner's last words to it; byOwner: whether what it works on, or did last, came from them, not from another session;
// asks: what it waits for them to answer, rights: it is a permission; last: what it said last.
export function sessionsOf(host) {
  const awake = host.list().filter((s) => !s.owner && s.status !== "ended" && s.sessionId);
  return [
    ...awake.map((s) => {
      const items = host.itemsAfter(s.key, null), last = items.findLast((i) => i.kind === "user" && !i.from && i.text?.trim()), open = host.asksOf(s.key)[0];
      return { id: s.sessionId, title: short(s.title, 80) || "Session", repo: s.repo ?? null, status: s.status, since: s.since ?? null, at: last?.at ?? s.lastAt ?? null, said: last ? short(last.text, 200) : null, byOwner: !items.findLast((i) => i.kind === "user")?.from, asks: open ? short(asked(open), 300) : null, ...(open && open.tool !== "AskUserQuestion" && { rights: true }), last: short(items.findLast((i) => i.kind === "text" && !i.streaming && i.text?.trim())?.text, 240) || null };
    }),
    ...host.dormant().filter((s) => !s.owner).map((s) => ({ id: s.sessionId, title: short(s.title, 80) || "Session", repo: s.repo ?? null, status: "asleep", since: s.lastAt ?? null, at: s.lastAt ?? null, said: null, asks: null })),
  ];
}

// The one meant: by its id, its title, a piece of its title.
export function pickSession(all, want) {
  const w = String(want ?? "").trim().toLowerCase(), names = () => all.slice(0, 20).map((s) => `"${s.title}"`).join(", ") || "none";
  if (!w) throw new Error(`which session: ${names()}?`);
  const hits = [(s) => s.id.toLowerCase() === w, (s) => s.title.toLowerCase() === w, (s) => s.title.toLowerCase().includes(w)].map((f) => all.filter(f)).find((l) => l.length) ?? [];
  if (hits.length !== 1) throw new Error(hits.length ? `which one: ${hits.map((s) => `"${s.title}" (${s.id})`).join(", ")}?` : `no session is called "${want}"; there are: ${names()}`);
  return hits[0];
}

// Names are misheard and half remembered: the one session whose title the words come close to, word by word, by sound or by a few
// letters ("Hafen Mein" for "Hafen Main", "Vorlage Wetteranalyse" for "Hafen: Vorlagen nach Wetteranalyse"). [] where none does, or
// two do: then somebody has to think, or to ask.
const NEAR = 0.6, AHEAD = 0.25;
const LITTLE = new Set("the a an of with for about and to der die das den dem mit von für zu zum zur und nach über an in session".split(" "));
const wordsOf = (t) => String(t ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w && !LITTLE.has(w));
const alike = (a, b) => {
  if (a === b) return 1;
  if (Math.min(a.length, b.length) < 3) return 0;
  if (a.length > 4 && b.length > 4 && (a.startsWith(b) || b.startsWith(a))) return 0.95;
  const near = 1 - levenshtein(a, b) / Math.max(a.length, b.length);
  return near >= 0.7 || (near >= 0.6 && a.slice(0, 3) === b.slice(0, 3)) ? near : koelner(a) === koelner(b) && near >= 0.45 ? 0.75 : 0;
};
// whole: every word of its title has to be there, not only some.
export function nearest(all, want, { whole = false } = {}) {
  const w = wordsOf(want);
  if (!w.length) return [];
  // Its repository helps, but many are of one.
  const score = (s) => { const t = wordsOf(s.title), r = wordsOf(s.repo); return w.reduce((n, x) => n + Math.max(0, ...t.map((y) => alike(x, y)), ...r.map((y) => alike(x, y) / 2)), 0) / w.length; };
  const by = all.map((s) => ({ s, n: score(s) })).filter((x) => x.n >= NEAR && (!whole || wordsOf(x.s.title).length === w.length)).sort((a, b) => b.n - a.n);
  const same = by.filter((x) => x.s.title === by[0].s.title), next = by.find((x) => x.s.title !== by[0].s.title);
  if (by.length && (!next || by[0].n - next.n >= AHEAD)) return same.map((x) => x.s);
  // "Kepla" is near to "Kepler" and as near to "Kepler Voice": the one of which no word is left over.
  const exact = by.filter((x) => by[0].n - x.n < AHEAD && wordsOf(x.s.title).length === w.length);
  return new Set(exact.map((x) => x.s.title)).size === 1 ? exact.map((x) => x.s) : [];
}

// What it showed last, a page's picture (pageShot) or a film (showMedia), or a picture it looked at itself while it works, so the
// owner sees how far it is: { id, kind, name, fresh, looked }. That one never takes the place of a film shown since the owner spoke last. fresh: for what the owner asked
// last, or just before; an older one is not what it is about any more.
const filmOf = (i) => i.media?.findLastIndex((m) => m.kind === "video" && m.file) ?? -1;
const lookedAt = (i) => (i.name === "Read" && i.state === "done" && /\.(?:png|jpe?g|webp|gif)$/i.test(i.input?.file_path ?? "") ? i.input.file_path : null);
export function shownOf(items) {
  let at = items.findLastIndex((i) => i.kind === "tool" && (i.shot || filmOf(i) >= 0 || lookedAt(i)));
  if (at < 0) return null;
  const given = (i) => i.shot || filmOf(i) >= 0, film = given(items[at]) ? -1 : items.findLastIndex((i) => i.kind === "tool" && filmOf(i) >= 0);
  if (film > items.findLastIndex((i) => i.kind === "user" && !i.from && i.text?.trim())) at = film;
  const i = items[at], n = filmOf(i), fresh = items.slice(at).filter((x) => x.kind === "user" && !x.from && x.text?.trim()).length < 2;
  return n >= 0 ? { id: `${i.id}/${n}`, kind: "video", name: short(i.media[n].name, 80), fresh } : { id: i.id, kind: "image", name: "", fresh, ...(!i.shot && { looked: true }) };
}
// Its file, by the session's id and its own: of the last one only, never out of the assistant's own conversation. null: another one is by now.
export function shownFile(host, id, show) {
  const s = host.list().find((x) => x.sessionId === id && !x.owner && x.status !== "ended"), items = s ? host.itemsAfter(s.key, null) : [], [of, n] = String(show).split("/"), i = shownOf(items)?.id === show ? items.findLast((x) => x.id === of) : null;
  return (n === undefined ? i?.shot ?? (i && lookedAt(i)) : i?.media?.[Number(n)]?.file) ?? null;
}

// One of them closer, for a screen that shows it (assistant/one/session.js): what it does, what it asks with all its choices, the
// last it said. doing: the step it is at, in its own words for it.
const SAID_MAX = 6000;
// What a permission is asked for, all of it, to be read before it is given: a command, a file with what changes in it, a plan, a
// page, else the tool with everything it gets. more: the fields beside that. cut: it is too long to be shown, so it cannot be given there.
const WANTS_MAX = 8000;
// Signs nobody sees, or that turn the reading round, named instead; a lone return, too: to PowerShell it is a new line.
export const inSight = (t) => String(t ?? "").replace(/\r\n/g, "\n").replace(/(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u00a0\u034f\u115f\u1160\u17b4\u17b5\u2800\u3164\uffa0\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu, (x) => `[U+${x.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}]`);
export function wants(a) {
  const i = { ...a.input }, w = { kind: "tool", tool: a.tool, text: "", change: null, more: null, cut: false };
  const cap = (t) => { const s = inSight(t); if (s.length > WANTS_MAX) w.cut = true; return s.slice(0, WANTS_MAX); };
  const take = (...keys) => { const r = keys.map((k) => i[k]); for (const k of keys) delete i[k]; return r; };
  const signed = (t, sign) => String(t ?? "").split("\n").map((l) => `${sign} ${l}`).join("\n");
  const change = (o, n) => [o && signed(o, "-"), n && signed(n, "+")].filter(Boolean).join("\n");
  if (a.tool === "ExitPlanMode") [w.kind, w.text] = ["plan", cap(take("plan")[0])];
  else if (["Bash", "PowerShell"].includes(a.tool)) {
    [w.kind, w.text] = ["command", cap(take("command")[0])];
    if (i.description === (a.description ?? undefined)) delete i.description; // it stands above
  }
  else if (a.tool === "Edit") { const [f, o, n] = take("file_path", "old_string", "new_string"); Object.assign(w, { kind: "file", text: cap(f), change: cap(change(o, n)) }); }
  else if (a.tool === "MultiEdit") { const [f, e] = take("file_path", "edits"); Object.assign(w, { kind: "file", text: cap(f), change: cap((e ?? []).map((x) => `${change(x.old_string, x.new_string)}${x.replace_all ? "\n(replace_all)" : ""}`).join("\n\n")) }); }
  else if (a.tool === "Write") { const [f, n] = take("file_path", "content"); Object.assign(w, { kind: "write", text: cap(f), change: cap(signed(n, "+")) }); }
  else if (a.tool === "WebFetch") [w.kind, w.text] = ["url", cap(take("url")[0])];
  else { w.text = Object.keys(i).length ? cap(JSON.stringify(i, null, 1)) : ""; return w; }
  if (Object.keys(i).length) w.more = cap(Object.entries(i).map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join("\n"));
  return w;
}

export function glanceOf(host, id) {
  const s = sessionsOf(host).find((x) => x.id === id);
  if (!s) return null;
  const awake = host.list().find((x) => x.sessionId === id && x.status !== "ended"), items = awake ? host.itemsAfter(awake.key, null) : [];
  const step = s.status === "working" ? items.findLast((i) => i.kind === "tool" && i.state === "running" && i.input?.description) : null, said = items.findLast((i) => i.kind === "text" && !i.streaming && i.text?.trim());
  const asks = awake ? host.asksOf(awake.key) : [], open = asks[0] ?? null, questions = open?.input?.questions?.map((q) => ({ question: q.question, options: q.options?.map((o) => ({ label: o.label, description: o.description ?? null })) ?? [] }));
  return {
    rights: asks.filter((a) => a.tool !== "AskUserQuestion").map((a) => ({ id: a.id, cut: wants(a).cut || String(a.description ?? "").length > WANTS_MAX })), // all that wait, one stands there
    id: s.id, title: s.title, status: s.status, since: s.since, doing: step ? short(step.input.description, 120) : null, said: said ? said.text.slice(0, SAID_MAX) : null,
    show: shownOf(items),
    ask: open ? { id: open.id, ...(questions?.length ? { questions } : { rights: short(open.title || open.description || `use ${open.tool}?`, 300), why: open.description ? inSight(open.description).trim().slice(0, WANTS_MAX) : null, wants: wants(open) }) } : null,
  };
}
