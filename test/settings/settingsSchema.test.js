// The Settings schema (core/settingsSchema.js) holds itself to what it promises the page: every entry in a group that
// exists, a default its own check lets through, one entry per key, and none of the keys nothing reads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { GROUPS, SETTINGS, KNOWN_MODELS, settingError } from "../../core/settingsSchema.js";
import { FEATURES } from "../../api/system.js";
import { PROVIDERS } from "../../assistant/mailCalendar.js";
import { DEFAULT_QUERY } from "../../integrations/google/gmail.js";
import { STT_PROVIDERS } from "../../assistant/stt.js";

// Blocks and keys no code reads (the inventory of 2026-11-03), and the ones read only to be ignored.
const DEAD_BLOCKS = ["storyPlanner", "worldDesk", "retrospective", "timeCapsule", "knowledge", "gdrive", "scanChannels", "reflection"];
const DEAD_KEYS = [
  "scanTeamsMessages.maxRepliesPerChatPer2Min", "scanTeamsMessages.graceSeconds",
  "scanGroupChats.mentionsOnly", "scanGroupChats.intervalSeconds", "scanGroupChats.lookbackSeconds", "scanGroupChats.initialDelaySeconds", "scanGroupChats.requiresWorkNetwork",
  "spotify.intervalSeconds", "spotify.initialDelaySeconds", "spotify.requiresWorkNetwork",
  "sleepAnalysis.hour", "sleepAnalysis.minute", "memory.enabled", "memory.requiresWorkNetwork", "memory.topK",
  "tts.stability", "tts.similarity", "tts.style", "brainReflection.memoryExtractModel", "personaAdapt.intervalHours", "personaAdapt.enabled",
  ...["brainReflection", "brainMemorySync", "brainProactive", "brainSessionMiner"].flatMap((b) => [`${b}.initialDelaySeconds`, `${b}.requiresWorkNetwork`]),
];
const TYPES = ["bool", "number", "text", "textarea", "select", "list", "repos", "model", "days"];
const UNITS = ["min", "s", "h", "USD", "%", "MB", "requests"];

test("the groups are the page's, in its order", () => {
  assert.deepEqual(GROUPS.map((g) => g.id), ["general", "voice", "brain", "workspace", "agents", "knowledge", "plugins", "connections", "remote", "system"]);
  for (const g of GROUPS) assert.ok(g.label && g.help, g.id);
  assert.deepEqual(KNOWN_MODELS, ["claude-opus-5-6", "claude-sonnet-5-6", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-sonnet-5", "claude-haiku-4-5-20251001", "claude-fable-5-1"]);
});

test("every entry is whole: its group, a type, a label and help, no secret", () => {
  const groups = new Set(GROUPS.map((g) => g.id));
  for (const e of SETTINGS) {
    assert.ok(groups.has(e.group), `${e.path}: group ${e.group}`);
    assert.ok(TYPES.includes(e.type), `${e.path}: type ${e.type}`);
    assert.ok(e.section && e.label && e.help, e.path);
    assert.equal(e.secret, false, e.path);
    assert.equal(typeof e.advanced, "boolean", e.path);
    assert.equal(typeof e.restart, "boolean", e.path);
    if (e.unit !== undefined) assert.ok(UNITS.includes(e.unit), `${e.path}: unit ${e.unit}`);
    if (e.type === "select" && typeof e.options !== "function") assert.ok(e.options?.length && e.options.every((o) => o.value !== undefined && o.label), e.path);
    if (e.type === "number" && e.min !== undefined && e.max !== undefined) assert.ok(e.min <= e.max, e.path);
  }
});

test("every default passes its own entry's check; null only where the code has none", () => {
  for (const e of SETTINGS) {
    if (e.default === null) assert.ok(["model", "text", "number"].includes(e.type) || typeof e.options === "function", `${e.path}: null default on a ${e.type}`);
    else assert.equal(settingError(e, e.default), null, `${e.path}: default ${JSON.stringify(e.default)}`);
  }
});

test("one entry per key, none inside another, none of the dead keys", () => {
  const paths = SETTINGS.map((e) => e.path);
  assert.equal(new Set(paths).size, paths.length, paths.filter((p, i) => paths.indexOf(p) !== i).join(", "));
  for (const p of paths) {
    assert.ok(!paths.some((q) => q.startsWith(`${p}.`)), `${p} holds another entry`);
    assert.ok(!DEAD_BLOCKS.some((b) => p === b || p.startsWith(`${b}.`)), `${p} is in a dead block`);
    assert.ok(!DEAD_KEYS.includes(p), `${p} is dead`);
  }
});

test("a via, a task and a defaultFrom each point at something real", () => {
  const byPath = new Map(SETTINGS.map((e) => [e.path, e]));
  for (const e of SETTINGS) {
    if (e.via === "/feature") assert.ok(e.path.endsWith(".enabled") && FEATURES.includes(e.path.split(".")[0]) && e.path.split(".").length === 2, e.path);
    else if (e.via === "/stt") assert.equal(e.path, "voice.stt.provider");
    else if (e.via === "/tts") assert.equal(e.path, "voice.tts.provider");
    else if (e.via !== undefined) assert.equal(e.via, "/silent", e.path);
    if (e.task !== undefined) assert.equal(e.type, "bool", e.path);
    if (e.defaultFrom !== undefined) assert.equal(byPath.get(e.defaultFrom)?.type, e.type, `${e.path} follows ${e.defaultFrom}`);
  }
  assert.equal(byPath.get("silentMode").via, "/silent");
});

test("a key shown only beside another's value names a value it can have", () => {
  const byPath = new Map(SETTINGS.map((e) => [e.path, e]));
  for (const { path, shownFor } of SETTINGS.filter((e) => e.shownFor?.is)) {
    const other = byPath.get(shownFor.path), can = other?.type === "bool" ? [true, false] : other?.options?.map((o) => o.value);
    assert.ok(shownFor.is.length && shownFor.is.every((v) => can?.includes(v)), `${path}: ${shownFor.path} is ${shownFor.is}`);
  }
});

test("the copies of other modules' values match them", () => {
  const byPath = new Map(SETTINGS.map((e) => [e.path, e]));
  assert.equal(byPath.get("mail.gmailQuery").default, DEFAULT_QUERY);
  assert.deepEqual(byPath.get("mailCalendar.provider").options.map((o) => o.value), PROVIDERS);
  assert.deepEqual(byPath.get("voice.stt.provider").options.map((o) => o.value), STT_PROVIDERS);
});

test("removed features have no entries; the contract's defaults hold", () => {
  const byPath = new Map(SETTINGS.map((e) => [e.path, e]));
  for (const p of SETTINGS.map((e) => e.path)) assert.ok(!/^(ccParity|activeProvider|budget\.(daily|weekly)LimitUsd|deckRelay|mobileStatus|board|delegation|employee)\b/.test(p), `${p} belongs to a removed feature`);
  assert.equal(byPath.get("model").default, "claude-sonnet-5-5");
  assert.equal(byPath.get("fastModel").default, "claude-haiku-5-5");
  assert.equal(byPath.get("budget.dailyUsd").default, 3);
  assert.deepEqual(byPath.get("embeddings.provider").options.map((o) => o.value), ["voyage", "openai", "ollama", "local"]);
});

test("the check refuses what does not fit", () => {
  const byPath = new Map(SETTINGS.map((e) => [e.path, e]));
  const why = (path, value) => settingError(byPath.get(path), value);
  assert.match(why("silentMode", "yes"), /true or false/);
  assert.match(why("maxTurns", 0), /at least 1/);
  assert.match(why("maxTurns", 2.5), /whole number/);
  assert.match(why("brainMemorySync.evalBatchPerCall", 13), /at most 12/);
  assert.equal(why("brainMemorySync.evalConfidenceAutoArchive", 0.9), null);
  assert.match(why("deep.mode", "sometimes"), /one of auto, always, manual/);
  assert.match(why("scanTeamsMessages.mentions", ["@kepler", " "]), /non-empty/);
  assert.match(why("scanTeamsMessages.mentions", "@kepler"), /non-empty/);
  assert.equal(why("scanGroupChats.watchedTopics", []), null);
  assert.match(why("fastModel", ""), /name a model/);
});

test("the mapped repositories are names, or names under a folder of their own", () => {
  const repos = SETTINGS.find((e) => e.path === "atlas.repos");
  for (const ok of [[], ["app"], ["app", { root: "C:/Code/team", repos: ["web", "api"] }]]) assert.equal(settingError(repos, ok), null, JSON.stringify(ok));
  for (const bad of ["app", [""], [{ root: "C:/Code" }], [{ root: "", repos: ["a"] }], [{ root: "C:/Code", repos: [] }], [{ root: "C:/Code", repos: [1] }], [null]]) assert.match(settingError(repos, bad), /names/, JSON.stringify(bad));
  assert.match(settingError(repos, ["app", { root: "C:/Code", repos: ["app"] }]), /app is listed twice/);
});

test("a days setting is one or more weekdays, each once", () => {
  const days = SETTINGS.find((e) => e.path === "morningBriefing.days");
  assert.deepEqual(days.default, ["mon", "tue", "wed", "thu", "fri"]);
  assert.equal(settingError(days, ["mon", "fri"]), null);
  assert.match(settingError(days, []), /one or more of mon, tue/);
  assert.match(settingError(days, ["mon", "xyz"]), /one or more/);
  assert.match(settingError(days, ["mon", "mon"]), /one or more/);
  assert.match(settingError(days, "mon"), /one or more/);
});
