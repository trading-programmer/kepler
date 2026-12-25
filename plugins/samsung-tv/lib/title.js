// Opening one film or series in an app. No app here follows a link to a title from the home network, so its own search is
// used, with the remote's keys: from a fresh start, where it is known what each key does. Nobody sees the screen here: an
// app that rebuilds its start page or its keyboard needs a new way. Tried on a TV of 2019, in December 2026.

export const typed = (title) => title.toLowerCase().replaceAll("ß", "ss").normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^a-z0-9]+/g, " ").trim();
const times = (n, key) => Array(n).fill(key);

// Where each letter and the space are; the space: { row, cols it spans, below: the column "down" leads to, whatever one
// it was reached from }. Sideways from a space over the letters is the delete key, so the way from it goes down first.
const WIDE = ["abcdef", "ghijkl", "mnopqr", "stuvwx", "yz1234", "567890"];
const NETFLIX = { rows: WIDE, space: { row: -1, cols: [0, 2], below: 1 } };
const DISNEY = { rows: WIDE, space: { row: -1, cols: [3, 5], below: 4 } };
const PRIME = { rows: ["abcdef", "ghijkl", "mnopqr", "stuvwx", "yzäöüß", "123456", "7890"], space: { row: 7, cols: [0, 0], below: 0 } };

// The keys that type it from the "a" (or from: another place), and then go to the "f", next to the hits.
function typing({ rows, space }, title, [r, c]) {
  const keys = [];
  const go = (row, col) => {
    if (r < 0 && row >= 0) { keys.push("down"); r = 0; c = space.below; }
    const right = times(Math.max(0, col - c), "right");
    keys.push(...times(Math.max(0, c - col), "left"), ...(row < 0 ? right : []), ...times(Math.max(0, r - row), "up"), ...times(Math.max(0, row - r), "down"), ...(row < 0 ? [] : right));
    r = row; c = col;
  };
  for (const ch of typed(title)) {
    if (ch === " ") go(space.row, Math.min(space.cols[1], Math.max(space.cols[0], c)));
    else { const row = rows.findIndex((x) => x.includes(ch)); go(row, rows[row].indexOf(ch)); }
    keys.push("ok");
  }
  go(0, 5);
  return keys;
}

// app: its name; dial: what it is called where the TV says whether it is up; keys(title): the remote's keys from then on
// to the title's page, a number is a wait in ms. playable: "ok" on that page plays it.
const WAYS = [
  // It always asks who watches; "ok" takes the profile marked, the one used last. In the search "down" leads to the "a".
  { app: /^netflix$/i, dial: "Netflix", playable: true, keys: (t) => [10_000, "ok", 7000, "up", "left", "ok", 2000, "down", ...typing(NETFLIX, t, [0, 0]), 2000, "right", 1500, "ok"] },
  // It asks who watches only now and then: where it does not, "ok" opens what is advertised on the start page and "back"
  // leaves it again; after the profile "back" does nothing. That picture moves on by itself, and "left" in it with it, so
  // the menu is entered from the row below. On top of it is the profile, then the search.
  { app: /^disney\+?$/i, dial: "DisneyPlus", playable: true, keys: (t) => [17_000, "ok", 6000, "back", 4000, "down", 2000, "left", 2000, ...times(8, "up"), 1000, "down", 2000, "ok", 4000, ...typing(DISNEY, t, [-1, 4]), 2000, "right", 2000, "ok"] },
  // Up is the first tab, left of it the menu; as in Disney+ its top is the profile, then the search. Next to the keyboard are suggestions of words, the hits below
  // them. Not playable: on a title that costs extra the same key would rent it.
  { app: /^prime video$/i, dial: "AmazonInstantVideo", playable: false, keys: (t) => [13_000, ...times(4, "up"), 2000, "left", 2000, ...times(7, "up"), 1000, "down", 1500, "ok", 4000, ...typing(PRIME, t, [0, 0]), 2000, "right", 2000, "ok", 3000, "down", 2000, "ok"] },
];
export const wayFor = (name) => WAYS.find((w) => w.app.test(name)) ?? null;
