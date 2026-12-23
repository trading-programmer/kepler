// The owner's sessions as somebody outside them sees them — the assistant in a talk (sessionTalk.js), another Kepler's
// sessions (keplers/sessions.js): which there are, what each is at, and the one that is meant.

const short = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const asked = (it) => it.input?.questions?.map((q) => `${q.question}${q.options?.length ? ` (${q.options.map((o) => o.label).join(", ")})` : ""}`).join(" / ") || it.title || `use ${it.tool}?`;

// Kepler's own sessions, the ones asleep too: never the assistant's own conversation, nor what another client drives.
// said: the owner's last words to it; asks: what it waits for them to answer.
export function sessionsOf(host) {
  const awake = host.list().filter((s) => !s.owner && s.status !== "ended" && s.sessionId);
  return [
    ...awake.map((s) => {
      const last = host.itemsAfter(s.key, null).findLast((i) => i.kind === "user" && !i.from && i.text?.trim()), open = host.asksOf(s.key)[0];
      return { id: s.sessionId, title: short(s.title, 80) || "Session", repo: s.repo ?? null, status: s.status, since: s.since ?? null, at: last?.at ?? s.lastAt ?? null, said: last ? short(last.text, 200) : null, asks: open ? short(asked(open), 300) : null };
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
