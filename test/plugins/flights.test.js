// The flights plugin (plugins/flights): what a search may be, which date pairs a run asks for, when a search runs and
// ends, when a price is cheap enough to tell — and the server around it with a stand-in price source: runs kept with
// their quotes, one alert per new low, a failed fetch kept as the search's error, pause, edit, delete. The real source
// (fli in Python) is only checked for the errors it gives when Python or fli is missing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { searchOf, combosOf, localAt, latestSlot, nextSlot, isDue, hasEnded, cheapness, median, RETRY_MS, MIN_POINTS } from "../../plugins/flights/lib/plan.js";
import { runScript, answerOf } from "../../plugins/flights/lib/source.js";
import activate from "../../plugins/flights/server.js";
import db from "../../core/db.js";
import { migrate } from "../../core/pluginDb.js";

const kepler = (rel) => import(new URL(`../../${rel}`, import.meta.url));
const TODAY = "2026-12-21";
const PALMA = { origin: "cgn", destination: "PMI", roundTrip: true, outboundDates: ["2027-05-22"], returnDates: ["2027-05-30"], adults: 1, nonstop: true, carryOn: true, times: ["09:00"], alert: true, alertPercent: 15 };

test("a search: what it needs, and what it is told when something is wrong", () => {
  const s = searchOf(PALMA, TODAY);
  assert.deepEqual(s, { ...PALMA, origin: "CGN" });
  assert.deepEqual(searchOf({ ...PALMA, alert: undefined, carryOn: undefined, adults: undefined, alertPercent: undefined }, TODAY).carryOn, true, "carry-on on unless switched off");
  assert.deepEqual(searchOf({ ...PALMA, roundTrip: false }, TODAY).returnDates, [], "a one-way keeps no return dates");
  assert.deepEqual(searchOf({ ...PALMA, outboundDates: ["2027-05-23", "2027-05-22", "2027-05-22"], times: ["18:00", "07:30"] }, TODAY), { ...PALMA, origin: "CGN", outboundDates: ["2027-05-22", "2027-05-23"], times: ["07:30", "18:00"] });

  assert.throws(() => searchOf({ ...PALMA, origin: "Köln" }, TODAY), /three-letter IATA code/);
  assert.throws(() => searchOf({ ...PALMA, destination: "CGN" }, TODAY), /same airport/);
  assert.throws(() => searchOf({ ...PALMA, outboundDates: [] }, TODAY), /at least one outbound date/);
  assert.throws(() => searchOf({ ...PALMA, outboundDates: ["2026-02-30"] }, TODAY), /not a date/);
  assert.throws(() => searchOf({ ...PALMA, outboundDates: ["2026-12-01"] }, TODAY), /Every outbound date has passed/);
  assert.throws(() => searchOf({ ...PALMA, returnDates: [] }, TODAY), /needs at least one return date/);
  assert.throws(() => searchOf({ ...PALMA, returnDates: ["2027-05-01"] }, TODAY), /No return date is on or after/);
  assert.throws(() => searchOf({ ...PALMA, times: ["25:00"] }, TODAY), /not a time of day/);
  assert.throws(() => searchOf({ ...PALMA, times: [] }, TODAY), /at least one time/);
  assert.throws(() => searchOf({ ...PALMA, adults: 10 }, TODAY), /Passengers must be a whole number from 1 to 9/);
  const many = Array.from({ length: 6 }, (_, i) => `2027-05-${String(20 + i).padStart(2, "0")}`);
  assert.throws(() => searchOf({ ...PALMA, outboundDates: many, returnDates: many.map((d) => d.replace("-05-", "-06-")) }, TODAY), /36 date combinations: at most 30/);
});

test("a run's date pairs: every outbound still ahead with every return on or after it", () => {
  const s = { roundTrip: true, outboundDates: ["2026-12-20", "2027-05-22", "2027-05-29"], returnDates: ["2027-05-28", "2027-05-30"] };
  assert.deepEqual(combosOf(s, TODAY), [{ out: "2027-05-22", ret: "2027-05-28" }, { out: "2027-05-22", ret: "2027-05-30" }, { out: "2027-05-29", ret: "2027-05-30" }]);
  assert.deepEqual(combosOf({ ...s, roundTrip: false }, TODAY), [{ out: "2027-05-22", ret: null }, { out: "2027-05-29", ret: null }]);
  assert.equal(hasEnded(s, "2027-05-29"), false);
  assert.equal(hasEnded(s, "2027-05-30"), true);
});

test("when a search runs: its times in the owner's zone, again after a failed try only an hour later", () => {
  const tz = "Europe/Berlin", at = (iso) => Date.parse(iso);
  assert.deepEqual(localAt(at("2026-12-21T08:30:00Z"), tz), { date: "2026-12-21", time: "09:30", stamp: "2026-12-21 09:30" });
  assert.equal(latestSlot(["09:00", "18:00"], at("2026-12-21T07:30:00Z"), tz), "2026-12-20 18:00", "before the first: yesterday's last");
  assert.equal(latestSlot(["09:00", "18:00"], at("2026-12-21T12:00:00Z"), tz), "2026-12-21 09:00");
  assert.equal(nextSlot(["09:00", "18:00"], at("2026-12-21T12:00:00Z"), tz), "2026-12-21 18:00");
  assert.equal(nextSlot(["09:00", "18:00"], at("2026-12-21T18:00:00Z"), tz), "2026-12-22 09:00");

  const s = { times: ["09:00"], paused: false, endedAt: null, lastOkAt: null, lastTryAt: null };
  assert.equal(isDue(s, at("2026-12-21T12:00:00Z"), tz), true, "a new search runs at once");
  const ran = { ...s, lastOkAt: "2026-12-21T11:00:00Z", lastTryAt: "2026-12-21T11:00:00Z" };
  assert.equal(isDue(ran, at("2026-12-21T20:00:00Z"), tz), false, "fetched since its time");
  assert.equal(isDue(ran, at("2026-12-22T07:59:00Z"), tz), false);
  assert.equal(isDue(ran, at("2026-12-22T08:00:00Z"), tz), true, "its next time");
  const failed = { ...ran, lastTryAt: "2026-12-22T08:00:00Z" };
  assert.equal(isDue(failed, at("2026-12-22T08:30:00Z"), tz), false, "a failed try waits");
  assert.equal(isDue(failed, at("2026-12-22T08:00:00Z") + RETRY_MS, tz), true, "and is tried again an hour later");
  assert.equal(isDue({ ...s, paused: true }, at("2026-12-21T12:00:00Z"), tz), false);
  assert.equal(isDue({ ...s, endedAt: "2027-05-23T00:00:00Z" }, at("2026-12-21T12:00:00Z"), tz), false);
});

test("cheap: its own history first, then a set percent under the median, once per new low", () => {
  const prior = [300, 310, 290, 305, 300, 295, 300];
  assert.equal(median(prior), 300);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(cheapness({ price: 100, prior: prior.slice(0, MIN_POINTS - 1), percent: 15, alertedPrice: null }).alert, false, "too little history");
  assert.deepEqual(cheapness({ price: 255, prior, percent: 15, alertedPrice: null }), { alert: true, median: 300, below: 15 });
  assert.equal(cheapness({ price: 256, prior, percent: 15, alertedPrice: null }).alert, false);
  assert.equal(cheapness({ price: 250, prior, percent: 15, alertedPrice: 250 }).alert, false, "the same low again");
  assert.equal(cheapness({ price: 240, prior, percent: 15, alertedPrice: 250 }).alert, true, "a new low");
  assert.equal(cheapness({ price: null, prior, percent: 15, alertedPrice: null }).alert, false, "no flight, no alert");
});

test("the server: runs kept with their quotes, one alert per new low, failures, pause, edit, end, delete", async () => {
  for (const t of ["flights_searches", "flights_runs", "flights_quotes"]) db.exec(`DROP TABLE IF EXISTS ${t}`);
  db.prepare("DELETE FROM plugin_migrations WHERE plugin = ?").run("flights-test");
  const handlers = new Map(), tasks = new Map(), told = [], asked = [];
  let now = Date.parse("2026-12-21T08:30:00Z"), price = 300, fail = null, none = false;
  const leg = (d, t, airline, code) => ({ depart: `${d}T${t}`, arrive: `${d}T18:50`, from: "CGN", to: "PMI", stops: 0, minutes: 140, airline, flights: [code] });
  await activate({
    migrate: (v, sql) => migrate("flights-test", v, sql),
    db: async () => db,
    import: kepler,
    identity: { timezone: () => "Europe/Berlin", locale: () => "en-GB" },
    settings: () => ({ python: "python", currency: "EUR", country: "DE" }),
    task: (t) => tasks.set(t.name, t),
    orbit: { on: (k, fn) => handlers.set(k, fn), broadcast: async () => {} },
    notify: async (n) => { told.push(n); },
    log: { info: () => {}, warn: () => {}, error: () => {} },
  }, {
    now: () => now,
    checkSource: async () => ({ source: "fli 0.11.1", python: "3.12.10" }),
    fetchQuotes: async ({ search, combos, currency, country }) => {
      asked.push({ combos, currency, country, nonstop: search.nonstop });
      if (fail) throw new Error(fail);
      if (none) return { source: "fli 0.11.1", ignored: [], results: combos.map((c) => ({ ...c, ok: true, price: null })) };
      return {
        source: "fli 0.11.1", ignored: ["bags"],
        results: combos.map((c, i) => (i === 1 ? { ...c, ok: false, error: "SearchParseError: no payload" }
          : { ...c, ok: true, price: price + i * 40, currency: "EUR", outbound: leg(c.out, "16:30", "Ryanair", "FR 7208"), inbound: leg(c.ret, "23:00", "Eurowings", "EW 593"), url: "https://www.google.com/travel/flights/booking?tfs=x" })),
      };
    },
  });
  const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
  const watch = async () => { await tasks.get("watch").run(); await settle(); };
  const send = (k, d) => handlers.get(k)(d);

  assert.throws(() => send("save", { search: { ...PALMA, origin: "X" } }), /IATA/);
  const { id } = send("save", { search: { ...PALMA, returnDates: ["2027-05-29", "2027-05-30"] } });
  await settle();
  assert.deepEqual(asked[0], { combos: [{ out: "2027-05-22", ret: "2027-05-29" }, { out: "2027-05-22", ret: "2027-05-30" }], currency: "EUR", country: "DE", nonstop: true }, "a new search runs at once");
  let d = send("detail", { id });
  assert.equal(d.runs.length, 1);
  assert.deepEqual([d.runs[0].bestPrice, d.runs[0].pairs, d.runs[0].failed, d.runs[0].ignored], [300, 2, 1, ["bags"]]);
  assert.match(d.runs[0].error, /1 of 2 date pairs failed: SearchParseError/);
  assert.deepEqual(d.quotes.map((q) => [q.out, q.ret, q.price, q.error]), [["2027-05-22", "2027-05-29", 300, null], ["2027-05-22", "2027-05-30", null, "SearchParseError: no payload"]]);
  assert.equal(d.search.latest.best.outbound.flights[0], "FR 7208");
  assert.equal(d.search.next, "2026-12-22 09:00");

  await watch();
  assert.equal(asked.length, 1, "not again before its next time");

  // Seven days of usual prices, then a deal: told once, not again for the same low, again for a lower one.
  for (const p of [310, 290, 305, 300, 295, 300, 250, 250, 240]) {
    now += 86_400_000;
    price = p;
    await watch();
  }
  assert.equal(send("detail", { id }).runs.length, 10);
  assert.deepEqual(told.map((t) => t.severity), ["high", "high"]);
  assert.equal(told[0].text, "Flight deal: CGN to PMI for €250, 17% under its usual €300 (22 May – 29 May, Ryanair / Eurowings).");
  assert.match(told[1].text, /for €240, 20% under its usual €300/);
  const ov = send("overview");
  assert.equal(ov.minPoints, MIN_POINTS);
  assert.deepEqual([ov.searches[0].latest.price, ov.searches[0].previous, ov.searches[0].alertedPrice], [240, 250, 240]);

  // A fetch that fails: kept as the search's error, no run, tried again an hour later.
  now += 86_400_000;
  fail = "Python was not found (\"python\").";
  await watch();
  assert.equal(send("detail", { id }).runs.length, 10);
  assert.match(send("overview").searches[0].lastError, /Python was not found/);
  assert.equal(send("overview").health.ok, false);
  await watch();
  assert.equal(asked.length, 11, "not again at once");
  now += RETRY_MS;
  fail = null;
  price = 245;
  await watch();
  assert.equal(asked.length, 12);
  assert.equal(send("overview").searches[0].lastError, "1 of 2 date pairs failed: SearchParseError: no payload");
  assert.equal(told.length, 2, "245 is no new low");

  // Paused: not run at its time; Run now runs it anyway.
  send("pause", { id, paused: true });
  now += 86_400_000;
  await watch();
  assert.equal(asked.length, 12);
  send("run", { id });
  await settle();
  assert.equal(asked.length, 13);
  send("pause", { id, paused: false });

  // An edit of what is searched starts the alert's history afresh and runs at once; a schedule edit does not.
  send("save", { id, search: { ...PALMA, returnDates: ["2027-05-29", "2027-05-30"], times: ["09:00", "18:00"] } });
  await settle();
  assert.equal(asked.length, 13, "only its times changed");
  send("save", { id, search: { ...PALMA, nonstop: false } });
  await settle();
  assert.equal(asked.length, 14);
  const fresh = send("overview").searches[0];
  assert.deepEqual([fresh.nonstop, fresh.alertedPrice, fresh.lastError], [false, null, null]);

  // A run that finds no flight at all: that is what the station shows now, not the last price found.
  none = true;
  send("run", { id });
  await settle();
  assert.equal(asked.length, 15);
  const empty = send("overview").searches[0];
  assert.deepEqual([empty.latest.price, empty.latest.best, empty.previous], [null, null, 245]);
  assert.deepEqual(send("detail", { id }).quotes.map((q) => q.price), [null]);
  none = false;

  assert.deepEqual(await send("check"), { checkedAt: new Date(now).toISOString(), ok: true, detail: "fli 0.11.1 on Python 3.12.10" });

  // Past its last outbound date: ended, never fetched again, Run now refused.
  now = Date.parse("2027-05-23T08:30:00Z");
  await watch();
  assert.equal(asked.length, 15);
  assert.ok(send("overview").searches[0].endedAt);
  assert.throws(() => send("run", { id }), /has ended/);

  assert.deepEqual(send("delete", { id }), { deleted: id });
  assert.equal(send("overview").searches.length, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM flights_quotes WHERE search_id = ?").get(id).n, 0);
  assert.throws(() => send("detail", { id }), /gone/);
});

test("the source: a missing Python or fli is an error that says what to do", async () => {
  await assert.rejects(runScript({ python: "kepler-no-such-python", timeoutMs: 10_000 }), /Python was not found \("kepler-no-such-python"\)/);
  assert.throws(() => answerOf({ code: 2, stdout: '{"error": "fli-missing", "detail": "No module named \'fli\'"}\n', stderr: "" }, "py"), /fli is not installed for this Python \("py"\): run py -m pip install flights/);
  assert.throws(() => answerOf({ code: 1, stdout: "", stderr: "Traceback (most recent call last):\n  ...\nRuntimeError: boom\n" }, "python"), /failed \(exit 1\): .*RuntimeError: boom/);
  assert.throws(() => answerOf({ code: 3, stdout: '{"error": "unreadable search: KeyError: \'XXX\'"}', stderr: "" }, "python"), /refused: unreadable search/);
  assert.deepEqual(answerOf({ code: 0, stdout: 'noise\n{"fli": "0.11.1", "python": "3.12.10"}\n', stderr: "" }, "python"), { fli: "0.11.1", python: "3.12.10" });
});
