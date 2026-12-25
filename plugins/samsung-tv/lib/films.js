// What the owner has seen and what they thought of it, for suggestions that fit and that they do not know yet; and the
// services they pay for, where a suggestion has to be found.
const plain = (t) => String(t ?? "").toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
// The services the widget offers to tap, by the names their apps go by on the TV.
const SERVICES = ["Netflix", "Disney+", "Prime Video", "Apple TV", "Paramount+", "HBO Max", "Hulu", "Peacock", "WOW", "RTL+", "Joyn", "MagentaTV", "Crunchyroll", "ARD Mediathek", "ZDF", "ARTE"];
export const VERDICTS = ["loved", "liked", "disliked", "not interested"];

// Those with an app on the TV (all while its apps are not known), and what they have besides.
export function servicesToOffer(apps, have) {
  const known = apps.length ? SERVICES.filter((s) => apps.some((a) => plain(a) === plain(s) || plain(a).startsWith(`${plain(s)} `))) : SERVICES;
  return [...known, ...have.filter((h) => !known.some((s) => plain(s) === plain(h)))];
}

// db: better-sqlite3's.
export function createFilms(db, now = () => new Date().toISOString()) {
  const all = () => db.prepare("SELECT * FROM samsung_tv_films ORDER BY at DESC").all();
  const facts = () => Object.fromEntries(db.prepare("SELECT key, value FROM samsung_tv_facts").all().map((r) => [r.key, JSON.parse(r.value)]));
  const fact = (key, value) => db.prepare("INSERT INTO samsung_tv_facts (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
  // The one kept under this title; two of a title are told apart by their years.
  const find = ({ title, year }) => all().find((f) => plain(f.title) === plain(title) && (!year || !f.year || f.year === year));

  function remember(film) {
    if (!plain(film.title)) throw new Error("which film?");
    const was = find(film);
    if (film.forget) { if (!was) throw new Error(`"${film.title}" is not kept`); db.prepare("DELETE FROM samsung_tv_films WHERE id = ?").run(was.id); return; }
    const verdict = film.verdict ?? was?.verdict ?? null, seen = film.seen ?? (film.verdict && film.verdict !== "not interested" ? true : !!was?.seen);
    const f = { title: was?.title ?? film.title.trim(), year: film.year ?? was?.year ?? null, seen: seen ? 1 : 0, verdict, note: film.note ?? was?.note ?? null, at: now() };
    if (was) db.prepare("UPDATE samsung_tv_films SET title = @title, year = @year, seen = @seen, verdict = @verdict, note = @note, at = @at WHERE id = @id").run({ ...f, id: was.id });
    else db.prepare("INSERT INTO samsung_tv_films (title, year, seen, verdict, note, at) VALUES (@title, @year, @seen, @verdict, @note, @at)").run(f);
  }

  // The well-known films and series (known-films.json, known-series.json) with what is kept of each: one may be kept under any of its titles.
  const near = (f, k) => !f.year || !k.year || Math.abs(f.year - k.year) <= 1;
  const called = (f, lang) => f.titles[lang] ?? f.title;
  function library(known, lang) {
    const kept = Map.groupBy(all(), (k) => plain(k.title));
    return known.map((f) => {
      const k = [f.title, ...Object.values(f.titles)].flatMap((t) => kept.get(plain(t)) ?? []).find((x) => near(f, x));
      const title = called(f, lang);
      return { id: f.id, tv: !!f.tv, title, also: title === f.title ? null : f.title, year: f.year, genres: f.genres, series: f.series, poster: !!f.poster, seen: !!k?.seen, loved: k?.verdict === "loved" };
    });
  }
  // Ticked there: seen, or a favourite (which is seen); unticked, it goes, unless they said something about it.
  function mark(films, lang, { seen, loved }) {
    db.transaction(() => {
      const kept = all();
      for (const f of films) {
        const names = [f.title, ...Object.values(f.titles)].map(plain), k = kept.find((x) => names.includes(plain(x.title)) && near(f, x));
        if (seen || loved) remember({ title: k?.title ?? called(f, lang), year: k ? k.year ?? undefined : f.year, seen: true, ...(loved && { verdict: "loved" }) });
        if (!k) continue;
        if (seen === false) db.prepare(k.note ? "UPDATE samsung_tv_films SET seen = 0, verdict = NULL WHERE id = ?" : "DELETE FROM samsung_tv_films WHERE id = ?").run(k.id);
        else if (loved === false) db.prepare("UPDATE samsung_tv_films SET verdict = NULL WHERE id = ?").run(k.id);
      }
    })();
  }

  // Their favourites as they wrote them down, all at once: one taken off the list is still one they have seen.
  const favourites = () => all().filter((f) => f.verdict === "loved").map((f) => f.title).sort((a, b) => a.localeCompare(b));
  function setFavourites(titles) {
    const want = new Set(titles.map(plain));
    for (const f of all()) if (f.verdict === "loved" && !want.has(plain(f.title))) db.prepare("UPDATE samsung_tv_films SET verdict = NULL WHERE id = ?").run(f.id);
    for (const title of titles) if (find({ title })?.verdict !== "loved") remember({ title, verdict: "loved" });
  }

  function inWords() {
    const list = all(), { services, taste } = facts();
    const says = (f) => `${f.title}${f.year ? ` (${f.year})` : ""}${f.note ? `: ${f.note}` : ""}`;
    const part = (label, test) => { const x = list.filter(test); return x.length ? `${label}: ${x.map(says).join("; ")}` : null; };
    return [
      `Services they have: ${services?.length ? services.join(", ") : "not known, ask once and keep them"}`,
      taste && `Their taste: ${taste}`,
      ...VERDICTS.map((v) => part(v[0].toUpperCase() + v.slice(1), (f) => f.verdict === v)),
      part("Seen, without a word on it", (f) => f.seen && !f.verdict),
      part("Suggested or started, not known whether seen", (f) => !f.seen && !f.verdict),
    ].filter(Boolean).join("\n");
  }
  return { remember, library, mark, inWords, setFavourites, facts: () => ({ services: [], taste: "", ...facts(), favourites: favourites() }), setServices: (list) => fact("services", list),
    setService: (name, have) => { const rest = (facts().services ?? []).filter((s) => plain(s) !== plain(name)); fact("services", have ? [...rest, name] : rest); },
    setTaste: (text) => fact("taste", text) };
}
