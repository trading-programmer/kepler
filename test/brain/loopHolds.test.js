// Brain modules that held the event loop in a native call (core/loopWatch.js, 2026-11-13): the session miner read up to
// 4 MB of a transcript with readSync, the note evaluator asked git with execFileSync, up to six times per repo — on a
// paging laptop each was seconds of a frozen Kepler.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { readGrowth } from "../../brain/modules/sessionMiner/index.js";
import { mainlineOf } from "../../brain/modules/memorySync/evaluator.js";
import { readMemoryDir } from "../../brain/modules/memorySync/scanner.js";

test("the session miner reads a transcript's growth aside: from the watermark, without the cut line", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "miner-read-"));
  const full = path.join(dir, "s.jsonl");
  const first = '{"n":1}\n{"n":2}\n';
  fs.writeFileSync(full, `${first}{"n":3}\n{"n":4}\n`);
  t.mock.method(fs, "readSync", () => { throw new Error("read synchronously"); });
  const size = fs.statSync(full).size;
  assert.equal(await readGrowth({ full, prevSize: first.length, size }), '{"n":3}\n{"n":4}\n');
  assert.equal(await readGrowth({ full, prevSize: first.length + 3, size }), '{"n":4}\n', "a watermark inside a line drops that line");
  assert.equal(await readGrowth({ full, prevSize: 0, size }), `${first}{"n":3}\n{"n":4}\n`);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the note evaluator asks a repo's git without holding the event loop", async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "eval-git-"));
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
  git("init", "-q");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "one");
  let ticks = 0;
  const timer = setInterval(() => ticks++, 1);
  const mainline = await mainlineOf(repo);
  clearInterval(timer);
  assert.equal(mainline, "HEAD", "no remote: the repo is its own history");
  assert.ok(ticks > 0, "the loop ran while git answered");
  fs.rmSync(repo, { recursive: true, force: true });
});

test("the memory sync reads its notes aside", async (t) => {
  // 2026-11-17: its readFileSync of every note held the loop 3.1–3.3 s a sync on the paging work PC.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "notes-read-"));
  fs.writeFileSync(path.join(dir, "a.md"), "---\nname: A note\ntype: project\n---\nThe proxy listens on 8080.\n");
  fs.writeFileSync(path.join(dir, "MEMORY.md"), "- [A note](a.md)\n");
  t.mock.method(fs, "readFileSync", () => { throw new Error("read synchronously"); });
  t.mock.method(fs, "readdirSync", () => { throw new Error("listed synchronously"); });
  const [note, ...more] = await readMemoryDir(dir, "work");
  assert.deepEqual(more, [], "the index is no note");
  assert.deepEqual([note.name, note.type, note.content, note.sourceScope], ["A note", "project", "The proxy listens on 8080.", "work"]);
  t.mock.restoreAll();
  fs.rmSync(dir, { recursive: true, force: true });
});
