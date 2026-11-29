// The memory Windows keeps for Kepler (assistant/memoryReserve.js): the setting as a hard minimum working set — set at the
// start and when it changes, tried again when it failed (its reason said once), the PowerShell it runs asked for the
// right sizes and flags. Windows itself is a fake here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { reserveMemory, memoryReserveTick, resetMemoryReserve, DEFAULT_RESERVE_MB } from "../../assistant/memoryReserve.js";
import fs from "node:fs";

const MB = 1024 * 1024;
const logger = () => { const lines = []; return { lines, log: (m) => lines.push(["log", m]), warn: (m) => lines.push(["warn", m]) }; };

test("set at the start, again only when the setting changes; one that failed is tried again, its reason said once", async () => {
  resetMemoryReserve();
  const asked = [], log = logger();
  let fail = null;
  const apply = async (mb) => { asked.push(mb); if (fail) throw new Error(fail); return { minMb: mb, hard: mb > 0 }; };
  await memoryReserveTick({ desired: 512, apply, log });
  await memoryReserveTick({ desired: 512, apply, log });
  assert.deepEqual(asked, [512], "set once");
  assert.deepEqual(log.lines, [["log", "[memory] 512 MB reserved for Kepler (a hard minimum working set)"]]);
  fail = "SetProcessWorkingSetSizeEx failed: Win32 error 1450";
  await memoryReserveTick({ desired: 1024, apply, log });
  await memoryReserveTick({ desired: 1024, apply, log });
  assert.deepEqual(asked, [512, 1024, 1024], "tried again the next minute");
  assert.equal(log.lines.filter(([k]) => k === "warn").length, 1, "its reason said once");
  assert.match(log.lines.at(-1)[1], /1024 MB not reserved: .*1450 — again in a minute/);
  fail = null;
  await memoryReserveTick({ desired: 1024, apply, log });
  await memoryReserveTick({ desired: 0, apply, log });
  assert.deepEqual(asked, [512, 1024, 1024, 1024, 0]);
  assert.deepEqual(log.lines.slice(-2).map(([, m]) => m), ["[memory] 1024 MB reserved for Kepler (a hard minimum working set)", "[memory] no memory reserved for Kepler"]);
});

test("the reserve asks Windows for a hard minimum of its size, and 0 gives it back; a size that is no whole MB is refused", async () => {
  const scripts = [];
  const run = async () => { throw new Error("not asked: a size that is no whole MB is refused first"); };
  const reply = (min, flags) => async (text) => { scripts.push(text); return `${min} ${min + 1024 * MB} ${flags}`; };
  assert.deepEqual(await reserveMemory(512, { pid: 4242, run: reply(512 * MB, 9) }), { minMb: 512, hard: true });
  const set = scripts.at(-1);
  assert.match(set, /OpenProcess\(1280, \$false, 4242\)/); // PROCESS_SET_QUOTA | PROCESS_QUERY_INFORMATION
  assert.match(set, new RegExp(`UIntPtr\\]::new\\(${512 * MB}\\), \\[UIntPtr\\]::new\\(${512 * MB + 1024 * MB}\\), 9\\)`)); // MIN_ENABLE | MAX_DISABLE
  assert.deepEqual(await reserveMemory(0, { pid: 4242, run: reply(MB, 10) }), { minMb: 1, hard: false });
  assert.match(scripts.at(-1), /\]::new\(1048576\), \[UIntPtr\]::new\(1073741824\), 10\)/); // MIN_DISABLE | MAX_DISABLE
  await assert.rejects(reserveMemory(1.5, { run }), /a whole number of MB/);
  await assert.rejects(reserveMemory(-64, { run }), /a whole number of MB/);
});

test("the system-monitor plugin's setting, 512 MB by default as the code takes it", () => {
  const manifest = JSON.parse(fs.readFileSync(new URL("../../plugins/system-monitor/plugin.json", import.meta.url), "utf8"));
  const s = manifest.settings.find((x) => x.key === "memoryReserveMb");
  assert.equal(s.default, DEFAULT_RESERVE_MB);
  assert.deepEqual([s.type, s.min, s.max], ["number", 0, 2048]);
});
