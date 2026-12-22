// The flights plugin (plugins/flights): what a search may be, which date pairs a run asks for, when a search runs and
// ends, when a price is cheap enough to tell — and the server around it with a stand-in price source: runs kept with
// their quotes, one alert per new low, a failed fetch kept as the search's error, pause, edit, delete. The real source
// (fli in Python) is only checked for the errors it gives when Python or fli is missing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { searchOf, combosOf, localAt, latestSlot, nextSlot, isDue, hasEnded, cheapness, median, RETRY_MS, MIN_POINTS } from "../../plugins/flights/lib/plan.js";
import { runScript, answerOf, interpreterOf, commandOf } from "../../plugins/flights/lib/source.js";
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

  const s = { times: ["09:00"], paused: false, endedAt: null, lastOkAt: null, lastTryAt: null, failures: 0 };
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

test("a search that keeps failing is tried at its times, and ever later in between: Google blocking it is not asked every hour", () => {
  const tz = "Europe/Berlin", at = (iso) => Date.parse(iso), tried = "2026-12-22T08:00:00Z";
  const s = { times: ["09:00"], paused: false, endedAt: null, lastOkAt: "2026-12-21T08:00:00Z", lastTryAt: tried };
  for (const [failures, hours] of [[1, 1], [2, 2], [3, 4], [4, 8]]) {
    assert.equal(isDue({ ...s, failures }, at(tried) + hours * RETRY_MS - 60_000, tz), false, `failure ${failures}: not before ${hours} h`);
    assert.equal(isDue({ ...s, failures }, at(tried) + hours * RETRY_MS, tz), true, `failure ${failures}: after ${hours} h`);
  }
  assert.equal(isDue({ ...s, failures: 9 }, at("2026-12-23T07:59:00Z"), tz), false, "days into it: nothing between its times");
  assert.equal(isDue({ ...s, failures: 9 }, at("2026-12-23T08:00:00Z"), tz), true, "but its time counts");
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
  let now = Date.parse("2026-12-21T08:30:00Z"), price = 300, fail = null, none = false, missing = null, testConnection = null;
  const setupError = (m) => Object.assign(new Error(m), { setup: true });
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
    testConnection: (fn) => { testConnection = fn; },
  }, {
    now: () => now,
    checkSource: async ({ python }) => {
      if (missing) throw setupError(missing);
      return { source: "fli 0.11.1", python: `3.12.10 (${python})` };
    },
    fetchQuotes: async ({ search, combos, currency, country }) => {
      asked.push({ combos, currency, country, nonstop: search.nonstop });
      if (fail) throw setupError(fail);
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
  assert.deepEqual([send("overview").health.ok, send("overview").health.setup], [false, true], "Python missing is the setup's to fix");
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

  // Python or fli missing: the station's check and Settings' Test connection say so, and the station knows what to show.
  assert.deepEqual(await send("check"), { checkedAt: new Date(now).toISOString(), ok: true, detail: "fli 0.11.1 on Python 3.12.10 (python)", setup: false });
  missing = 'fli is not installed in "python" (Python 3.12.10). Run python -m pip install flights';
  assert.deepEqual(await testConnection(), { ok: false, detail: missing });
  assert.deepEqual(send("overview").health, { checkedAt: new Date(now).toISOString(), ok: false, detail: missing, setup: true });
  assert.deepEqual(send("overview").requires, { python: "3.10", fli: "0.11", command: "python", fromSetting: true });
  missing = null;
  assert.deepEqual(await testConnection(), { ok: true, detail: "fli 0.11.1 on Python 3.12.10 (python)" });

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

// The server with a stand-in source: prices per return date (null: that pair fails), or an error for the whole fetch.
async function rig(name) {
  for (const t of ["flights_searches", "flights_runs", "flights_quotes"]) db.exec(`DROP TABLE IF EXISTS ${t}`);
  db.prepare("DELETE FROM plugin_migrations WHERE plugin = ?").run(name);
  const handlers = new Map(), tasks = new Map(), r = { now: Date.parse("2026-12-21T08:30:00Z"), prices: {}, fail: null, told: [], asked: 0 };
  await activate({
    migrate: (v, sql) => migrate(name, v, sql), db: async () => db, import: kepler,
    identity: { timezone: () => "Europe/Berlin", locale: () => "en-GB" },
    settings: () => ({ python: "python", currency: "EUR", country: "DE" }),
    task: (t) => tasks.set(t.name, t), orbit: { on: (k, fn) => handlers.set(k, fn), broadcast: async () => {} },
    notify: async (n) => { r.told.push(n.text); }, log: { info() {}, warn() {}, error() {} }, testConnection() {},
  }, {
    now: () => r.now, checkSource: async () => ({ source: "fli", python: "3.12" }),
    fetchQuotes: async ({ combos }) => {
      r.asked++;
      if (r.fail) throw r.fail;
      return { source: "fli", ignored: [], results: combos.map((c) => (r.prices[c.ret] === null ? { ...c, ok: false, error: "blocked" } : { ...c, ok: true, price: r.prices[c.ret], currency: "EUR" })) };
    },
  });
  r.send = (k, d) => handlers.get(k)(d);
  r.settle = async () => { for (let i = 0; i < 30; i++) await new Promise((ok) => setImmediate(ok)); };
  r.later = async (ms) => { r.now += ms; await tasks.get("watch").run(); await r.settle(); };
  // One run a day: the best pair's price (null: that pair fails), the other date's at 400.
  r.days = async (...best) => { for (const p of best) { r.prices = { "2027-05-29": p, "2027-05-30": 400 }; await r.later(86_400_000); } };
  r.start = async (p) => { r.prices = { "2027-05-29": p, "2027-05-30": 400 }; const { id } = r.send("save", { search: { ...PALMA, returnDates: ["2027-05-29", "2027-05-30"] } }); await r.settle(); return id; };
  return r;
}

test("runs that missed the cheapest date lift no usual price: a normal price after them is no deal", async () => {
  const r = await rig("flights-partial"), id = await r.start(300);
  await r.days(300, 300, 300, 300, 300, 300);
  await r.days(...Array(8).fill(null)); // Google cut the cheap date off: 400 was the best those days
  await r.days(300);
  assert.deepEqual(r.told, [], "300 is its usual price");
  const d = r.send("detail", { id });
  assert.deepEqual([d.runs.length, d.runs.filter((x) => x.usual).length], [16, 8], "the station counts the same runs");
  await r.days(250);
  assert.equal(r.told.length, 1);
  assert.match(r.told[0], /for €250, 17% under its usual €300/);
});

test("a deal once over, the next one is told though it is no new low; a run that missed the cheap date ends none", async () => {
  const r = await rig("flights-rearm");
  await r.start(300);
  await r.days(300, 300, 300, 300, 300, 300, 250);
  assert.equal(r.told.length, 1);
  await r.days(256, 255, null, 255);
  assert.equal(r.told.length, 1, "still the same deal: a little up and down, one run without the cheap date");
  await r.days(298, 255);
  assert.equal(r.told.length, 2, "back at its usual, then cheap again");
  assert.match(r.told[1], /for €255/);
});

test("fetches that fail are counted across its times and forgotten with a good one; a missing Python is asked hourly", async () => {
  const r = await rig("flights-backoff");
  await r.start(300);
  const search = () => r.send("overview").searches[0], hour = RETRY_MS;
  r.fail = new Error("the price fetch failed (exit 1)");
  await r.later(86_400_000);
  assert.deepEqual([r.asked, search().failures], [2, 1]);
  await r.later(hour);
  await r.later(hour);
  assert.deepEqual([r.asked, search().failures], [3, 2], "the second retry waits two hours");
  await r.later(hour);
  assert.deepEqual([r.asked, search().failures], [4, 3]);
  r.fail = null;
  await r.later(4 * hour);
  assert.deepEqual([r.asked, search().failures], [5, 0]);
  r.fail = Object.assign(new Error("Python was not found"), { setup: true });
  await r.later(86_400_000);
  for (let i = 0; i < 3; i++) await r.later(hour);
  assert.deepEqual([r.asked, search().failures], [9, 0], "nothing reached Google: tried again every hour");
});

test("the source: the interpreter it starts, and a missing Python or fli as an error that says what to do", async () => {
  assert.equal(interpreterOf("", "win32"), "python");
  assert.equal(interpreterOf(undefined, "linux"), "python3");
  assert.equal(interpreterOf("  C:/tools/fli/Scripts/python.exe ", "win32"), "C:/tools/fli/Scripts/python.exe", "the setting as given");
  assert.equal(commandOf("C:/Program Files/Python312/python.exe"), '"C:/Program Files/Python312/python.exe"');

  // A setup problem carries setup: true (the station shows its install steps) and says what fixes it.
  const setup = (re) => (e) => e.setup === true && re.test(e.message);
  await assert.rejects(runScript({ python: "kepler-no-such-python", timeoutMs: 10_000 }),
    setup(/^Python was not found: "kepler-no-such-python" is no program on this computer's PATH\. Flights needs Python 3\.10 or newer with fli installed: install Python, run kepler-no-such-python -m pip install flights, or give/));
  const py39 = "C:/Program Files/Python39/python.exe";
  const answer = (stdout, code, stderr = "") => () => answerOf({ code, stdout, stderr }, py39);
  assert.throws(answer('{"error": "python-too-old", "python": "3.9.13"}', 4), setup(/^"C:\/Program Files\/Python39\/python\.exe" is Python 3\.9\.13\. Flights needs Python 3\.10 or newer/));
  assert.throws(answer('{"error": "fli-missing", "python": "3.12.10", "detail": "No module named \'fli\'"}', 2),
    setup(/^fli is not installed in ".*" \(Python 3\.12\.10\)\. Run "C:\/Program Files\/Python39\/python\.exe" -m pip install flights — not with --user/));
  assert.throws(answer('{"error": "fli-too-old", "fli": "0.9.2", "python": "3.12.10"}', 5), setup(/^fli 0\.9\.2 in ".*" is too old: Flights needs fli 0\.11 or newer\. Run ".*" -m pip install -U flights/));
  assert.throws(answer("", 1, '  File "fli_fetch.py", line 52\n    emit(sys.stdout, {"error": f"x"})\nSyntaxError: invalid syntax\n'), setup(/is too old a Python to run Flights' script/));
  assert.throws(answer("", 9009, "Python was not found; run without arguments to install from the Microsoft Store, or disable this shortcut from Settings > Manage App Execution Aliases.\n"),
    setup(/is only Windows' placeholder for the Microsoft Store, not an installed Python/));
  assert.throws(answer("", 1, "Traceback (most recent call last):\n  ...\nRuntimeError: boom\n"), (e) => !e.setup && /failed \(exit 1\): .*RuntimeError: boom/.test(e.message), "a crash is no setup problem");
  assert.throws(() => answerOf({ code: 3, stdout: '{"error": "unreadable search: KeyError: \'XXX\'"}', stderr: "" }, "python"), /refused: unreadable search/);
  assert.deepEqual(answerOf({ code: 0, stdout: 'noise\n{"fli": "0.11.1", "python": "3.12.10"}\n', stderr: "" }, "python"), { fli: "0.11.1", python: "3.12.10" });
});
