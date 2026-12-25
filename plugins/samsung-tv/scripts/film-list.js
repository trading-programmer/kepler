// Builds lib/known-films.json or lib/known-series.json, what the Films page offers to tick:
// node plugins/samsung-tv/scripts/film-list.js films (or series)
// Those with an article in many Wikipedias or a large box office (Wikidata, CC0), ranked by both; per film its titles, year,
// genres, series and where its poster is found. No picture is kept in the repository. Films take a minute or two, series ten.
import fs from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const WHAT = process.argv[2];
const SERIES = WHAT === "series", OUT = new URL(`../lib/known-${WHAT}.json`, import.meta.url), KEEP = SERIES ? 600 : 1500;
const HEADERS = { "User-Agent": "film-list/1.0 (builds a list of well-known films)" };
// The kinds in Wikidata and the articles each needs: film, animated film, animated feature film, anime film; television
// series, miniseries, animated series, animated television series, anime television series.
const KINDS = SERIES ? { Q5398426: 25, Q1259759: 22, Q581714: 25, Q117467246: 25, Q63952888: 30 } : { Q11424: 38, Q202866: 30, Q29168811: 30, Q20650540: 30 };
const BIG = 100_000_000; // a box office that counts as well known, with 20 articles
const LANGS = ["en", "de"]; // those the assistant speaks (core/identity.js)
// What a film is called in the filter, by words in its genres' names; the first few that fit.
const GENRES = [["Superhero", /superhero/], ["Science fiction", /science fiction|cyberpunk|dystopia|time travel|alien/], ["Fantasy", /fantasy|fairy/], ["Animation", /animat|anime/], ["Spy", /spy|espionage/],
  ["War", /\bwar\b|military|anti-war/], ["Western", /western/], ["Horror", /horror|slasher|zombie|vampire|monster/], ["Crime", /crime|gangster|heist|mafia|detective|noir|police/], ["Thriller", /thriller|mystery/],
  ["Action", /action|martial arts|hitman/], ["Adventure", /adventure|swashbuckler/], ["Romance", /romance|romantic|love/], ["Comedy", /comedy|parody|satire/], ["Music", /musical|music/], ["Family", /family|children|christmas/], ["History", /histor|biograph|epic/], ["Drama", /drama/]];

async function json(url, options = {}) {
  for (let i = 0; ; i++) {
    const r = await fetch(url, { ...options, headers: { ...HEADERS, ...options.headers }, signal: AbortSignal.timeout(25_000) }).catch((e) => ({ ok: false, status: e.name === "TimeoutError" ? 503 : 0, headers: new Headers() }));
    if (r.ok) { const body = await r.json(); if (body.error) throw new Error(`${new URL(url).host}: ${body.error.info}`); return body; }
    if (i === 8 || ![429, 500, 502, 503].includes(r.status)) throw new Error(`${r.status} from ${new URL(url).host}`);
    await sleep(Math.min(90, Number(r.headers.get("retry-after")) || 5 * (i + 1)) * 1000);
  }
}
const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));
// Rows of a query to Wikidata, two at a time: quick enough, and no burden.
async function ask(query) {
  const { results } = await json("https://query.wikidata.org/sparql", { method: "POST", body: new URLSearchParams({ query }), headers: { Accept: "application/sparql-results+json" } });
  return results.bindings.map((b) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.value.replace("http://www.wikidata.org/entity/", "")])));
}
async function each(list, fn) { const todo = [...list], out = []; await Promise.all([1, 2].map(async () => { for (let x; (x = todo.shift());) out.push(...await fn(x)); })); return out; }

async function build() {
  if (!["films", "series"].includes(WHAT)) throw new Error("say which: films or series");
  const links = new Map((await each([
    ...Object.entries(KINDS).map(([kind, least]) => `SELECT ?f ?n WHERE { hint:Query hint:optimizer "None". ?f wdt:P31 wd:${kind} . ?f wikibase:sitelinks ?n . FILTER(?n >= ${least}) }`),
    `SELECT DISTINCT ?f ?n WHERE { hint:Query hint:optimizer "None". ?f wdt:P2142 ?b . FILTER(?b >= ${BIG}) ?f wdt:P31 ?k . VALUES ?k { ${Object.keys(KINDS).map((k) => `wd:${k}`).join(" ")} } ?f wikibase:sitelinks ?n . FILTER(?n >= 20) }`,
  ], ask)).map((r) => [r.f, Number(r.n)]));
  console.log(`${links.size} ${WHAT}`);

  const parts = chunks([...links.keys()], 400), these = (c) => `VALUES ?f { ${c.map((id) => `wd:${id}`).join(" ")} }`;
  // One thing per query: together they multiply and run out of time.
  const facts = new Map([...links.keys()].map((f) => [f, { f, genres: "" }]));
  for (const what of [
    `(MIN(YEAR(?d)) AS ?year) WHERE { # ?f ${SERIES ? "wdt:P580|wdt:P577|wdt:P1191" : "wdt:P577"} ?d }`, "(MAX(?b) AS ?box) WHERE { # ?f wdt:P2142 ?b }", "(MIN(?i) AS ?imdb) WHERE { # ?f wdt:P345 ?i }",
    '(GROUP_CONCAT(DISTINCT ?g; separator="|") AS ?genres) WHERE { # ?f wdt:P136/rdfs:label ?g FILTER(LANG(?g) = "en") }',
    '(GROUP_CONCAT(DISTINCT ?s; separator="|") AS ?series) WHERE { # ?f wdt:P179/rdfs:label ?s FILTER(LANG(?s) = "en") }',
    "(SAMPLE(?a) AS ?page) WHERE { # ?art schema:about ?f ; schema:isPartOf <https://en.wikipedia.org/> ; schema:name ?a }",
  ]) for (const r of await each(parts, (c) => ask(`SELECT ?f ${what.replace("#", these(c))} GROUP BY ?f`))) Object.assign(facts.get(r.f), r);
  console.log("facts read");
  const labels = new Map();
  for (const r of await each(parts, (c) => ask(`SELECT ?f (LANG(?l) AS ?lang) ?l WHERE { ${these(c)} ?f rdfs:label ?l FILTER(LANG(?l) IN (${[...LANGS, "mul"].map((l) => `"${l}"`).join(", ")})) }`))) labels.set(r.f, { ...labels.get(r.f), [r.lang]: r.l });

  // "mul" is the title where it is the same in every language.
  const label = (id, lang) => labels.get(id)?.[lang] ?? labels.get(id)?.mul ?? "";
  const plainTitle = (t) => t.replace(/\s*\((\d{4} )?(film|tv|television)( series)?\)$/i, "");
  const whole = [...facts.values()].filter((r) => r.year && r.page && label(r.f, "en"));
  const posters = new Map(), weight = new Map();
  const score = (r) => links.get(r.f) + 25 * Math.max(0, Math.log10(Number(r.box ?? 0) / 5e7)) + (weight.get(r.f) ?? 0) / 2;
  // Wikipedia has the title card of a series, not its poster: TVmaze has that, and how much it is looked at (0 to 100).
  if (SERIES) {
    console.log(`${whole.length} to look up at TVmaze`);
    for (const r of whole) {
      const show = r.imdb ? await json(`https://api.tvmaze.com/lookup/shows?imdb=${r.imdb}`).catch((e) => { if (!e.message.startsWith("404")) throw e; }) : null;
      if (show) { weight.set(r.f, show.weight); posters.set(r.page, show.image?.medium ?? null); }
      await sleep(500);
    }
  }
  const best = whole.sort((a, b) => score(b) - score(a)).slice(0, KEEP);
  console.log(`${best.length} picked`);
  if (!SERIES) for (const c of chunks(best, 50)) {
    const r = await json(`https://en.wikipedia.org/w/api.php?${new URLSearchParams({ format: "json", formatversion: "2", action: "query", prop: "pageimages", piprop: "thumbnail", pithumbsize: "250", pilimit: "50", pilicense: "any", titles: c.map((x) => x.page).join("|") })}`);
    for (const p of r.query.pages) posters.set(p.title, p.thumbnail?.source.split("?")[0] ?? null);
    await sleep(2000);
  }
  const list = best.map((r) => {
    const en = plainTitle(label(r.f, "en")), words = r.genres.toLowerCase();
    return { id: r.f, title: en, titles: Object.fromEntries(LANGS.slice(1).map((x) => [x, plainTitle(label(r.f, x))]).filter(([, t]) => t && t !== en)), year: Number(r.year),
      genres: GENRES.filter(([, x]) => x.test(words)).map(([g]) => g).slice(0, 4), series: r.series?.split("|").filter((x) => !/^BBC|^list of|^Disney|^Walt Disney|feature films?$|greatest/i.test(x)).map((x) => x.replace(/\s*(\(?film (series|trilogy)\)?|in film)$/i, "")).join(", ") || null, poster: posters.get(r.page) ?? null };
  });
  fs.writeFileSync(OUT, `[\n${list.map((f) => JSON.stringify(f)).join(",\n")}\n]\n`);
  console.log(`${list.length} kept, ${list.filter((f) => f.poster).length} with a poster`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) await build();
