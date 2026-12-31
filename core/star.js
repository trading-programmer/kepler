// One polite question: whether the owner gives Kepler a star on GitHub. It comes once, two days after the setup at the
// earliest, when a session has just finished and nothing needs them (vscode-extension/media/orbit.js), and never again,
// whatever they answer. A star is given by their click alone, with the login GitHub's own program (gh) keeps on this
// computer, and the card names that login; without one it has a link to the page instead. Who has given one is not asked.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { getConfig } from "./config.js";
import { getMeta, setMeta } from "./db.js";
import { updateState } from "./updates.js";

const REPO = "trading-programmer/kepler", ASKED = "star:asked", AFTER_MS = 2 * 86_400_000;
export const HELD_MS = 600_000; // as long a page may wait with the card for a good moment

// GitHub's program: { ok, out, gone }, gone: GitHub answered 404. Without GH_TOKEN and GITHUB_TOKEN: they may belong to a
// company's GitHub.
const gh = (...args) => new Promise((resolve) => {
  const { GH_TOKEN, GITHUB_TOKEN, ...env } = process.env;
  execFile("gh", ["api", "--hostname", "github.com", ...args], { env, timeout: 15_000, windowsHide: true },
    (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout).trim(), gone: /HTTP 404/.test(stderr) }));
});
const STARRED = `user/starred/${REPO}`;

let card = null; // the card that is out: { ticket, until }. Its ticket is what a click brings back, once.

// ci: a build server's Kepler is nobody's. Not before the owner has heard that it looks for new versions: one card at a time.
export function starDue({ now = Date.now(), cfg = getConfig(), ci = !!process.env.CI } = {}) {
  const since = Date.parse(cfg.setup?.completedAt ?? "");
  return !ci && now - since >= AFTER_MS && !getMeta(ASKED) && !(card && now < card.until) && !updateState({ cfg }).tell;
}

// A page has a good moment → { show, ticket, login }. login: whose star one click gives; null: the card has the link. A
// login with an underscore is one a company manages (no other may have one), which can star nothing outside of it.
export async function askForStar({ run = gh, ...when } = {}) {
  if (!starDue(when)) return { show: false };
  const now = when.now ?? Date.now(), ticket = randomUUID();
  card = { ticket, until: now + HELD_MS };
  const has = await run(STARRED);
  if (has.ok) { card = null; setMeta(ASKED, new Date(now).toISOString()); return { show: false }; }
  const who = has.gone ? await run("user", "--jq", ".login") : null;
  return { show: true, ticket, login: who?.ok && /^[\w-]+$/.test(who.out) && !who.out.includes("_") ? who.out : null };
}

// The card is seen: that was the one time.
export function starShown(ticket, now = Date.now()) {
  if (!card || card.ticket !== ticket) return { ok: false };
  setMeta(ASKED, new Date(now).toISOString());
  return { ok: true };
}

// The click, or the no: either way the ticket is used up, and without one no star is given. Looked at afterwards: a login
// without the right to give stars says nothing useful.
export async function answerStar(ticket, give, { run = gh } = {}) {
  if (!card || card.ticket !== ticket) return { given: false };
  card = null;
  if (!give) return { given: false };
  await run("--method", "PUT", STARRED);
  return { given: (await run(STARRED)).ok };
}
