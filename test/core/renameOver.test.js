// A temp file renamed over the kept one (core/renameOver.js): on Windows a scanner holds a fresh file for a moment
// (EPERM, EBUSY — the earth map's and the bookmarks' tests failed on it about every other run, 2026-12-03..07), so the
// rename is tried again; any other failure throws at once.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renameOver, renameOverAsync } from "../../core/renameOver.js";

const held = (code, times, real) => {
  let n = times;
  return (from, to) => {
    if (n-- > 0) throw Object.assign(new Error(`${code}: operation not permitted, rename '${from}'`), { code });
    return real(from, to);
  };
};

test("a rename a scanner holds for a moment goes through; another failure throws at once", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-rename-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const to = path.join(dir, "kept.json"), real = fs.renameSync;
  fs.writeFileSync(`${to}.tmp`, "1");
  t.mock.method(fs, "renameSync", held("EPERM", 3, real));
  renameOver(`${to}.tmp`, to);
  assert.equal(fs.readFileSync(to, "utf8"), "1");
  t.mock.method(fs, "renameSync", () => { throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" }); });
  assert.throws(() => renameOver(`${to}.tmp`, to), /ENOSPC/);
});

test("the same while awaited, without holding the event loop", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-rename-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const to = path.join(dir, "kept.json"), real = fs.promises.rename;
  fs.writeFileSync(`${to}.tmp`, "2");
  let n = 2;
  t.mock.method(fs.promises, "rename", async (from, dest) => {
    if (n-- > 0) throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
    return real(from, dest);
  });
  await renameOverAsync(`${to}.tmp`, to);
  assert.equal(fs.readFileSync(to, "utf8"), "2");
  t.mock.method(fs.promises, "rename", async () => { throw Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT" }); });
  await assert.rejects(renameOverAsync(`${to}.tmp`, to), /ENOENT/);
});
