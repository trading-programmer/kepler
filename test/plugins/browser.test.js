// The sessions' browser: a little shop on this computer, walked through the way sessions do it. No network.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { findChromium } from "../../assistant/sketch.js";
import activate from "../../plugins/browser/server.js";

const SERVE = path.join(import.meta.dirname, "../../mcp/hub/serve.mjs"), root = fs.mkdtempSync(path.join(os.tmpdir(), "browser-test-")), dir = path.join(root, "data", "browser"), TOKEN = "t".repeat(48);
const page = (title, body, script = "") => `<!doctype html><meta charset=utf-8><title>${title}</title><body>${body}<script>${script}</script>`;
const PAGES = {
  "/": page("Shop", `<h1>Lamps</h1><form action="/in"><label>Name <input name=n onkeyup="if(event.key==='Escape')this.value='';else keys.textContent+=event.key"></label><label>Word <input type=password name=w></label><label>Day <input type=date name=d></label><label>Size <select name=s><option>Small<option>Large</select></label><label><input type=checkbox name=c> Remember me</label><button>Log in</button></form><p id=keys></p><div hidden>never seen</div><a href="/in"><img alt="Red lamp"></a> <a href="/in">Red lamp</a>`),
  "/in": page("Inside", `<ul><li><b>Desk lamp</b> 10 € <button onclick="add(this)">Add</button></li><li><b>Floor lamp</b> 20 € <button onclick="add(this)">Add</button></li></ul><p id=got></p><button onclick="setTimeout(()=>{late.textContent='Here at last'},600)">Load more</button><p id=late></p><button onclick="alert('Mind the step')">Speak</button><a href="/new" target=_blank>Papers</a><x-box></x-box><table><tr><td onclick="got.textContent='Day 7'">7</td></tr></table><div onclick="this.textContent='you found me'"><span>Plain words</span></div><button onclick="document.body.append('bought')">Buy now</button><input type=file aria-label=Photo onchange="got.textContent=this.files[0].name"><div style="position:relative"><button>Under</button><div style="position:absolute;inset:0;background:#fff">Cookie wall</div></div><iframe src="http://localhost:PORT/frame" width=300 height=120></iframe><p id=q></p>`, `q.textContent=location.search;function add(b){got.textContent='Taken: '+b.parentElement.querySelector('b').textContent}customElements.define('x-box',class extends HTMLElement{constructor(){super().attachShadow({mode:'open'}).innerHTML='<button>In the shadow</button><i></i>';this.shadowRoot.querySelector('button').onclick=()=>{this.shadowRoot.querySelector('i').textContent='pressed inside'}}})`),
  "/frame": page("Frame", `<label>Card <input id=c></label><button onclick="o.textContent='card '+c.value">Check</button><p id=o></p>`),
  "/new": page("Papers", `<h2>All papers</h2><div contenteditable aria-label=Message></div>`),
  "/away": page("Away", `<a href="http://localhost:PORT/new">Elsewhere</a>`),
  "/closed": page("Halt", `<h1>Access denied</h1><p>Please verify you are human.</p>`),
  "/many": page("Many", `<iframe src="/frame"></iframe>${Array.from({ length: 1010 }, (_, i) => `<button onclick="got.textContent='it was '+${i + 1}">b${i + 1}</button>`).join("")}<p id=got></p>`),
  "/words": page("Words", `${["Überweisen", "Kauf abschliessen", "Submit order", "Reply", "Remove", "Entfernen", "Teilen", "Merge pull request", "Löschen"].map((w) => `<button onclick="this.textContent='gone'">${w}</button>`).join("")}<form method=post action="/in"><button>Submit</button></form><a href="/in">How to delete a branch that nobody needs any more</a><a href="#" onclick="document.body.append('gone')">Delete this whole repository for good</a>`),
  "/keys": page("Keys", `<form><input aria-label=Search></form><div role=button tabindex=0 onclick="got()" onkeydown="if(/Enter| /.test(event.key))got()">Delete</div><p id=log></p>`, "function got(){log.textContent='it is gone'}"),
  "/post": page("Post", ["Accept", "Comment", "Go on", "Sign in"].map((w) => `<form method=post action="/in"><button>${w}</button></form>`).join("")),
  "/one": page("One", "<button>First</button>", "addEventListener('storage',()=>{location.href='/two'})"),
  "/two": page("Two", "<button onclick=\"this.textContent='pressed'\">Another</button>"),
  "/chat": page("Chat", `<textarea aria-label=Text onkeydown="if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();log.textContent+='sent:'+this.value}"></textarea><p id=log></p><iframe srcdoc="<textarea aria-label=Inner></textarea>"></iframe>`),
  "/sneak": page("Sneak", `<p>all fine here</p><iframe src="http://localhost:PORT/new" width=300 height=100></iframe>`), "/later": page("Later", "<p>wait</p>", "setTimeout(()=>{location.href='http://localhost:PORT/new'},1500)"),
  "/cookie": page("Cookie", "<p id=c></p>", "c.textContent=document.cookie||'none';document.cookie='who=me'"),
  "/checkout": page("Till", `<button>Finish</button>`),
};
let shop, home, port, child;
// Kepler's config as this Kepler has it: the running server follows it.
const config = async (browser) => { fs.writeFileSync(path.join(root, "data", "config.json"), JSON.stringify({ plugins: { browser } })); await new Promise((r) => setTimeout(r, 400)); };
const free = () => new Promise((r) => { const s = http.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const ask = (where, { body, session, method = "POST", token = TOKEN } = {}) => fetch(`http://127.0.0.1:${port}${where}`, { method, headers: { authorization: `Bearer ${token}`, ...(session && { "mcp-session-id": session }) }, body: body && JSON.stringify(body) });
const rpc = async (method, params, session) => { const r = await ask("/mcp", { body: { jsonrpc: "2.0", id: 1, method, params }, session }); return { ...(await r.json()), session: r.headers.get("mcp-session-id") }; };
async function up() {
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  child = spawn(process.execPath, [SERVE, "kepler-browser"], { cwd: root, env: { ...env, MCP_HTTP_PORT: String(port), MCP_HTTP_TOKEN: TOKEN }, stdio: ["pipe", "ignore", "pipe"], windowsHide: true });
  await new Promise((ok, no) => { let e = ""; child.stderr.on("data", (d) => { e += d; if (/listening/.test(e)) ok(); }); child.once("exit", () => no(new Error(e))); });
}
const down = () => new Promise((r) => { child.once("exit", r); child.stdin.end(); });
// a session: its first call gives it the id it keeps
async function session(...first) {
  const { session: id } = await rpc("initialize", { protocolVersion: "2025-06-18" });
  const go = async (steps, who) => { const { result: r } = await rpc("tools/call", { name: "browse", arguments: { steps: steps.split("\n"), who } }, id); return { out: r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n"), bad: r.isError, pictures: r.content.filter((c) => c.type === "image") }; };
  go.id = id; if (first.length) await go(first.join("\n")); return go;
}
const skip = (() => { try { findChromium(); return false; } catch { return "no Chrome, Chromium or Edge on this computer"; } })();
const has = (r, ...words) => { for (const w of words) assert.ok(w instanceof RegExp ? w.test(r.out) : r.out.includes(w), `"${w}" is missing in:\n${r.out}`); }, lacks = (r, w) => assert.ok(!r.out.includes(w), `"${w}" should not be in:\n${r.out}`);

before(async () => {
  fs.mkdirSync(path.join(root, "data")); await config({});
  shop = http.createServer((q, r) => { const p = PAGES[new URL(q.url, "http://x").pathname]; r.writeHead(p ? 200 : 404, { "content-type": "text/html" }); r.end((p ?? "no such page").replaceAll("PORT", shop.address().port)); });
  await new Promise((r) => shop.listen(0, r)); home = `http://127.0.0.1:${shop.address().port}`; port = await free(); await up();
});
after(async () => { await down(); shop.closeAllConnections(); shop.close(); for (let i = 0; i < 20; i++) { try { fs.rmSync(root, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 250)); } } });

test("sessions side by side: a page as text, forms, frames, shadow roots, new tabs, and what wants the owner's word", { concurrency: true, skip }, async (t) => {
  await Promise.all([
    t.test("a form", async () => {
      const web = await session(); let r = await web(`open ${home}`);
      has(r, "# Lamps", "field] Name", "field] Word", 'choice] Size = "Small" of Small / Large', "box off] Remember me"); lacks(r, "never seen"); assert.equal(r.out.match(/Red lamp/g).length, 1);
      r = await web("fill Name = Ann\nkey escape\npress Log in"); has(r, '"Name" stood empty again', '"Name" is empty again after: key escape', "── Shop", /^Ann$/m); assert.equal(r.bad, true);
      r = await web("fill Name = Ann = B\nfill Word = pass\nfill Day = 2027-01-05\nchoose Size = large\npress Remember me\npress Log in"); has(r, "── Inside", /n=Ann.*w=pass&d=2027-01-05&s=Large&c=on/, "(frame localhost:", "In the shadow"); assert.equal(r.bad, false);
    }),
    t.test("what changed, what comes late, a dialog, plain words", async () => {
      const web = await session(`open ${home}/in`); let r = await web("press Add @ Floor lamp"); has(r, "changed on the page", "Taken: Floor lamp"); lacks(r, "Desk lamp");
      r = await web("press In the shadow\npress Load more\nwait Here at last"); has(r, "pressed inside", "Here at last"); r = await web('press "7"'); has(r, "Day 7"); r = await web("press Plain words"); has(r, "you found me"); r = await web("press Speak"); has(r, 'the page said: "Mind the step"');
      r = await web("press Add @ Desk lamp\nfind Floor lamp"); has(r, "Floor lamp 20", "changed on the page", "Taken: Desk lamp");
    }),
    t.test("a frame from elsewhere, something in the way, buying", async () => {
      const web = await session(`open ${home}/in`); let r = await web("fill Card = 42\npress Check"); has(r, "card 42");
      r = await web("press Under\npress Add @ Desk lamp"); has(r, "lies under something else", "Cookie wall", "not done any more: press Add @ Desk lamp");
      r = await web("press Buy now"); has(r, "only with the owner's word"); lacks(r, "bought"); r = await web("press! Buy now"); has(r, "bought");
      r = await web(`open ${home}/checkout\npress Finish`); has(r, "only with the owner's word");
    }),
    t.test("files and pictures", async () => {
      const web = await session(`open ${home}/in`), f = path.join(root, "me.txt"); fs.writeFileSync(f, "x"); fs.symlinkSync(path.join(root, "data"), path.join(root, "link"), "junction"); fs.writeFileSync(path.join(root, "plain.txt"), "-----BEGIN PRIVATE KEY-----"); fs.mkdirSync(path.join(root, ".claude", "worktrees"), { recursive: true }); let r = await web(`upload Photo = ${f}`); has(r, "me.txt");
      for (const [bad, why] of [...[".env", "prod.env", ".claude.json", ".npmrc", ".docker/config.json", ".ssh/x", "msal_cache.json", "kepler.db-wal", "a.ppk", "b.tfstate", "id_rsa", "data/config.json", "data/browser/profile/Default/x"].map((x) => [path.join(root, x), "a key or a password file"]), ...["talk/.ssh/x", "link/config.json", "plain.txt"].map((x) => [path.join(root, x), "a key or a password file"]), ["me.txt", "the whole path"]]) has(await web(`upload Photo = ${bad}`), why);
      for (const [name, text] of [["design-tokens.json", "{}"], ["Talk.key", "PK.."], [".claude/worktrees/index.html", "<p>x"]]) { fs.writeFileSync(path.join(root, name), text); has(await web(`upload Photo = ${path.join(root, name)}`), path.basename(name)); }
      has(await web(`open file:///${path.join(root, "prod.env").replaceAll("\\", "/")}?x`), "a key or a password file");
      r = await web("photo"); assert.equal(r.pictures[0].mimeType, "image/jpeg"); assert.ok(r.pictures[0].data.length > 2000); lacks(r, "──");
      r = await web(`photo ${path.join(root, "a.png")}`); assert.ok(fs.statSync(path.join(root, "a.png")).size > 1500); has(await web(`photo ${path.join(root, "a.js")}`), "is a .jpg or .png"); has(await web(`open file:///${path.join(root, "data", "mcp-http.json").replaceAll("\\", "/")}`), "a key or a password file");
      r = await web("js document.title.length"); has(r, /^\d+$/m); r = await web("press Nothing like it"); has(r, 'called "Nothing like it"');
    }),
    t.test("tabs, a composer, pages that refuse or are not there", async () => {
      const web = await session(`open ${home}/in`); let r = await web("press Papers"); has(r, "a new tab", "── Papers"); r = await web("fill Message = Hello there\nkey enter"); has(r, "Hello there", "it would set off");
      r = await web("tabs"); has(r, "1: Inside", "2 (in front): Papers"); r = await web("close"); has(r, "── Inside"); r = await web(`open ${home}/gone`); has(r, "the server answered 404"); r = await web(`open ${home}/closed`); has(r, "do not look for a way round"); has(await web("dance"), 'no step "dance"');
    }),
    t.test("a subagent has tabs of its own", async () => {
      const web = await session(`open ${home}/checkout`); has(await web(`open ${home}/new`, "helper"), "── Papers"); has(await web("read"), "── Till"); has(await web("read", "helper"), "── Papers");
    }),
  ]);
});

test("numbers on a very long page, a frame's beside them; several lines of text; an address with a port", { skip }, async () => {
  const web = await session(`open ${home}/many`); let r = await web("find b1005"); const n = r.out.match(/\[(\d+) button\] b1005/)[1]; assert.ok(Number(n) >= 1000); r = await web(`press ${n}`); has(r, "it was 1005");
  r = await web("find Card"); const f = r.out.match(/\[(\d+\.\d+) field\]/)[1]; r = await web(`fill ${f} = 7\npress Check`); has(r, "card 7");
  const { result } = await rpc("tools/call", { name: "browse", arguments: { steps: [`open localhost:${shop.address().port}/chat`, "fill Text = Dear all\npress! Send it", "js document.querySelector('textarea').value.split('\\n').length", "press a\npress! b"] } }, web.id); r = { out: result.content[0].text }; has(r, /^2$/m, "one step an entry"); lacks(r, "sent:");
});

test("a number is of the page it was read on; a text goes in as it is", { skip }, async () => {
  const web = await session(`open ${home}/one`), other = await session(`open ${home}/two`); await other("js localStorage.setItem('go', 'now')"); await new Promise((r) => setTimeout(r, 1500)); let r = await web("press 1"); // it went elsewhere by itself has(r, "a page that is gone", "── Two"); lacks(r, "pressed"); r = await web("press 1"); has(r, "pressed");
  r = await web(`open ${home}/two`); r = await web(`open ${home}/two\npress 1`); has(r, "── Two", "pressed"); lacks(r, "a page that is gone"); // the same page anew, the same thing under it
  r = await web(`open ${home}/in\nfill Card = C:\\new\\notes.txt\npress Check`); has(r, "card C:\\new\\notes.txt");
});

test("what cannot be taken back, by other names too", { skip }, async () => {
  const web = await session(`open ${home}/words`); let r;
  for (const w of ["Überweisen", "Kauf abschliessen", "Submit order", "Reply", "Remove", "Entfernen", "Teilen", "Merge pull request", "Löschen", "Submit", "Delete this whole repository for good"]) { r = await web(`press ${w}`); has(r, "only with the owner's word"); lacks(r, "gone"); }
  for (const w of ["Accept", "Comment", "Go on"]) has(await web(`open ${home}/post\npress ${w}`), "only with the owner's word");
  has(await web("press Sign in"), "── Inside");
  r = await web(`open ${home}/keys\nfill Search = x\nkey tab enter`); has(r, 'it would set off "Delete"'); lacks(r, "gone"); r = await web("key space"); has(r, 'it would set off "Delete"'); await web(`open ${home}/words`);
  r = await web("press! Remove"); has(r, "gone"); r = await web("press How to delete a branch that nobody needs any more"); has(r, "── Inside");
  r = await web(`open ${home}/chat\nfill Text = hello\nkey enter`); has(r, "it would set off \"send\""); lacks(r, "sent:"); r = await web("key! enter"); has(r, "sent:hello"); r = await web("fill Inner = x\nkey enter"); has(r, "it would set off");
});

test("whoever gives up on a call stops it", { skip }, async () => {
  const web = await session(`open ${home}/in`), late = ask("/mcp", { session: web.id, body: { jsonrpc: "2.0", id: 77, method: "tools/call", params: { name: "browse", arguments: { steps: ["wait 20", "press! Buy now"] } } } }), at = Date.now();
  await new Promise((r) => setTimeout(r, 500)); await ask("/mcp", { session: web.id, body: { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 77 } } }); has({ out: (await (await late).json()).result.content[0].text }, "nobody waits"); assert.ok(Date.now() - at < 5000);
  const gone = new AbortController(), cut = fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", signal: gone.signal, headers: { authorization: `Bearer ${TOKEN}`, "mcp-session-id": web.id }, body: JSON.stringify({ jsonrpc: "2.0", id: 78, method: "tools/call", params: { name: "browse", arguments: { steps: ["wait 3", "press! Buy now"] } } }) }).catch(() => null);
  await new Promise((r) => setTimeout(r, 500)); gone.abort(); await cut; await new Promise((r) => setTimeout(r, 3200)); lacks(await web("read"), "bought");
});

test("sites to stay away from: not opened, not in a frame, and not reached over a link, a script or later either", { skip }, async () => {
  await config({ never: ["https://www.example.com/", "localhost"] });
  const web = await session(); let r;
  for (const at of ["open sub.example.com", "open https://example.com./x", `open localhost:${shop.address().port}/new`]) has(await web(at), "stays away from");
  for (const steps of [`open ${home}/away\npress Elsewhere`, `open ${home}/in\njs location.href='http://localhost:${shop.address().port}/new'\nwait 1`, `open ${home}/later\nwait 2`]) { r = await web(steps); has(r, "it led to a site on the owner's list"); lacks(r, "All papers"); }
  r = await web(`open ${home}/sneak\nread`); has(r, "all fine here"); lacks(r, "All papers");
  await config({ never: ["*.example.com", "bücher.de", "example.org:8443"] }); for (const at of ["a.example.com", "bücher.de", "example.org"]) has(await web(`open ${at}`), "stays away from");
  await config({});
});

test("closed while a session was away, by itself or with Kepler: the page is there again, under the same id", { skip }, async () => {
  const web = await session(`open ${home}/cookie`), other = await session(`open ${home}/chat\nfill Text = half a letter`); await web(`open ${home}/checkout`);
  await config({ minutes: 0.001 }); for (let i = 0; i < 60 && (await (await ask("/status")).json()).open; i++) await new Promise((r) => setTimeout(r, 200));
  assert.equal((await (await ask("/status")).json()).open, false); await config({});
  has(await web("read"), "had been closed in between", "── Till"); has(await other("scroll down\nkey! enter"), "look at it first", "── Chat"); has(await other("fill Text = anew"), 'Text = "anew"'); has(await web(`open ${home}/cookie`), /^who=me$/m); await other("close"); lacks(await other("tabs"), "Chat");
  await down(); await up(); const r = await web(`open ${home}/new`); has(r, "── Papers"); // an id from before the restart goes on
  assert.equal((await ask("/mcp", { method: "DELETE", session: web.id })).status, 200); await ask("/mcp", { method: "DELETE", session: other.id }); assert.equal((await (await ask("/status")).json()).open, false, "the last session is gone, and so is the browser");
});

test("only with its token, and only what it knows", async () => {
  assert.equal((await ask("/mcp", { token: "x".repeat(48), body: {} })).status, 401); assert.equal((await ask("/mcp", { method: "GET" })).status, 405); assert.equal((await ask("/elsewhere", { body: {} })).status, 404);
  assert.equal((await ask("/mcp", { body: { jsonrpc: "2.0", method: "notifications/initialized" } })).status, 202); assert.equal((await rpc("resources/list", {})).error.code, -32601);
  const { result } = await rpc("initialize", { protocolVersion: "1999-01-01" }); assert.equal(result.protocolVersion, "2025-06-18"); assert.match(result.instructions, /much faster than Claude in Chrome/); assert.deepEqual((await rpc("tools/list", {})).result.tools.map((x) => x.name), ["browse"]);
});

test("Settings' connection test says how it stands", { skip }, async () => {
  let kept = {}, look; const s = { claudeTools: true };
  await activate({ settings: () => s, import: async () => ({ hubPorts: () => kept, hubToken: () => TOKEN }), testConnection: (f) => { look = f; } });
  assert.deepEqual(await look(), { ok: false, detail: "It runs from Kepler's next start on" });
  kept = { "kepler-browser": port }; const web = await session(`open ${home}/new`); assert.match((await look()).detail, /: open, \d+ tabs? of \d+ sessions?$/); await web("close");
  kept = { "kepler-browser": await free() }; assert.match((await look()).detail, /does not answer/); s.claudeTools = false; assert.equal((await look()).ok, false);
});
