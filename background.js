import { execFile as execFileCb } from 'child_process';
import { promisify } from 'util';
const execFile = promisify(execFileCb);
import { collectGitActivity } from "./git/gitActivity.js";
import { runBrainCycle } from './brain/scheduler.js';
import { pruneBrainRuns } from './brain/store.js';
import { insertAudit, pruneOldData, getMeta, setMeta, deleteMeta, closeOrphanedAtlasRuns } from './core/db.js';
import { formatLocalIsoDate } from './core/localTime.js';
import { getIdleSeconds } from './core/atPc.js';
import { SLEPT_MS, sleptMs } from './core/loopLag.js';
import { runDaily } from './core/daily.js';
import { runAtlas, describeAtlas, atlasCatchUpDue } from './assistant/atlas/index.js';
import { linkMemoriesToPeople } from './assistant/people.js';
import { maybeRunMorningKickoff } from './assistant/proactiveTriggers.js';
import { brainConfig } from './core/settingsSchema.js';
import { lookForUpdate, LOOK_EVERY_S, FIRST_LOOK_S } from './core/updates.js';
import { claudeReserve, reserveFor, isReserved } from './assistant/claudeReserve.js';
import { contributions } from './core/plugins.js';
import { parseWorkNetworkTarget, probeWorkNetwork } from './core/workNetwork.js';

export const bgHealth = {};

const _intervals = [];
const _taskRegistry = new Map();
let _stopped = false;

// ── Work network ──
// Optional: a git remote only reachable on the work network (VPN). Tasks that need that network wait while it is down.
let _workNetworkUp = null; // null = unknown, true/false = last check result
let _workCheckRepo = null; // the address the check probes ({ kind, url }), null: none configured (the network counts as up)
let _workCheckedAt = 0; // when the last check answered
let _workCheck = null; // the check under way

export function isWorkNetworkUp() {
  return _workNetworkUp === true;
}

// The work-network check's target (core/workNetwork.js): a web address or a git remote that only answers in the VPN.
const probeTarget = (target, timeout) => probeWorkNetwork(target, timeout);

// One check at a time, dated by its answer (dated by its start, a check run at a wake from standby would look fresh
// while holding the state from before). A failed check is asked once more with longer to answer before the network
// counts as gone, so one slow ls-remote does not flip it. `probe`: a test's own.
export function checkWorkNetwork(target, probe = probeTarget) {
  _workCheck ??= probe(target, 5_000).then((up) => up || probe(target, 15_000)).then((up) => {
    // Kept in meta for modules that read it without importing this one (the watchdog tells its rounds what is offline).
    if (up !== _workNetworkUp) setMeta("workNetwork", JSON.stringify({ up, at: new Date().toISOString() }));
    _workNetworkUp = up;
    _workCheckedAt = Date.now();
    _workCheck = null;
    return up;
  });
  return _workCheck;
}

// The network as a gated task finds it: a check older than this is asked again first, one under way is waited for, so
// timers firing after a standby do not run on the state from before it.
const NETWORK_FRESH_MS = 90_000;
export async function workNetworkNow() {
  if (_workCheck) await _workCheck;
  else if (_workCheckRepo && Date.now() - _workCheckedAt > NETWORK_FRESH_MS) await checkWorkNetwork(_workCheckRepo);
  return isWorkNetworkUp();
}
// A skipped task tries again after this, not a whole interval later: a short blip must not cost a long interval.
const SKIP_RETRY_MS = 60_000;
const SKIPPED_OFFLINE = "skipped — work network offline";
// The day's Claude budget spent, or the API asked for a pause (assistant/claudeReserve.js): a task that needs Claude
// waits, as one off the network does.
const WAITS_RESERVE = "waits — background budget or rate limit";
// What the network does to a run: a fetch's timeout or abort, a connection refused, reset or not resolved.
const NETWORK_BLIP = /TimeoutError|AbortError|fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR_|socket hang up/i;

// After a standby every timer that fell due during the sleep fires at once. A task whose timer comes as late as a
// sleep (core/loopLag.js) takes the next slot instead, 3 s apart in the order they fire; the slots start again once no
// late timer came for as long.
const WAKE_STAGGER_MS = 3_000;
let _wake = { last: -Infinity, slots: 0 };
function wakeDelay(now) {
  if (now - _wake.last > SLEPT_MS) _wake.slots = 0;
  _wake.last = now;
  return _wake.slots++ * WAKE_STAGGER_MS;
}

// `interval` is seconds, or a function returning seconds — the function form is
// re-read from the (live) config on every restart. `after` is the previous
// chain's in-flight run on a restart; the first run waits for it to settle.
// requiresClaude: the task calls the model — it waits while background work is held on whichever provider runs it
// (llm.backgroundProvider: Claude, or Copilot; assistant/claudeReserve.js), and runs there. A function instead of true
// gives the model the task's calls run on (a setting that may name one of Copilot's, "copilot:<id>"): the task waits
// on that model's provider.
export function runBackgroundTask(name, taskFn, interval, initialDelaySeconds = 0, options = {}, after = null) {
  const { requiresWorkNetwork = false, requiresClaude = false } = options;
  const intervalSeconds = typeof interval === "function" ? interval() : interval;
  if (!intervalSeconds || intervalSeconds < 1) return;
  console.log(`[bg] ${name} starting (interval: ${intervalSeconds}s${initialDelaySeconds ? `, initial delay: ${initialDelaySeconds}s` : ""}${requiresWorkNetwork ? ", requires work network" : ""})`);

  const controller = new AbortController();
  const entry = { controller, taskFn, interval, initialDelaySeconds, options, timeoutId: null, inFlight: null, dueAt: Date.now() };
  _taskRegistry.set(name, entry);

  bgHealth[name] = {
    lastRunAt: null,
    lastSuccessAt: null,
    lastErrorAt: null,
    lastError: null,
    lastErrorStack: null,
    consecutiveErrors: 0,
    runCount: 0,
    lastDurationMs: null,
    maxDurationMs: null,
    intervalSeconds,
    enabled: true,
    requiresWorkNetwork,
  };

  const run = async () => {
    let t0, slept0, skipped = false;
    try {
      if (requiresWorkNetwork && !(await workNetworkNow())) {
        // Once as it starts waiting, not at each retry: off the VPN that was a line a minute per task.
        if (bgHealth[name].lastError !== SKIPPED_OFFLINE) console.log(`[bg] ${name} skipped — work network offline`);
        bgHealth[name].lastError = SKIPPED_OFFLINE;
        skipped = true;
        // No scheduling here — the finally block below reschedules. Doing
        // both doubled the timer chain on every skipped tick (2^n runners
        // after a few hours off-VPN).
        return;
      }
      if (typeof requiresClaude === "function" ? reserveFor(requiresClaude()) : requiresClaude && claudeReserve()) {
        if (bgHealth[name].lastError !== WAITS_RESERVE) console.log(`[bg] ${name} ${WAITS_RESERVE}`);
        bgHealth[name].lastError = WAITS_RESERVE;
        skipped = true;
        return;
      }
      t0 = Date.now();
      slept0 = sleptMs();
      bgHealth[name].lastRunAt = new Date().toISOString();
      bgHealth[name].runCount++;
      await taskFn();
      bgHealth[name].lastSuccessAt = new Date().toISOString();
      bgHealth[name].consecutiveErrors = 0;
      // A skip is no error: a success after it clears it (github-sync showed one long after it ran again).
      if (bgHealth[name].lastError === SKIPPED_OFFLINE || bgHealth[name].lastError === WAITS_RESERVE) bgHealth[name].lastError = null;
    } catch (e) {
      // Its Claude part met the reserve: it waits, once said, no error (the rest of its run is done).
      if (isReserved(e)) {
        if (bgHealth[name].lastError !== WAITS_RESERVE) console.log(`[bg] ${name} ${WAITS_RESERVE}`);
        bgHealth[name].lastError = WAITS_RESERVE;
        return;
      }
      const stack = e?.stack || String(e);
      // The network's blip (a timeout, a dropped connection) is one line until it happens three runs in a row — the
      // 8-line stack of each deck-relay timeout was most of the log's errors (2026-11-25).
      if (bgHealth[name].consecutiveErrors < 2 && NETWORK_BLIP.test(`${e?.name} ${e?.message} ${e?.cause?.code ?? ""}`)) console.warn(`[bg] ${name}: ${e.message} — the network, again next run`);
      else console.error(`[bg] ${name} error:`, stack);
      bgHealth[name].lastErrorAt = new Date().toISOString();
      bgHealth[name].lastError = e.message || String(e);
      bgHealth[name].lastErrorStack = stack.slice(0, 500);
      bgHealth[name].consecutiveErrors++;
      insertAudit({ action: 'bg-error', sender: name, details: stack });
    } finally {
      // Without the time the machine slept in the run: one across a standby counted the night as its own, an overrun.
      const elapsed = (t0 !== undefined) ? Date.now() - t0 - (sleptMs() - slept0) : 0;
      if (t0 !== undefined) {
        bgHealth[name].lastDurationMs = elapsed;
        if (bgHealth[name].maxDurationMs === null || elapsed > bgHealth[name].maxDurationMs) {
          bgHealth[name].maxDurationMs = elapsed;
        }
      }
      if (!_stopped && !controller.signal.aborted) {
        const nextDelay = skipped ? Math.min(SKIP_RETRY_MS, intervalSeconds * 1000) : Math.max(0, intervalSeconds * 1000 - elapsed);
        if (elapsed > intervalSeconds * 1000) {
          console.log(`[bg] ${name} overran interval (${Math.round(elapsed/1000)}s > ${intervalSeconds}s) — running immediately`);
        }
        schedule(nextDelay);
      } else if (controller.signal.aborted) {
        console.log(`[bg] ${name} stopped`);
      }
    }
  };
  const schedule = (ms) => { entry.dueAt = Date.now() + ms; entry.timeoutId = setTimeout(tick, ms); };
  const tick = () => {
    const wait = Date.now() - entry.dueAt >= SLEPT_MS ? wakeDelay(Date.now()) : 0;
    if (wait) return schedule(wait);
    entry.inFlight = run();
  };

  if (after) {
    const start = () => { if (!controller.signal.aborted) return run(); };
    entry.inFlight = after.then(start, start);
  } else if (initialDelaySeconds > 0) {
    schedule(initialDelaySeconds * 1000);
    _intervals.push(entry.timeoutId);
  } else {
    tick();
  }
}

export function stopBackgroundTask(name) {
  const entry = _taskRegistry.get(name);
  if (!entry) return false;
  entry.controller.abort();
  if (entry.timeoutId) clearTimeout(entry.timeoutId);
  if (bgHealth[name]) bgHealth[name].enabled = false;
  console.log(`[bg] ${name} stopped`);
  return true;
}

export function restartBackgroundTask(name) {
  const entry = _taskRegistry.get(name);
  if (!entry) return false;
  // Stop only ends the timer chain — a run already in flight keeps going.
  stopBackgroundTask(name);
  // Re-run with fresh controller (no initial delay on restart), but only once
  // that in-flight run settles: overlapping teams-poll runs load the same
  // since/seenIds and send duplicate auto-replies.
  runBackgroundTask(name, entry.taskFn, entry.interval, 0, entry.options, entry.inFlight);
  return true;
}

// Daily generators (Contact Digests) tick every 60s until their
// artifact exists — a persistent failure re-ran the whole LLM
// generation every minute until midnight. Cap attempts per Berlin day.
const DAILY_MAX_ATTEMPTS = 3;
const DAILY_RETRY_GAP_MS = 15 * 60_000;

export async function attemptDaily(key, generate) {
  const today = formatLocalIsoDate();
  const metaKey = `${key}:attempts`;
  const raw = getMeta(metaKey);
  const prev = raw ? JSON.parse(raw) : null;
  const state = prev?.day === today ? prev : { day: today, count: 0, lastAt: 0 };
  if (state.count >= DAILY_MAX_ATTEMPTS || Date.now() - state.lastAt < DAILY_RETRY_GAP_MS) return;
  setMeta(metaKey, JSON.stringify({ day: today, count: state.count + 1, lastAt: Date.now() }));
  await generate();
}

// One tick of the atlas task (startBackgroundTasks below). `networkNow`, `run`, `describe`: a test's own.
export const ATLAS_FORCED_MS = 44 * 3600_000;
export async function atlasTick({ away = async () => ((await getIdleSeconds()) ?? 0) >= 15 * 60, networkNow = workNetworkNow, run = runAtlas, describe = describeAtlas } = {}) {
  const since = (k) => { const v = getMeta(k); return v ? Date.now() - new Date(v).getTime() : Infinity; };
  // Built today: what its LLM part left (the owner was at the PC) is caught up while they are away, every 20 min at
  // most; the budget and the work left stop it (assistant/atlas/index.js describeAtlas). The day's run is one that
  // fetched; one that did not holds the next only while the network is still gone.
  if (since("atlas:lastFetchedAt") < 20 * 3600_000 || (since("atlas:lastRunAt") < 20 * 3600_000 && !(await networkNow()))) {
    if (!atlasCatchUpDue() || since("atlas:describeAt") < 20 * 60_000 || !(await away())) return;
    setMeta("atlas:describeAt", new Date().toISOString());
    await describe({ shouldContinue: away });
    return;
  }
  if (since("atlas:lastAttemptAt") < 3600_000) return;
  // Due, the run waits for the owner to step away. It is forced only when the graph is about to age: ATLAS_FORCED_MS
  // after the last run that fetched, a little before the two days a build on the same heads is kept for
  // (assistant/atlas/index.js KEEP_BUILD_DAYS) — a day without a build costs little. And not within two hours of the
  // tick that found it due, counted over restarts: the first start after a weekend would build in its own storm
  // (counted from each start, a day of restarts would keep it waiting for an away period that never comes).
  // Forced two hours after it fell due, it came 22 h after the last run, two hours earlier each day, into the working
  // hours: on 2026-11-30 at 14:47 UTC, its world phase took 184 s (60 s the day before), its write 52.9 s, and the
  // event loop stood still for 19.5, 10.8 and 5.8 s within 7 minutes.
  if (!getMeta("atlas:dueAt")) setMeta("atlas:dueAt", new Date().toISOString());
  if ((since("atlas:dueAt") < 2 * 3600_000 || since("atlas:lastFetchedAt") < ATLAS_FORCED_MS) && !(await away())) return;
  // It fetches its repos first, so it waits for the work network until then; then it builds on what it has.
  if (since("atlas:lastFetchedAt") < ATLAS_FORCED_MS && !(await networkNow())) return;
  setMeta("atlas:lastAttemptAt", new Date().toISOString());
  deleteMeta("atlas:dueAt");
  await run({ shouldContinue: away, fetch: await networkNow() });
}

export function startBackgroundTasks({ cfg }) {
    const delay = (key) => cfg[key]?.initialDelaySeconds ?? 0;
    const needsWork = (key) => !!cfg[key]?.requiresWorkNetwork;

    // ── Work network check (optional: workNetwork.check, an address only reachable in the VPN) ──
    const checkTarget = parseWorkNetworkTarget(cfg.workNetwork?.check);
    _workCheckRepo = checkTarget;
    if (checkTarget) {
        // Run immediately to establish initial state, then every 60s
        checkWorkNetwork(checkTarget);
        // Being off the work network is a normal state (evenings, weekends), not an error: only transitions are
        // logged; bgHealth shows the current state via lastError.
        let lastUp = null;
        runBackgroundTask("work-network", async () => {
            const up = await checkWorkNetwork(checkTarget);
            if (up !== lastUp) {
                if (lastUp !== null) {
                    console.log(`[bg] work network ${up ? "reachable again" : "unreachable (off VPN)"}`);
                    insertAudit({ action: up ? 'work-network-up' : 'work-network-down', sender: 'work-network' });
                }
                lastUp = up;
            }
            bgHealth["work-network"].lastError = up ? null : "offline (not on work network)";
        }, cfg.workNetwork?.intervalSeconds ?? 60, 0);
    } else {
        // No check repo configured — assume network is up
        _workNetworkUp = true;
    }

    // Tracking: Git
    if (cfg.gitActivity?.enabled) {
        runBackgroundTask("git-activity", () => collectGitActivity(cfg), cfg.gitActivity.intervalSeconds ?? 3600, delay("gitActivity"), { requiresWorkNetwork: needsWork("gitActivity") });
    }
    // The Git station's sync (git/sync.js): a look every minute, each repo synced when its interval passed; a repo
    // whose host does not answer (off the VPN) waits on its own, so the task needs no work network.
    if (cfg.gitSync?.enabled !== false) {
        runBackgroundTask("git-sync", async () => { const { syncDue } = await import("./git/sync.js"); await syncDue(); }, 60, cfg.gitSync?.initialDelaySeconds ?? 120);
    }

    // Atlas: once a day while the PC is on (it may be off at night) — in
    // the first stretch the owner is away from the keyboard for 15 min, at the
    // latest 44 h after the last run (atlasTick). The learning (~1 min) runs in a worker
    // thread; the LLM part (cluster names, descriptions, within the day's
    // budget) stops when he's back. A failed run retries after an hour. The
    // Knowledge tab's run button starts it right away.
    if (cfg.atlas?.enabled !== false) {
        closeOrphanedAtlasRuns(); // none runs before this start's own
        runBackgroundTask("atlas", () => atlasTick(), 300, 900, { requiresWorkNetwork: false });
    }


    // Fact checks (assistant/factChecks.js): the used facts checked against their sources by a run, the rest
    // put to the owner as one deck card at a time. cfg.factChecks.enabled false switches it off, read each tick.
    runBackgroundTask("fact-checks", async () => {
        const { factCheckTick } = await import('./assistant/factChecks.js');
        await factCheckTick({ online: await workNetworkNow() }); // the check run only on the work network
    }, 60, 20); // the open question back on the deck soon after a restart


    // Embedding self-heal: re-embed facts stored with a local fallback vector
    // (Voyage 429s), 32 a run. Once a day when due (core/daily.js), each tick
    // while blind facts are left: every 20 min its scan of the whole net (a local
    // embedding per fact, 160–840 ms) found none in 8 days — both write paths
    // refuse local vectors now (2026-11-17).
    runBackgroundTask("embedding-heal", () => runDaily("embeddingHeal", async () => {
        const { healEmbeddings } = await import('./assistant/knowledgeHygiene.js');
        const healed = await healEmbeddings({ batch: 32 });
        setMeta("knowledge:embeddingHeal", JSON.stringify({ at: new Date().toISOString(), ...healed })); // the orbit's Knowledge station
        return healed.remaining === 0;
    }), 1200, 600, { requiresWorkNetwork: false });

    // Knowledge-net hygiene: deterministic (no LLM), once per day — but the
    // PC may be off at night, so it's a 30-min ticker that runs when
    // the last run is >20h old: first tick after boot catches up.
    runBackgroundTask("knowledge-hygiene", async () => {
        // Facts from before person resolution get their colleagues once right
        // away; after that the daily pass keeps up with new Teams contacts.
        if (!getMeta("people:linkedAt")) {
            const { linked, merged } = linkMemoriesToPeople();
            console.log(`[knowledge] people: ${linked} facts linked, ${merged} spellings merged`);
            setMeta("people:linkedAt", new Date().toISOString());
        }
        const last = getMeta("hygiene:lastRunAt");
        if (last && Date.now() - new Date(last).getTime() < 20 * 3600_000) return;
        const { runKnowledgeHygiene } = await import('./assistant/knowledgeHygiene.js');
        await runKnowledgeHygiene();
    }, 1800, 240, { requiresWorkNetwork: false });

    // Write-time resolution's backfill (assistant/factResolution.js, 2026-11-25): the facts written before it and the ones a
    // reserve or the day's budget left, a few calls a run, then one round of entity aliases — only while the owner is away
    // from the PC, within memory.resolution.backfillCallsPerDay.
    runBackgroundTask("knowledge-resolution", async () => {
        const { resolutionTick } = await import('./assistant/factResolution.js');
        await resolutionTick();
    }, 1800, 900, { requiresWorkNetwork: false, requiresClaude: true });

    // Brain — single cycle ticker. Each module decides per tick whether it's
    // due (based on its own intervalSeconds) and whether it's enabled. Tick
    // every 60s. Modules: reflection, memorySync, proactiveCheck, sessionMiner — each on by default (brainConfig).
    const anyBrainModuleEnabled = ["brainReflection", "brainMemorySync", "brainProactive", "brainSessionMiner"]
        .some((block) => brainConfig(block, cfg).enabled);
    if (anyBrainModuleEnabled) {
        runBackgroundTask("brain-cycle", runBrainCycle, 60, 30);

        // Nightly prune of old brain_runs rows (keeps the DB lean + Brain tab snappy).
        const retentionDays = brainConfig("brainReflection", cfg).runRetentionDays;
        runBackgroundTask("brain-prune", async () => {
            const cutoff = new Date(Date.now() - retentionDays * 86400_000).toISOString();
            const removed = pruneBrainRuns(cutoff);
            if (removed > 0) console.log(`[bg] brain-prune removed ${removed} old runs`);
        }, 86_400, 3600);
    }

    // Proactive morning kickoff — runs every 60s, fires once per day after the
    // configured hour:minute. Catch-up safe (PC turned on at 06:45 still gets
    // its kickoff). Cheap when not due, no LLM call.
    if (brainConfig("brainProactive", cfg).enabled) {
        runBackgroundTask("proactive-kickoff", async () => {
            maybeRunMorningKickoff();
        }, 60, 30);
    }



    // Daily housekeeping: prune old rows from high-volume tables
    runBackgroundTask("db-prune", async () => {
        const retentionCfg = cfg.housekeeping?.retentionDays;
        const removed = pruneOldData(retentionCfg);
        if (removed > 0) console.log(`[bg] db-prune removed ${removed} old rows`);
        const { pruneWatermarks } = await import('./brain/modules/sessionMiner/index.js');
        const marks = pruneWatermarks();
        if (marks > 0) console.log(`[bg] db-prune removed ${marks} watermarks of deleted transcripts`);
    }, 86_400, 1800);


    // The daily copy of the database (core/dbBackup.js), once a day when due (core/daily.js), never in a start's first
    // 10 min. A copy that fails is one WARN; the next day's run tries again. Right after the atlas's build the file holds
    // ~100 MB of pages it freed, and a copy then carried them (305 vs 202 MB, 2026-11-24/25): while more than a tenth of
    // the file is free — the checkpoint worker gives them back within the hour — the copy waits (false: not done), 3 h
    // at most.
    let backupWaits = 0;
    runBackgroundTask("db-backup", () => runDaily("dbBackup", async () => {
        const { backupDb, freeShare } = await import('./core/dbBackup.js');
        if (freeShare() > 0.1 && backupWaits < 18) {
            if (!backupWaits++) console.log(`[db] the backup waits until the free pages are given back (${Math.round(freeShare() * 100)} % of the file)`);
            return false;
        }
        backupWaits = 0;
        try { await backupDb(); } catch (e) { console.warn(`[db] the daily backup failed, again tomorrow: ${e.message}`); }
    }), 600, 600);

    // Whether a new version of Kepler is out, asked once a day.
    runBackgroundTask("new-version-daily", () => lookForUpdate(), LOOK_EVERY_S, FIRST_LOOK_S);

    // Every active plugin's tasks (core/pluginContext.js task()), with the same gates as Kepler's own.
    for (const t of contributions("tasks")) {
        runBackgroundTask(t.name, t.run, t.every, t.delay ?? 0, { requiresWorkNetwork: t.requiresWorkNetwork === true, requiresClaude: typeof t.requiresClaude === "function" ? t.requiresClaude : t.requiresClaude === true });
    }
}

export function stopBackgroundTasks() {
    _stopped = true;
    for (const [, entry] of _taskRegistry) {
        entry.controller.abort();
        if (entry.timeoutId) clearTimeout(entry.timeoutId);
    }
    for (const id of _intervals) clearTimeout(id);
    _intervals.length = 0;
    console.log('[background] all tasks stopped');
}
