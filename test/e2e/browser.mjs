// A real browser for the walk (Chrome or Edge, both on GitHub's machines): opens pages, finds things by what they say, clicks
// where a person would — a real mouse press on what is really on top there — and takes pictures.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findChromium } from "../../assistant/sketch.js";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// GitHub's machines have no graphics card, and without WebGL the first hello is left out: there it is drawn in software.
const SOFT = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
export async function openBrowser({ width = 1440, height = 900, headed = false } = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-e2e-")), exe = findChromium();
  const proc = spawn(exe, [...(headed ? [] : ["--headless=new"]), "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--mute-audio", "--lang=en-GB", "--accept-lang=en-GB", ...(process.platform === "linux" ? ["--no-sandbox"] : []), ...(process.env.CI ? SOFT : []), `--window-size=${width},${height}`, "about:blank"], { stdio: "ignore" });
  const portFile = path.join(profile, "DevToolsActivePort");
  for (let i = 0; i < 200 && !fs.existsSync(portFile); i++) await sleep(100);
  await sleep(150);
  const port = fs.readFileSync(portFile, "utf8").split("\n")[0];
  const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  let id = 0;
  const pending = new Map(), trouble = [];
  // Whoever still waits for a browser that is gone hears so: Browser.close often ends it before it answers.
  ws.onclose = () => { for (const p of pending.values()) p.no(new Error(`${p.method}: the browser is gone`)); pending.clear(); };
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { const p = pending.get(m.id); pending.delete(m.id); if (m.error) p.no(new Error(`${p.method}: ${m.error.message}`)); else p.ok(m.result); return; }
    if (m.method === "Runtime.exceptionThrown") trouble.push(`exception: ${m.params.exceptionDetails.exception?.description?.split("\n").slice(0, 2).join(" ") ?? m.params.exceptionDetails.text}`);
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") trouble.push(`console: ${m.params.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300)}`);
    if (m.method === "Network.responseReceived" && m.params.response.status >= 500) trouble.push(`HTTP ${m.params.response.status}: ${m.params.response.url}`);
  };
  const call = (method, params = {}) => new Promise((ok, no) => { if (ws.readyState !== WebSocket.OPEN) throw new Error(`${method}: the browser is gone`); pending.set(++id, { ok, no, method }); ws.send(JSON.stringify({ id, method, params })); });
  const js = async (expression) => {
    const r = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  for (const d of ["Page", "Runtime", "Network"]) await call(`${d}.enable`);
  await call("Emulation.setLocaleOverride", { locale: "en-GB" });
  await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  // Windows Server has animations off, and the first hello is left out for whoever wants none.
  await call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });

  // What can be pressed or filled in, as a person reads it: its words, its label or its placeholder.
  const FIND = `(what, kinds) => { const say = (e) => [e.innerText, e.getAttribute("aria-label"), e.title, e.placeholder, e.id && document.querySelector('label[for="' + CSS.escape(e.id) + '"]')?.innerText, e.closest("label")?.innerText].map((t) => (t ?? "").replace(/\\s+/g, " ").trim()).filter(Boolean);
    const seen = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && r.bottom + scrollY > 0 && r.right + scrollX > 0 && s.visibility !== "hidden" && s.opacity !== "0"; };
    const all = [...document.querySelectorAll(kinds)].filter((e) => seen(e) && !e.matches(".skip-link")), w = what.toLowerCase();
    return all.find((e) => say(e).some((t) => t.toLowerCase() === w)) ?? all.find((e) => say(e).some((t) => t.toLowerCase().startsWith(w))) ?? all.find((e) => say(e).some((t) => t.toLowerCase().includes(w))) ?? null; }`;
  const PRESS = 'button, a, summary, label, [role=button], [role=radio], [role=tab], [role=switch], [role=option], [role=menuitem], input[type=checkbox], input[type=radio]', FIELD = "input:not([type=checkbox]):not([type=radio]), textarea, select";
  async function until(expr, { what = expr, ms = 15_000 } = {}) {
    for (const end = Date.now() + ms; ;) {
      const v = await js(expr).catch(() => null);
      if (v) return v;
      if (Date.now() > end) throw new Error(`waited ${ms / 1000} s for: ${what}`);
      await sleep(150);
    }
  }
  // The middle of it, scrolled into view; whether something else lies on top there, a person's click would hit that.
  const spot = (expr) => js(`(async () => { const e = ${expr}; if (!e) return null; e.scrollIntoView({ block: "center" }); await new Promise((r) => setTimeout(r, 120)); const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2, top = document.elementFromPoint(x, y);
    return { x, y, disabled: !!e.disabled, covered: !(top && (e.contains(top) || top.contains(e) || top.closest("label")?.contains(e))) && (top?.outerHTML.slice(0, 120) ?? "nothing") }; })()`);
  async function pressAt(at) {
    await call("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
    for (const type of ["mousePressed", "mouseReleased"]) await call("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 });
    await sleep(250);
  }
  const target = (what, kinds) => (what.startsWith("css:") ? `document.querySelector(${JSON.stringify(what.slice(4))})` : `(${FIND})(${JSON.stringify(what)}, ${JSON.stringify(kinds)})`);
  return {
    call, js, until, trouble,
    async goto(url) { await call("Page.navigate", { url }); await sleep(500); await until("document.readyState === 'complete'", { what: url }); },
    has: (what) => js(`!!${target(what, `${PRESS}, ${FIELD}`)}`),
    async press(what, { ms = 10_000 } = {}) {
      const e = target(what, PRESS);
      await until(`(() => { const e = ${e}; return !!e && !e.disabled; })()`, { what: `"${what}" to press`, ms });
      // The page may be on its way to the next view: covered only counts when it stays so.
      let at = await spot(e);
      for (let i = 0; i < 12 && (!at || at.covered); i++) { await sleep(300); at = await spot(e); }
      if (!at) throw new Error(`"${what}" went away before it could be pressed`);
      if (at.covered) throw new Error(`"${what}" is covered by ${at.covered}`);
      await pressAt(at);
    },
    async fill(what, text) {
      const e = target(what, FIELD);
      await until(`!!${e}`, { what: `the field "${what}"` });
      await pressAt(await spot(e));
      await js(`${e}.select?.()`);
      await call("Input.insertText", { text });
      await sleep(100);
    },
    // A choice in a list, as the keyboard makes it: the first letters of what is wanted.
    async choose(what, text) {
      const e = target(what, "select");
      await until(`!!${e}`, { what: `the list "${what}"` });
      await js(`${e}.focus()`);
      for (const c of text) await call("Input.dispatchKeyEvent", { type: "char", text: c, key: c });
      await sleep(300);
      const got = await js(`${e}.selectedOptions[0]?.text ?? ""`);
      if (!got.toLowerCase().startsWith(text.toLowerCase())) throw new Error(`"${what}" stands on "${got}", not on "${text}"`);
    },
    // What stands on the page to press and to fill in: for looking around while the walk is written.
    look: () => js(`(() => { const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }, t = (e) => (e.innerText || e.getAttribute("aria-label") || e.placeholder || e.title || e.id || "").replace(/\\s+/g, " ").trim().slice(0, 90);
      return { title: document.title, heads: [...document.querySelectorAll("h1, h2, h3")].filter(seen).map(t).slice(0, 12), press: [...document.querySelectorAll(${JSON.stringify(PRESS)})].filter(seen).map((e) => t(e) + (e.disabled ? " (off)" : "")).slice(0, 60), fields: [...document.querySelectorAll(${JSON.stringify(FIELD)})].filter(seen).map((e) => (e.closest("label")?.innerText || t(e)).replace(/\\s+/g, " ").slice(0, 80)) }; })()`),
    async picture(file) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, Buffer.from((await call("Page.captureScreenshot", { format: "jpeg", quality: 80 })).data, "base64")); },
    async close() {
      const ended = proc.exitCode !== null ? null : new Promise((r) => { proc.once("exit", r); });
      await call("Browser.close").catch(() => {});
      ws.close();
      await Promise.race([ended, sleep(5000)]);
      proc.kill();
      // Its helpers let go of the files a moment later.
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}
