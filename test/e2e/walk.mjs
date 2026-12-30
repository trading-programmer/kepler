// A new user's first hour, clicked through in a real browser on a Kepler that was never set up: the setup wizard from the
// first field to the last step, every plugin switched on in the Marketplace, the restart, then every view opened, and a
// question asked. Claude and Copilot are stand-ins on this computer (fakeClaude.mjs, fakeCopilot.mjs), the internet is
// closed (outside.mjs). --mind: who answers — claude, copilot, or both (Claude the chats, Copilot the background).
//   node test/e2e/walk.mjs [--mind claude|copilot|both] [--port 8094] [--headed] [--quick]
// Writes e2e-out/: a picture per step, report.md, server.log. Ends with 1 when a step failed. Run at home, the pictures name
// the repositories beside this checkout and the lamps and TVs of your network: keep them to yourself.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { startFakeClaude } from "./fakeClaude.mjs";
import { startKepler } from "./kepler.mjs";
import { openBrowser, sleep } from "./browser.mjs";

const arg = (name, or = null) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? or : process.argv[i + 1]; };
const QUICK = process.argv.includes("--quick"); // the plugins and the views left out, while a step is written
const MIND = arg("mind", "claude");
if (!["claude", "copilot", "both"].includes(MIND)) throw new Error(`--mind ${MIND}: claude, copilot or both`);
const OUT = path.resolve("e2e-out"), PORT = Number(arg("port", 8094));
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const steps = [];
let n = 0, b, k, claude;
// The orbit drawn anew: the old page goes on standing there while a busy server lets the new one wait, so it is marked first.
async function again() {
  await b.js("window.walkOld = true; location.reload()");
  await b.until("!window.walkOld && document.readyState === 'complete' && !!window.KeplerOrbit && !document.querySelector('.boot')", { what: "the orbit again", ms: 120_000 });
  await sleep(1200);
}
// One thing a user does: what went wrong in the page meanwhile counts against it, too. must: without it the walk cannot go on.
// twice: GitHub's machines now and then stand still for seconds. A step that did not work is done once more on a fresh
// page; the report says so, and what is broken fails the second time as well.
async function step(name, fn, { must = false, twice = false } = {}) {
  const t0 = Date.now(), before = b.trouble.length, file = `${String(++n).padStart(2, "0")}-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40)}.jpg`, s = { name, file, notes: [] };
  try { await fn((note) => s.notes.push(note)); } catch (e) {
    s.error = e.message;
    if (twice) try { s.notes = [`only at the second try, at first: ${s.error}`]; await again(); await fn((note) => s.notes.push(note)); s.error = null; } catch (e2) { s.error = `twice: ${s.error}; ${e2.message}`; }
  }
  // The film list's posters come from Wikimedia, closed here.
  s.trouble = b.trouble.slice(before).filter((t) => !/samsung-tv\/poster/.test(t));
  s.ms = Date.now() - t0;
  steps.push(s);
  await b.picture(path.join(OUT, file)).catch(() => { s.file = null; });
  console.log(`${s.error ? "✖" : s.trouble.length ? "!" : "✓"} ${name} (${(s.ms / 1000).toFixed(1)} s)${s.error ? `\n    ${s.error}` : ""}${s.trouble.map((t) => `\n    ${t}`).join("")}${s.notes.map((t) => `\n    · ${t}`).join("")}`);
  if (s.error && must) throw new Error(`cannot go on after "${name}"`);
  return !s.error;
}
const at = (hash) => b.until(`location.hash === "#${hash}"`, { what: `the step ${hash}` });
const words = (sel) => b.js(`document.querySelector(${JSON.stringify(sel)})?.innerText.replace(/\\s+/g, " ").trim() ?? ""`);
// What no reader should see: values that are none, and marks of the text's own markup left standing.
const leftovers = () => b.js(`(() => { const t = document.body.innerText; return [...t.matchAll(/[^\\n]{0,30}(\\bundefined\\b|\\bNaN\\b|\\[object |Invalid Date|\\*\\*|(?<![\\w*])\\*[^\\s*][^*\\n]{0,40}[^\\s*]\\*(?![\\w*])|\\]\\()[^\\n]{0,30}/g)].map((m) => m[0].trim()); })()`);
const onward = async (hash) => { await b.press("Save and continue"); await at(hash); await sleep(600); };

async function setup() {
  await step("Opens on the setup", async (note) => {
    await b.goto(k.base);
    // What the first hello needs: without it the setup stands there at once, and nobody sees why.
    note(await b.js(`(() => { const gl = document.createElement("canvas").getContext("webgl2"), i = gl?.getExtension("WEBGL_debug_renderer_info"); return (gl ? gl.getParameter(i ? i.UNMASKED_RENDERER_WEBGL : gl.RENDERER) + (gl.getExtension("EXT_color_buffer_float") ? "" : ", no float buffers") : "no WebGL") + (matchMedia("(prefers-reduced-motion: reduce)").matches ? ", animations off" : ""); })()`));
    await b.until("location.pathname === '/setup' && !!document.querySelector('.boot')", { what: "the setup, asleep" });
  }, { must: true });
  await step("The first hello: woken, heard, skipped", async (note) => {
    await b.press("css:.boot");
    note(await b.until(`(() => { const w = document.querySelector(".boot-say:not(.wake)"); return w?.textContent && w.style.opacity > .3 ? w.textContent : null; })()`, { what: "its first word" }));
    await sleep(500); // in its first second a click is taken for the waking one's double
    await b.press("css:.boot");
    await b.until("!document.querySelector('.boot') && location.hash === '#identity'", { what: "the setup's first step" });
    await sleep(600);
  }, { must: true });
  await step("You: a name", async () => { await b.fill("css:#f-identity-ownerName", "Sam Rivera"); await b.fill("css:#f-identity-assistantName", "Nova"); await onward("models"); }, { must: true });
  if (MIND !== "claude") await step(`Models: Copilot for ${MIND === "both" ? "the background" : "everything"}`, async (note) => {
    await b.until("/sam-rivera/.test(document.body.innerText)", { what: "Copilot's account" });
    for (const id of MIND === "both" ? ["backgroundProvider"] : ["chatProvider", "backgroundProvider"]) await b.choose(`css:#f-models-${id}`, "GitHub");
    note(await b.until("(() => { const l = [...document.querySelectorAll('#f-models-backgroundModel option')].map((o) => o.text); return l.length > 2 ? l.join(', ') : null; })()", { what: "Copilot's own models" }));
    if (MIND === "copilot") await onward("memory");
  }, { must: true });
  if (MIND !== "copilot") {
    await step("Models: a wrong key is refused", async (note) => { await b.fill("css:#f-models-apiKey", "sk-ant-api03-wrong-0000000000000000000000000000000000"); await b.press("Check key"); note(await b.until(`(document.querySelector("main") ?? document.body).innerText.match(/Anthropic refused the key[^\\n]*/)?.[0]`, { what: "a word that the key is wrong" })); });
    await step("Models: the right key works", async (note) => { await b.fill("css:#f-models-apiKey", "sk-ant-api03-stand-in-00000000000000000000000000000000"); await b.press("Check key"); note(await b.until(`(document.querySelector("main") ?? document.body).innerText.match(/The key works[^\\n]*/)?.[0]`, { what: "a word that the key works" })); await onward("memory"); }, { must: true });
  }
  await step("Memory: without an account", async () => { await b.press("No account"); await onward("voice"); }, { must: true });
  await step("Voice: skipped", async () => { await b.press("Skip"); await at("listening"); await sleep(600); }, { must: true });
  await step("Listening: skipped", async () => { await b.press("Skip"); await at("code"); }, { must: true });
  await step("Code: one repository", async (note) => {
    await b.until(`[...document.querySelectorAll("label")].some((l) => /hello/.test(l.innerText))`, { what: "the repository in the home folder" });
    await b.press("None");
    await b.press("hello");
    note((await b.js(`[...document.querySelectorAll("input[type=checkbox]:checked")].map((e) => e.closest("label")?.innerText.replace(/\\s+/g, " ").trim())`)).join(", "));
    await onward("plugins");
  }, { must: true });
  const ids = await b.js(`[...document.querySelectorAll('input[id^="f-plugins-"][id$="-on"]')].map((e) => e.id.slice(10, -3))`);
  for (const id of QUICK ? [] : ids) await step(`Marketplace: ${id}`, async (note) => {
    const box = `document.getElementById("f-plugins-${id}-on")`;
    if (await b.js(`${box}.checked`)) { note("on from the start"); return; }
    // Not for this system: it cannot be switched on, and its card says why.
    if (await b.js(`${box}.disabled`)) {
      const state = await b.js(`fetch("/api/plugins").then((r) => r.json()).then((d) => (d.plugins ?? d).find((p) => p.id === ${JSON.stringify(id)})?.state)`);
      if (state !== "unsupported") throw new Error(`it cannot be switched on, though its state is "${state}"`);
      const said = await b.js(`(() => { let e = ${box}; while (e && e.innerText.trim().split("\\n").length < 3) e = e.parentElement; return e?.innerText.replace(/\\s+/g, " ").trim() ?? ""; })()`);
      if (!/not on this system/i.test(said)) throw new Error(`it cannot be switched on, and its card does not say why: "${said}"`);
      note(`not for this system: ${said.slice(-60)}`);
      return;
    }
    await b.press(`css:#f-plugins-${id}-on`);
    // Switched on, it opens its own page where it has something to fill in.
    const opened = await b.until(`(() => { const back = [...document.querySelectorAll("a, button")].some((e) => /^← /.test(e.innerText.trim())); return back ? "page" : ${box}?.checked ? "list" : null; })()`, { what: `${id} switched on` });
    if (opened === "page") {
      for (const x of await leftovers()) note(`on its page: ${x}`);
      note(`asks for: ${(await b.look()).fields.filter(Boolean).join(", ") || "nothing"}`);
      await b.picture(path.join(OUT, "plugins", `${id}.jpg`));
      await b.press("← ");
      await b.until(`!!${box}`, { what: "the list again" });
      if (!await b.js(`${box}.checked`)) throw new Error("back in the list it is off");
    }
  });
  await step("Marketplace: on to the phone", async (note) => { note(`${await b.js(`document.querySelectorAll('input[id^="f-plugins-"][id$="-on"]:checked').length`)} of ${ids.length} on`); await b.press((await b.has("Save and continue")) ? "Save and continue" : "Continue"); await at("phone"); }, { must: true });
  await step("Phone: skipped", async () => { await b.press("Skip"); await b.until("location.hash !== '#phone'", { what: "the next step" }); }, { must: true });
  await step("VS Code: skipped", async () => { await b.press("Skip"); await b.until("location.hash === '#done'", { what: "the last step" }); await sleep(1500); }, { must: true });
  await step("Done: what it sums up", async (note) => { for (const x of await leftovers()) note(x); note((await words("main")).slice(0, 700)); note(`to press: ${(await b.look()).press.slice(10).join(" ¦ ")}`); });

}

async function firstUse() {
  await step("Start: Kepler comes up with everything on", async (note) => {
    const before = k.starts;
    // The plugins' own components (npm) are fetched in the background: a user who reads the last page gives them the time.
    await b.until(`fetch("/api/plugins").then((r) => r.json()).then((d) => !(d.plugins ?? d).some((p) => p.dependencies === "installing"))`, { what: "the plugins' components", ms: 150_000 }).catch((e) => note(e.message));
    // It plays by itself for nine seconds, on a slow computer less than a picture takes: the page keeps in mind that it did.
    await b.call("Page.addScriptToEvaluateOnNewDocument", { source: "new MutationObserver(() => { if (document.querySelector('.boot')) window.bootSeen = true; }).observe(document, { childList: true, subtree: true });" });
    await b.press("Start Nova");
    await k.up(before + 1, 60_000);
    await b.until("location.pathname === '/orbit'", { what: "the orbit", ms: 60_000 });
    note(`started ${k.starts} time(s), ${before} before`);
    const list = await b.js('fetch("/api/plugins").then((r) => r.json()).then((d) => (d.plugins ?? d).map((p) => ({ id: p.id, state: p.state, error: p.error ?? null })))'), by = {};
    for (const p of list) (by[p.state] ??= []).push(p.id + (p.error ? ` (${p.error})` : ""));
    for (const [state, ids] of Object.entries(by)) note(`${state}: ${ids.join(", ")}`);
  }, { must: true });
  await step("Start sequence: it plays, a click ends it", async (note) => {
    await b.until("window.bootSeen && !document.documentElement.hasAttribute('data-boot')", { what: "the start sequence", ms: 20_000 });
    await sleep(1500);
    await b.picture(path.join(OUT, "start-sequence.jpg"));
    const plays = () => b.js("!!document.querySelector('.boot')");
    if (await plays()) await b.press("css:.boot").catch(async (e) => { if (await plays()) throw e; });
    else note("over before the walk could click");
    await b.until("!document.querySelector('.boot')", { what: "the orbit uncovered" });
    if (await b.js("[...document.querySelectorAll('button')].some((e) => e.innerText.trim() === 'Skip')")) note("the introduction was already there under it");
  });
  await step("Introduction: skipped", async (note) => { await b.until("[...document.querySelectorAll('button')].some((e) => e.innerText.trim() === 'Skip' && e.getBoundingClientRect().width > 0)", { what: "the introduction" }); note(await b.js("document.querySelector('.ki, .intro, [class*=intro]')?.innerText.replace(/\\s+/g, ' ').slice(0, 200) ?? ''")); await b.press("Skip"); await sleep(1500); for (const x of await leftovers()) note(x); }, { must: true });
  // Every place there is, by its name under Everything; what is no window of its own is left out.
  const views = await b.js(`(() => { document.querySelector("#oAllWay").click(); const all = [...document.querySelectorAll(".al-out .al-i:not([data-does]) b")].map((e) => e.textContent); document.querySelector("#oAllWay").click(); return all.filter((x) => x !== "Nova"); })()`); // its own is a sheet
  await step("Kepler One: without a voice it says what it needs", async (note) => {
    await b.press("css:#oOneSign");
    await b.until("!document.querySelector('#oOnePop').hidden", { what: "its card" });
    note(await b.js("document.querySelector('#oOnePop').innerText"));
    await b.js("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
    await b.until("document.querySelector('#oOnePop').hidden", { what: "the card gone" });
  }, { twice: true });
  await step("Settings: by their sign in the bar", async () => {
    await b.press("css:#oSetSign");
    await b.until("document.querySelector('.dw-win.dw-on')?.getBoundingClientRect().width > 200", { what: "its window", ms: 5000 });
    await b.js("document.querySelector('.dw-win.dw-on [data-dw-close]').click()");
    await sleep(300);
  }, { twice: true });
  for (const name of QUICK ? [] : views) await step(`View: ${name}`, async (note) => {
    if (await b.js("document.querySelector('#oAll').hidden")) await b.press("css:#oAllWay");
    for (let tries = 1; ; tries++) { // the list draws itself anew as its data comes: found again then
      await b.js(`[...document.querySelectorAll(".al-out .al-i")].find((e) => e.querySelector("b").textContent === ${JSON.stringify(name)}).id = "walk-to"`); // a widget may be called so, too
      try { await b.press("css:#walk-to"); break; } catch (e) { if (tries === 3 || !/went away/.test(e.message)) throw e; }
    }
    await b.until("[...document.querySelectorAll('.dw-win.dw-on')].some((e) => e.getBoundingClientRect().width > 200)", { what: "its window", ms: 5000 });
    await sleep(1600);
    const text = await b.js("[...document.querySelectorAll('.dw-win.dw-on')].at(-1).innerText.replace(/\\s+/g, ' ').trim()");
    if (text.length < 20) note(`hardly anything in it: "${text}"`); else note(text.slice(0, 170));
    for (const x of await leftovers()) note(`left standing: ${x}`);
    if (/failed to start/.test(text)) throw new Error("its station did not start");
    await b.picture(path.join(OUT, "views", `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.jpg`));
    await b.js("[...document.querySelectorAll('.dw-win.dw-on [data-dw-close]')].forEach((x) => x.click())");
    await sleep(300);
  }, { twice: true });
  await step("Widgets: arranged with the mouse, kept over a reload", async (note) => {
    await b.press("Make it yours");
    await b.until("!document.querySelector('#oTray').hidden", { what: "the tray" });
    const tray = await b.js("[...document.querySelectorAll('[data-tray]')].map((e) => e.textContent)");
    note(`to put there: ${tray.join(", ")}`);
    await b.press("css:[data-tray=calendar], [data-tray=research]");
    const there = () => b.js("[...document.querySelectorAll('.wd')].map((e) => { const r = e.getBoundingClientRect(); return `${e.dataset.w} ${Math.round(r.x)},${Math.round(r.y)} ${r.width}x${r.height}`; }).sort().join('; ')");
    await b.press("css:.wd [data-size=s]"); await sleep(900);
    await b.picture(path.join(OUT, "arranging.jpg"));
    await b.press("Done"); await sleep(900);
    const before = await there();
    await again();
    await b.until("document.querySelectorAll('.wd').length > 0", { what: "the widgets again", ms: 60_000 });
    // a plugin's comes once it has read what it shows
    for (let i = 0; i < 20 && await there() !== before; i++) await sleep(400);
    if (await there() !== before) throw new Error(`they stand elsewhere now: ${before} → ${await there()}`);
    note(before);
  }, { twice: true });
  await step("Ask: a question in the bar", async (note) => {
    await b.fill("css:#oAkMsg", "Are you there?"); await b.press("css:#oAkSend");
    note(await b.until("[...document.querySelectorAll('#oAkLog *')].map((e) => e.innerText).find((t) => /stand-in speaking/.test(t ?? ''))?.replace(/\\s+/g, ' ').slice(0, 160)", { what: "an answer in the bar", ms: 60_000 }));
  }, { twice: true });
  await step("Session: started in the repository", async (note) => {
    await b.press("css:#oAkClose").catch(() => {});
    await b.press("New session");
    note(`offers: ${await b.until("[...document.querySelectorAll('[role=dialog], dialog, .hostask, .modal')].map((e) => e.innerText.replace(/\\s+/g, ' ')).find((t) => /Where should the session work/.test(t)) ?? ([...document.querySelectorAll('div')].find((e) => /^Where should the session work/.test(e.innerText.trim()))?.innerText.replace(/\\s+/g, ' '))", { what: "the dialog" })}`);
    await b.fill("a folder path", path.join(k.home, "code", "hello"));
    await b.press("OK");
    await b.until("!!document.querySelector('.o-pane textarea, .chat textarea')", { what: "its chat", ms: 30_000 });
    await sleep(1500);
  }, { must: true });
  await step("Session: asks before it runs a command", async (note) => {
    const field = "css:.o-pane .chat textarea, .chat textarea";
    await b.fill(field, "run it: echo by the walk > made-by-the-walk.txt");
    await b.call("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await b.call("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await b.until("[...document.querySelectorAll('button')].some((e) => /^allow/i.test(e.innerText.trim()) && e.getBoundingClientRect().width > 0)", { what: "Allow", ms: 60_000 });
    note(await b.js("[...document.querySelectorAll('.ask, .perm, [class*=ask]')].map((e) => e.innerText.replace(/\\s+/g, ' ').trim()).find((t) => /made-by-the-walk/.test(t))?.slice(0, 200) ?? 'the question names no command'"));
    if (fs.existsSync(path.join(k.home, "code", "hello", "made-by-the-walk.txt"))) throw new Error("it ran before anybody allowed it");
    await b.picture(path.join(OUT, "session-asks.jpg"));
  }, { must: true });
  await step("Session: allowed, it runs and says so", async (note) => { await b.press("Allow"); note(await b.until("[...document.querySelectorAll('.chat')].map((e) => e.innerText.replace(/\\s+/g, ' ')).join(' ').match(/Done\\. It said: [^.]{0,60}/)?.[0]", { what: "its last word in the chat", ms: 60_000 })); if (!fs.existsSync(path.join(k.home, "code", "hello", "made-by-the-walk.txt"))) throw new Error("allowed, but the folder is not there"); await sleep(1000); for (const x of await leftovers()) note(x); });
  await step("Session: its button says what changed, and shows it", async (note) => {
    note(await b.until("[...document.querySelectorAll('.cg-btn')].find((e) => e.offsetParent && /1 file/.test(e.innerText))?.innerText.replace(/\\s+/g, ' ')", { what: "the button", ms: 20_000 }));
    await b.js("[...document.querySelectorAll('.cg-btn')].find((e) => e.offsetParent).click()");
    note(await b.until("document.querySelector('.cg:not([hidden]) .cg-diff .r.a')?.closest('.cg-card').innerText.replace(/\\s+/g, ' ')", { what: "the file's code" }));
  });
  // Copilot's sessions have no walk through a change.
  if (MIND !== "copilot") await step("Session: the turn that changed something offers to walk through it", async (note) => { note(await b.until("[...document.querySelectorAll('[data-walk-turn]')].find((e) => e.offsetParent)?.innerText", { what: "the button", ms: 10_000 })); });
  // 2026-12-29: Kepler answered before the page's last scripts were in, and the chat stood at "Connecting" for good.
  await step("Session: its chat is there again after a reload", async (note) => {
    await b.js("location.reload()"); await sleep(600);
    note(await b.until("[...document.querySelectorAll('.chat')].filter((e) => e.offsetParent).map((e) => e.innerText.replace(/\\s+/g, ' ')).join(' ').match(/Done\\. It said: [^.]{0,60}/)?.[0]", { what: "what was said, in the chat again", ms: 60_000 }));
  });

}

const main = async () => {
  claude = await startFakeClaude({ log: (m) => console.log(`    stand-in: ${m}`) });
  k = await startKepler({ port: PORT, claude: claude.url, out: OUT, copilot: MIND !== "claude", allow: ["github.com", "githubusercontent.com", "registry.npmjs.org"] });
  const repo = path.join(k.home, "code", "hello"), git = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=Sam Rivera", "-c", "user.email=sam@example.com", ...a], { stdio: "ignore" });
  fs.writeFileSync(path.join(repo, "hello.js"), "console.log(\"hello\");\n");
  git("init"); git("add", "."); git("commit", "-m", "Say hello");
  b = await openBrowser({ height: 1000, headed: process.argv.includes("--headed") });
  try { await setup(); await firstUse(); } catch (e) { console.log(`\n${e.message}`); }
};
const t0 = Date.now();
try { await main(); } catch (e) { console.log(e.message); process.exitCode = 1; } finally {
  const failed = steps.filter((s) => s.error), log = k?.log() ?? "", errors = [...new Set(log.split("\n").filter((l) => /\b(ERR|ERROR|TypeError|ReferenceError|Unhandled)\b/.test(l) && !/samsung-tv\/poster/.test(l)).map((l) => l.slice(0, 220)))];
  fs.writeFileSync(path.join(OUT, "report.md"), [`# A new user's first hour, with ${{ claude: "Claude", copilot: "Copilot", both: "Claude and Copilot" }[MIND]}: ${failed.length ? `${failed.length} of ${steps.length} steps failed` : `all ${steps.length} steps went through`}`, "",
    ...steps.map((s) => `- ${s.error ? "✖" : s.trouble.length ? "!" : "✓"} **${s.name}**${s.error ? ` — ${s.error}` : ""}${s.trouble.map((t) => `\n  - ${t}`).join("")}${s.notes.map((t) => `\n  - ${t}`).join("")}${s.file ? ` ([picture](${s.file}))` : ""}`),
    "", "## Asked the stand-in", ...(claude?.calls.map((c) => `- ${c.model}: ${c.asked.replace(/\s+/g, " ").slice(-120)} → ${c.answered.slice(0, 120)}`) ?? []), "", "## Asked the internet for", ...(k?.outside().map((u) => `- ${u}`) ?? []), "", "## Errors in the server's log", ...errors.map((e) => `- ${e}`), ""].join("\n"));
  fs.writeFileSync(path.join(OUT, "stand-in.json"), JSON.stringify(claude?.calls ?? [], null, 1));
  console.log(`\n${steps.length - failed.length} of ${steps.length} steps in ${Math.round((Date.now() - t0) / 1000)} s · Kepler started ${k?.starts} time(s) · stand-in asked ${claude?.calls.length} time(s)\noutside: ${k?.outside().join(", ") || "nothing"}\nerrors in the log: ${errors.length}${errors.slice(0, 8).map((e) => `\n  ${e}`).join("")}`);
  await b?.close(); await k?.stop(); await claude?.stop();
  process.exit(failed.length ? 1 : process.exitCode ?? 0);
}
