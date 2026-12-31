// The one question for a star on GitHub (core/star.js): two days after the setup, once, not to who has given one, and a star
// only by a click on the card that was shown. GitHub's program is a stand-in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { HELD_MS, answerStar, askForStar, starDue, starShown } from "../../core/star.js";
import { deleteMeta } from "../../core/db/meta.js";

const DAY = 86_400_000, SETUP = Date.parse("2026-12-29T09:00:00Z"), cfg = { setup: { completedAt: new Date(SETUP).toISOString() }, updates: { check: true } };
const at = (days, over = {}) => ({ now: SETUP + days * DAY, cfg, ci: false, ...over });
// GitHub as gh sees it: whether the login has the star, its name, whether it may give one; what was asked of it.
function github({ star = false, login = "alex-doe", may = true, signedIn = true } = {}) {
  const asked = [];
  const run = async (...args) => {
    asked.push(args.join(" "));
    if (!signedIn) return { ok: false, out: "", gone: false };
    if (args[0] === "user") return { ok: true, out: login, gone: false };
    if (args[0] === "--method") { if (may) star = true; return { ok: may, out: "", gone: !may }; }
    return { ok: star, out: "", gone: !star };
  };
  return { run, asked, has: () => star };
}
let days = 3;
// Each test a Kepler that has not asked: the card of the one before has run out by then.
const fresh = () => { deleteMeta("star:asked"); days += 1; return at(days); };

test("due two days after the setup, not before it, not on a build server, not beside the word on new versions", () => {
  assert.deepEqual([starDue(at(1.9)), starDue(at(2)), starDue(at(400))], [false, true, true]);
  assert.deepEqual([starDue(at(5, { cfg: {} })), starDue(at(5, { ci: true })), starDue(at(5, { cfg: { setup: cfg.setup } }))], [false, false, false]);
});

test("asked once it is seen; before it is due GitHub is not looked at, and the look only reads", async () => {
  const gh = github(), when = fresh();
  assert.deepEqual(await askForStar({ ...at(1), run: gh.run }), { show: false });
  assert.deepEqual(gh.asked, []);
  const card = await askForStar({ ...when, run: gh.run });
  assert.deepEqual([card.show, card.login, gh.asked], [true, "alex-doe", ["user/starred/trading-programmer/kepler", "user --jq .login"]]);
  assert.deepEqual([starShown("another"), starShown(card.ticket, when.now)], [{ ok: false }, { ok: true }]);
  assert.equal(starDue(at(400)), false);
});

test("two pages at the same moment: one has the card; a page that went without showing it leaves it for later", async () => {
  const gh = github(), when = fresh();
  const both = await Promise.all([askForStar({ ...when, run: gh.run }), askForStar({ ...when, run: gh.run })]);
  assert.deepEqual(both.map((r) => r.show), [true, false]);
  assert.deepEqual([starDue(when), starDue({ ...when, now: when.now + HELD_MS })], [false, true]);
});

test("who has given one is never asked; without a login, or with one a company manages, the card has the link", async () => {
  assert.equal((await askForStar({ ...fresh(), run: github({ star: true }).run })).show, false);
  assert.equal(starDue(at(400)), false);
  for (const gh of [github({ signedIn: false }), github({ login: "alex_acme" })]) {
    const card = await askForStar({ ...fresh(), run: gh.run });
    assert.deepEqual([card.show, card.login], [true, null]);
  }
});

test("a star only by the card's ticket, once; a no uses it up", async () => {
  const gh = github(), first = await askForStar({ ...fresh(), run: gh.run });
  for (const ticket of ["", undefined, "guessed"]) assert.deepEqual(await answerStar(ticket, true, gh), { given: false });
  assert.deepEqual(await answerStar(first.ticket, false, gh), { given: false });
  assert.deepEqual([await answerStar(first.ticket, true, gh), gh.has()], [{ given: false }, false], "after the no");
  const second = await askForStar({ ...fresh(), run: gh.run });
  assert.deepEqual([await answerStar(second.ticket, true, gh), gh.has()], [{ given: true }, true]);
  const refused = github({ may: false }), third = await askForStar({ ...fresh(), run: refused.run });
  assert.deepEqual(await answerStar(third.ticket, true, refused), { given: false }, "a login that may not");
});
