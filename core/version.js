// Kepler's own version (package.json) and the one kind of version range a plugin manifest may name: ">=x.y.z",
// optionally with "<x.y.z" after it (">=0.2.0 <0.3.0").

import fs from "fs";

export const KEPLER_VERSION = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf-8")).version;

const parse = (v) => {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(v).trim());
  if (!m) throw new Error(`Not a version: ${v}`);
  return m.slice(1).map(Number);
};

const compare = (a, b) => {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
};

export const isNewer = (a, b) => compare(parse(a), parse(b)) > 0;

export function satisfies(version, range) {
  const v = parse(version);
  for (const part of String(range).trim().split(/\s+/)) {
    const m = /^(>=|<=|>|<|=)?(.+)$/.exec(part);
    const c = compare(v, parse(m[2]));
    const ok = { ">=": c >= 0, "<=": c <= 0, ">": c > 0, "<": c < 0, "=": c === 0, undefined: c === 0 }[m[1]];
    if (!ok) return false;
  }
  return true;
}
