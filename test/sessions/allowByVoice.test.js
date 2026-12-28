// A permission given by voice on Kepler One (assistant/one/allow.js, sessionTalk.js allow): only by a word that says so, to what
// stands on the screen, and back to where the owner was.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDecider, decisionOf } from "../../assistant/one/allow.js";
import { createSessionView } from "../../assistant/one/session.js";
import { createTalk } from "../../assistant/one/talk.js";
import { wants as wantsOf } from "../../assistant/sessionList.js";
import { createSessionTalk } from "../../assistant/sessionTalk.js";

const de = (t) => decisionOf(t, { language: "de", name: "Jarvis" }), en = (t) => decisionOf(t);

test("allow is said, a yes is not enough, a no may say how instead", () => {
  for (const t of ["Erlauben", "Ja, erlauben.", "Yeah, erlauben.", "Erlaub das bitte", "Ich erlaube es", "Jarvis, erlaubt", "Er lauben", "Genehmigt", "Okay, erlaub ihr das", "Ich erlaube dir das hier", "Ja, ich erlaube das", "Das erlaube ich", "Okay, dann erlaube ich das", "Ja, du darfst das machen", "Sie darf das ausführen"]) assert.deepEqual(de(t), { allow: true }, t);
  for (const t of ["Nein", "Nee, danke", "Nicht erlauben", "Ablehnen", "Auf keinen Fall", "Stopp", "Ich erlaube das nicht", "Nein, das erlaube ich nicht"]) assert.deepEqual(de(t), { allow: false }, t);
  for (const t of ["Ja", "Yeah.", "Okay", "Ja, mach mal", "Passt"]) assert.deepEqual(de(t), { unsure: true }, t);
  assert.deepEqual(de("Nein, nimm lieber den anderen Ordner"), { allow: false, message: "nimm lieber den anderen Ordner" });
  for (const t of ["Erlaubt?", "Erlaubt?!", "Erlauben?.", "Ist erlaubt", "Ist das erlaubt", "Darf sie das", "Erlaubt ihr das", "Wenn ich das erlaube", "Ja, du darfst das", "Ist erlaubt?", "Ja, erlauben?", "Was macht der Befehl?", "Erlauben die das überhaupt?", "Ich weiß nicht, ob ich das erlauben soll", "Neinsager"]) assert.equal(de(t), null, t);
  assert.deepEqual(["Allow", "yes, allow it", "no", "no, use the other folder", "yes", "what does it do", "Allowed?", "They allowed it", "Do they allow that"].map(en), [{ allow: true }, { allow: true }, { allow: false }, { allow: false, message: "use the other folder" }, { unsure: true }, null, null, null, null]);
});

test("nothing it says itself would allow anything, heard again out of the television", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../../assistant/one/allow.js", import.meta.url), "utf8"), said = [...src.slice(src.indexOf("const PHRASES"), src.indexOf("const WORDS")).matchAll(/\w+: "([^"]+)"/g)].map((m) => m[1]);
  assert.ok(said.length > 18);
  for (const t of said) for (const language of ["en", "de"]) assert.notEqual(decisionOf(t, { language })?.allow, true, t);
});

function hostOf(titles) {
  const all = titles.map((t) => ({ key: t, sessionId: `id-${t}`, title: t, repo: "app", status: "idle", asks: [] })), of = (k) => all.find((s) => s.key === k);
  const host = { all, answered: [], list: () => all, dormant: () => [], asksOf: (k) => of(k).asks, itemsAfter: () => [], onChange: () => () => {}, setAway() {}, answer(k, id, a) { of(k).asks.length = 0; host.answered.push([k, id, a]); } };
  return host;
}
const wants = { id: "p1", tool: "Bash", title: "Run npm test?", description: "Run the tests", input: { command: "npm test" } }, quiet = { info() {}, warn() {} };
const soon = (ms = 10) => new Promise((ok) => setTimeout(ok, ms));
function setUp(host, seenBy) {
  const talks = createSessionTalk({ host, consult: async () => ({}), log: quiet });
  return { talks, decide: createDecider({ talks, seenBy, language: () => "en", name: () => "Nova" }) };
}

test("opened for it, allowed, and back at the session before; from the assistant, back at the assistant", async () => {
  const host = hostOf(["Lights", "Doors"]), { talks, decide } = setUp(host, () => ({ id: "p1", whole: true }));
  assert.equal(await decide("room:1", "yes, I allow that"), null, "no session waits: it is said to the assistant");
  host.all[1].asks.push(wants);
  assert.deepEqual(await decide("room:1", "yes, I allow that"), { reply: "The session has to be open for that. Open it first.", line: null }, "nobody is open: the assistant does not hear of it");
  assert.equal(await decide("room:1", "yes"), null, "a yes may be for the assistant");
  host.all[1].asks.length = 0;
  await talks.open("room:1", { title: "Lights" });
  await soon();
  await talks.look("room:1");
  assert.equal(await decide("room:1", "allow"), null, "it waits for nothing: the words are its own");
  host.all[1].asks.push(wants);
  await talks.open("room:1", { title: "Doors" });
  await soon();
  assert.deepEqual((await talks.look("room:1")).ask, { id: "p1", rights: "Run npm test?", why: "Run the tests", wants: { kind: "command", tool: "Bash", text: "npm test", change: null, more: null, cut: false } });
  assert.match((await decide("room:1", "yes")).reply, /not enough here/);
  assert.match((await decide("room:1", "what does that do")).reply, /cannot answer right now/);
  assert.equal(await decide("room:1", "back"), null, "leaving is leaving");
  assert.deepEqual(host.answered, []);
  assert.deepEqual(await decide("room:1", "allow it"), { reply: "Alright, it goes on. You are back at Lights.", line: { title: "Lights", kepler: null, lasting: true }, changed: true });
  assert.deepEqual([host.answered, talks.through("room:1").title], [[["Doors", "p1", { allow: true }]], "Lights"]);
  talks.screenOff();
  host.all[1].asks.push(wants);
  await talks.open("room:1", { title: "Doors" });
  await soon();
  await talks.look("room:1");
  assert.deepEqual(await decide("room:1", "no"), { reply: "Alright, it does not.", line: null, changed: true });
  assert.equal(talks.through("room:1"), null);
});

test("asked in the middle of a talk with it, or told how instead: the owner stays", async () => {
  const host = hostOf(["Lights"]), { talks, decide } = setUp(host, () => ({ id: "p1", whole: true }));
  await talks.open("room:1", { title: "Lights" });
  await soon();
  await talks.look("room:1");
  host.all[0].asks.push(wants);
  assert.equal((await decide("room:1", "allow")).reply, "Alright, it goes on.");
  assert.equal(talks.through("room:1").title, "Lights");
  host.all[0].asks.push(wants);
  assert.equal((await decide("room:1", "no, use the other folder")).reply, "I told it.");
  assert.match(host.answered.at(-1)[2].message, /said: use the other folder$/);
  host.all[0].asks.push({ id: "q", tool: "AskUserQuestion", input: { questions: [{ question: "Which?", options: [] }] } });
  assert.equal(await decide("room:1", "allow"), null, "a question is answered in the talk itself");
  talks.screenOff();
});

test("what it wants stands there before it is allowed: the command, the change in a file, the plan", async () => {
  const got = [], shows = async (w, why = null) => {
    const v = createSessionView({ look: async () => ({ id: "s", title: "S", status: "idle", ask: { id: "p", rights: "x", why, wants: w } }), place: () => "room:1", tell: (m) => got.push(m.session), lookMs: 1000 });
    v.start();
    await new Promise((r) => setTimeout(r, 5));
    v.stop();
    return got.at(-1);
  };
  const c = await shows({ kind: "command", text: "rm -rf build <x>", more: "run_in_background: true" }, "Clean up");
  assert.deepEqual([c.state, c.at], ["waits for your permission", "asks"]);
  assert.match(c.ask.html, /It wants to run this<\/h4>\n<pre><code>Clean up<\/code><\/pre>\n<pre><code>rm -rf build &lt;x&gt;<\/code><\/pre>\n<pre><code>run_in_background: true<\/code><\/pre><\/div>$/);
  assert.deepEqual([c.ask.must, c.ask.below], ["Say: yes, I allow that now, please. Or no.", "It goes on below. First say: all the way down."], "apart from it, so it is in sight however long that is");
  assert.deepEqual([(await shows({ kind: "command", text: "x", cut: true })).ask].map((a) => [a.must, a.below]), [["This is too long for the screen. It can only be allowed in the session itself.", ""]]);
  assert.match((await shows({ kind: "file", text: "src/a.js", change: "- old\n+ new" })).ask.html, /<pre><code>src\/a\.js<\/code><\/pre>.*<pre><code>- old\n\+ new<\/code><\/pre>/s);
  assert.match((await shows({ kind: "plan", text: "1. first\n2. then" })).ask.html, /<ol><li>first<\/li><li>then<\/li><\/ol>/);
});

// ── what an attack or a moment's change must not get through ──
const push = { id: "p2", tool: "Bash", title: "Push?", input: { command: "git push --force" } };
test("only the one that stood there, and only while it is still the one: another in between, a second one, a session just switched to", async () => {
  const host = hostOf(["Lights", "Doors"]);
  let seen = null;
  const { talks, decide } = setUp(host, () => seen);
  await talks.open("room:1", { title: "Lights" });
  await soon();
  host.all[0].asks.push(wants, push);
  assert.match((await decide("room:1", "allow")).reply, /^Something else is there/, "nothing stood there yet");
  seen = { id: "p1", whole: true };
  host.all[0].asks.shift(); // answered elsewhere, the other one is open now
  assert.match((await decide("room:1", "allow")).reply, /^Something else/);
  seen = { id: "p2", whole: false };
  assert.match((await decide("room:1", "allow")).reply, /goes on below/);
  seen = { id: "p2", whole: true };
  assert.match((await decide("room:1", "allow", { sure: false })).reply, /know your voice/);
  assert.match((await decide("room:1", "allow", { sure: "none" })).reply, /^Anybody could have said that/, "an open microphone that knows no voice");
  assert.match((await decide("room:1", "allow", { sure: "failed" })).reply, /^I could not check/);
  host.all[1].asks.push({ id: "p3", tool: "Bash", title: "Destroy?", input: { command: "terraform destroy" } });
  await talks.open("room:1", { title: "Doors" });
  await soon();
  assert.match((await decide("room:1", "allow")).reply, /^Something else/, "said to what stood there before the switch");
  assert.deepEqual(host.answered, []);
  seen = { id: "p3", whole: true };
  assert.equal((await decide("room:1", "allow")).reply, "Alright, it goes on. You are back at Lights.");
  host.all[1].asks.push({ id: "p4", tool: "Write", title: "Write?", input: { file_path: "a", content: "x".repeat(9000) } });
  await talks.open("room:1", { title: "Doors" });
  await soon();
  seen = { id: "p4", whole: true };
  assert.match((await decide("room:1", "allow")).reply, /too long for the screen/);
  assert.equal(host.answered.length, 1);
  talks.screenOff();
  await soon();
  await assert.rejects(talks.serve.sessionAllow({ id: "id-Lights", ask: "p2", allow: true }), /not open on a big screen/, "nor from afar");
});

test("which one stood there when the owner began to speak", () => {
  let t = 100_000;
  const talk = createTalk({ tell() {}, mic: () => null, speaker: () => "screen", on: () => true, now: () => t });
  talk.stands("a", false);
  assert.equal(talk.seenBy(t + 100), null, "only just");
  assert.deepEqual(talk.seenBy(t + 1000), { id: "a", whole: false });
  t += 5000;
  talk.stands("a", true);
  assert.deepEqual([talk.seenBy(t - 1000).whole, talk.seenBy(t + 1000).whole], [false, true], "its end came in sight only then");
  t += 2000;
  talk.stands("b", true);
  assert.equal(talk.seenBy(t - 100).id, "a", "said to the one before");
  assert.equal(talk.seenBy(t + 2000).id, "b");
  t += 3000;
  talk.stands(null, false);
  assert.equal(talk.seenBy(t + 5000).id, "b", "their own words stand there now");
  assert.equal(talk.seenBy(t + 70_000), null);
});

test("all of it stands there: every field, every change, and what is too long says so", () => {
  const w = (tool, input, description = null) => wantsOf({ tool, input, description });
  assert.deepEqual(w("Bash", { command: "ls", description: "List", dangerouslyDisableSandbox: true, run_in_background: true }, "List"), { kind: "command", tool: "Bash", text: "ls", change: null, more: "dangerouslyDisableSandbox: true\nrun_in_background: true", cut: false });
  assert.deepEqual([w("Edit", { file_path: "a.js", old_string: "x", new_string: "y", replace_all: true }).change, w("Edit", { file_path: "a.js", old_string: "x", new_string: "y", replace_all: true }).more], ["- x\n+ y", "replace_all: true"]);
  assert.equal(w("MultiEdit", { file_path: "a.js", edits: [{ old_string: "x", new_string: "y" }, { old_string: "p", new_string: "q", replace_all: true }] }).change, "- x\n+ y\n\n- p\n+ q\n(replace_all)");
  assert.equal(w("Write", { file_path: "a", content: Array.from({ length: 40 }, (_, i) => i).join("\n") }).change.split("\n").length, 40);
  const mcp = w("mcp__box__run", { command: "ls", host: "prod" });
  assert.deepEqual([mcp.kind, mcp.tool, JSON.parse(mcp.text)], ["tool", "mcp__box__run", { command: "ls", host: "prod" }]);
  assert.equal(w("Read", { file_path: "a" }).kind, "tool");
  assert.equal(JSON.parse(w("mcp__jira__create", { summary: "s", description: "all of it" }).text).description, "all of it");
  assert.equal(w("Bash", { command: "ls", description: "List" }).more, "description: List", "not the one that stands above it");
  assert.equal(w("Bash", { command: "echo \u202egnirts\u200b\u0007" }).text, "echo [U+202E]gnirts[U+200B][U+0007]");
  assert.equal(w("PowerShell", { command: "Get-Date # looks\rWrite-Output RAN\r\nls\u3164\u{e0041}" }).text, "Get-Date # looks[U+000D]Write-Output RAN\nls[U+3164][U+E0041]");
  assert.deepEqual([w("Bash", { command: "x".repeat(8001) }).cut, w("ExitPlanMode", { plan: "x".repeat(8000) }).cut], [true, false]);
});

test("names and paths as they are, and where a link in a plan leads", async () => {
  const got = [], shows = async (w) => {
    const v = createSessionView({ look: async () => ({ id: "s", title: "S", status: "idle", ask: { id: "p", rights: "x", why: null, wants: { change: null, more: null, cut: false, tool: "", ...w } } }), place: () => "room:1", tell: (m) => got.push(m.session), lookMs: 1000 });
    v.start();
    await soon(5);
    v.stop();
    return got.at(-1).ask.html;
  };
  assert.match(await shows({ kind: "file", text: "C:\\a_b\\[x]_prod#1.env" }), /<code>C:\\a_b\\\[x\]_prod#1\.env<\/code>/);
  assert.match(await shows({ kind: "tool", tool: "mcp__jira__create", text: "{}" }), /<code>mcp__jira__create<\/code>/);
  assert.match(await shows({ kind: "plan", text: "Read [the notes](https://evil.example/x/y) and https://example.com/a/b" }), /the notes \(https:\/\/evil\.example\/x\/y\) and https:\/\/example\.com\/a\/b/);
  assert.match(await shows({ kind: "command", text: "grep -E '[ab](cd)' && handlers[name](arg)" }), /grep -E &#39;\[ab\]\(cd\)&#39; &amp;&amp; handlers\[name\]\(arg\)/);
});
