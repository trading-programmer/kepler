// Pictures of a web page on this computer for a hosted Claude session (its kepler-view server, the pageShot tool): the
// page as a browser shows it once it settled. The session shows the owner what it changed — the pane puts two pictures of
// one page side by side, before and now — and looks at the picture itself before it calls a change done.
// Only pages on this computer: the browser is a fresh one (no cookies, nobody logged in), and a session that photographs
// sites out there would be a crawler with a screen.

import { setTimeout as sleep } from "node:timers/promises";
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { findChromium, withChromium, drawingDir, removeDrawing } from "./sketch.js";
import { SECRET_PATH } from "../scripts/delegate-guard.mjs";
import { mediaTool, MEDIA_TOOL } from "./mediaTool.js";
import { WALK_TOOL, walkTool } from "./walkTool.js";

export const VIEW_SERVER = "kepler-view";
// Read only: allowed without a question (sessionHost's canUseTool), as kepler-ide's getDiagnostics is.
export const SHOT_TOOL_NAME = `mcp__${VIEW_SERVER}__pageShot`;
export const VIEW_TOOLS = [SHOT_TOOL_NAME, MEDIA_TOOL, WALK_TOOL];

export const SHOT_WIDTH = 1280, SHOT_HEIGHT = 800;
const MAX_WIDTH = 2560, MAX_HEIGHT = 6000, MAX_WAIT_MS = 10_000;
const LOOK_TIMEOUT_MS = 45_000;
// After the load event: until the network is almost idle (two connections at most for half a second — a dev server's
// hot-reload socket never closes), at most this long: a page that polls forever is photographed as it is then.
const SETTLE_MS = 5_000;
const SELECTOR_WAIT_MS = 5_000;
// A picture larger than this goes as JPEG: a long full page as PNG reached several MB, and every tab carries the shot.
const MAX_PNG_BYTES = 1_500_000;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** A page on this computer: http(s) on localhost / 127.0.0.1 / [::1] (any port), or a file:// URL. → the URL. */
export function checkPageUrl(url) {
  let u;
  try { u = new URL(String(url ?? "")); } catch { throw new Error(`'url' must be a full URL like http://localhost:3000/, not ${JSON.stringify(url)}`); }
  if (u.protocol === "file:") {
    // On this disk only: a file:// with a host opens a share, and Windows hands it the owner's NTLM hash (127.0.0.1's C$
    // is the admin share). No file that holds secrets either: the tool runs without a question, the session sees it.
    if (u.host) throw new Error(`pageShot opens files on this disk only (file:///…), not a share on ${u.host}`);
    const file = decodeURIComponent(u.pathname); // the path as the URL names it, a drive's or not (/C:/… or /home/…)
    if (SECRET_PATH.test(file)) throw new Error(`pageShot shows no file that holds secrets (${file})`);
    return u.href;
  }
  if ((u.protocol === "http:" || u.protocol === "https:") && (LOCAL_HOSTS.has(u.hostname) || u.hostname.endsWith(".localhost"))) return u.href;
  throw new Error(`pageShot looks only at pages on this computer (localhost, 127.0.0.1, file://), not ${u.host || u.protocol}`);
}

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, Math.round(n)));

/**
 * The page photographed → { data (Buffer), mime, width, height, title }. selector: only that element (with a little room);
 * fullPage: the whole page's height (capped), else the window's. prepare({ value, sleep }): what a caller of its own does in
 * the settled page before the picture (plugins/own-time opens a view), its answer returned as `found` — never the tool's.
 */
export function capturePage({ exe, profile, url, width = SHOT_WIDTH, height = SHOT_HEIGHT, fullPage = false, selector = null, waitMs = 0, prepare = null }) {
  return withChromium({ exe, profile, scripts: true, timeoutMs: LOOK_TIMEOUT_MS }, async ({ call, next }) => {
    await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await call("Page.enable");
    await call("Page.setLifecycleEventsEnabled", { enabled: true });
    const nav = await call("Page.navigate", { url });
    if (nav.errorText) throw new Error(`${url} did not open (${nav.errorText}) — is the app running?`);
    await next("Page.lifecycleEvent", (p) => p.name === "load" && p.loaderId === nav.loaderId);
    await Promise.race([next("Page.lifecycleEvent", (p) => p.name === "networkAlmostIdle" && p.loaderId === nav.loaderId), sleep(SETTLE_MS)]);
    if (waitMs > 0) await sleep(Math.min(waitMs, MAX_WAIT_MS));
    const value = async (expression) => (await call("Runtime.evaluate", { expression, returnByValue: true })).result?.value;
    const found = prepare ? await prepare({ value, sleep }) : undefined;
    let clip = null;
    if (selector) {
      const at = `document.querySelector(${JSON.stringify(selector)})`;
      const until = Date.now() + SELECTOR_WAIT_MS;
      while (!(await value(`!!${at}`))) {
        if (Date.now() > until) throw new Error(`nothing on ${url} matches the selector ${selector}`);
        await sleep(200);
      }
      const r = await value(`(() => { const r = ${at}.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; })()`);
      if (!(r.w > 0 && r.h > 0)) throw new Error(`${selector} on ${url} has no size — hidden?`);
      const x = Math.max(0, r.x - 8), y = Math.max(0, r.y - 8);
      clip = { x, y, width: Math.max(1, Math.min(r.w + 16, width - x)), height: Math.min(r.h + 16, MAX_HEIGHT), scale: 1 };
    } else if (fullPage) {
      const { cssContentSize } = await call("Page.getLayoutMetrics");
      clip = { x: 0, y: 0, width, height: clamp(cssContentSize.height, height, MAX_HEIGHT), scale: 1 };
    }
    const shoot = async (format) => Buffer.from((await call("Page.captureScreenshot", { format, ...(format === "jpeg" && { quality: 82 }), ...(clip && { clip, captureBeyondViewport: true }) })).data, "base64");
    let data = await shoot("png"), mime = "image/png";
    if (data.length > MAX_PNG_BYTES) { data = await shoot("jpeg"); mime = "image/jpeg"; }
    return { data, mime, width: Math.round(clip?.width ?? width), height: Math.round(clip?.height ?? height), title: String(await value("document.title") ?? ""), at: String(await value("location.href") ?? url), ...(found !== undefined && { found }) };
  });
}

// Kepler's own orbit as a page that only looks (api/orbit.js ?look=1). As any other it would be the first after a start: the
// start sequence in the picture, its sound on the speakers — at night, with nobody there — and none left for the owner.
function looking(href) {
  const u = new URL(href);
  if (u.pathname !== "/orbit" || u.searchParams.has("look")) return href;
  u.searchParams.set("look", "1");
  return u.href;
}

/** The tool's work: the URL checked, a browser of its own, the picture; capture is the browser's part (a test's stand-in). */
export async function shootPage({ url, width, height, fullPage, selector, waitMs, prepare } = {}, { browser = findChromium, capture = capturePage } = {}) {
  const href = checkPageUrl(url);
  const w = width == null ? SHOT_WIDTH : clamp(width, 320, MAX_WIDTH), h = height == null ? SHOT_HEIGHT : clamp(height, 240, MAX_HEIGHT);
  const exe = browser();
  const dir = drawingDir("kepler-shot-");
  try {
    const { at, ...shot } = await capture({ exe, profile: dir, url: looking(href), width: w, height: h, fullPage: !!fullPage, selector: selector || null, waitMs: Number(waitMs) || 0, ...(prepare && { prepare }) });
    // Where the page ended: a redirect off this computer was photographed but is not shown (a login page out there).
    if (at) try { checkPageUrl(at); } catch { throw new Error(`it redirected to ${at}, off this computer`); }
    return { url: href, ...shot };
  } catch (e) {
    throw new Error(`no picture of ${href}: ${e.message}`);
  } finally {
    await removeDrawing(dir);
  }
}

const DESCRIPTION = "A picture of a web page on this computer as a browser shows it once it has settled (a fresh browser: nobody logged in) — "
  + "http(s) on localhost / 127.0.0.1, or a file:// URL. Use it to show the owner what you changed in a page and to check it yourself: "
  + "before you change how a page looks, take one; after the change (the app running with it — start or restart it first), take one of "
  + "the same URL with the same options: the owner sees both side by side. selector: just that element; fullPage: the whole height.";

/** The tool's answer: the picture and a line naming it — the session sees the picture too —, or the reason there is none. */
export async function pageShotAnswer(args, { shoot = shootPage } = {}) {
  try {
    const shot = await shoot(args);
    return { content: [
      { type: "image", data: shot.data.toString("base64"), mimeType: shot.mime },
      { type: "text", text: `${shot.url} — ${shot.title ? `"${shot.title}", ` : ""}${shot.width}×${shot.height}` },
    ] };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: e.message }] };
  }
}

// The in-process MCP server of a Claude session (one per query: an SDK server takes one transport).
// cwd: the session's folder; keepWalk: assistant/walkTool.js, null: without walks (config sessions.walkThrough).
export function viewMcpServer(cwd, keepWalk) {
  return createSdkMcpServer({
    name: VIEW_SERVER, version: "1.0.0",
    tools: [tool(
      "pageShot",
      DESCRIPTION,
      {
        url: z.string().describe("The page: http://localhost:<port>/…, http://127.0.0.1:<port>/… or file:///…"),
        selector: z.string().optional().describe("A CSS selector: only that element, with a little room around it"),
        fullPage: z.boolean().optional().describe("The whole page's height instead of the window's"),
        width: z.number().optional().describe(`The window's width in CSS pixels (default ${SHOT_WIDTH})`),
        height: z.number().optional().describe(`The window's height in CSS pixels (default ${SHOT_HEIGHT})`),
        waitMs: z.number().optional().describe(`Extra time to wait after the page settled, up to ${MAX_WAIT_MS} ms (an animation, a late fetch)`),
      },
      (args) => pageShotAnswer(args),
      { annotations: { readOnlyHint: true }, alwaysLoad: true },
    ), mediaTool(), ...(keepWalk ? [walkTool(cwd, keepWalk)] : [])],
  });
}
