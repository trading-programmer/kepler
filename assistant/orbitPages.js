// assistant/orbitPages.js — the orbit's and a session tab's page outside VS Code: the extension's templates
// (vscode-extension/media) filled as its orbitHtml / sessionTabHtml fill them, with the channel's client
// (media/host-client.js) before the page's scripts and the active plugins' UI inlined — for a browser (api/orbit.js:
// /orbit, /session, the media under /media) and for the phone app's WebView (/orbit?transport=app).

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pluginUi } from "../core/plugins.js";

export const MEDIA = path.resolve("vscode-extension/media");
const FONTS = { fontSans: "fonts/plex_sans.ttf", fontMono: "fonts/jetbrains_mono.ttf", fontDisplay: "fonts/space_grotesk.ttf" };
// The orbit's files, by the placeholders its template names them with.
export const ORBIT_FILES = {
  appIcon: "app-icon.png", orbitUri: "orbit.js", keplersUri: "keplers.js", deskUri: "desk.js", globeUri: "globe.js", sessionUri: "session.js", diffUri: "diff.js", sessionMapUri: "sessionMap.js", diffCss: "diff.css", asideUri: "aside.js", voiceUri: "voice.js", viewerUri: "viewer.js", asideCss: "aside.css", avatarUri: "avatar.js", teamsUri: "teams.js", backlogUri: "backlog.js",
  oncallUri: "oncall.js", knowledgeUri: "knowledge.js", knowledgeCss: "knowledge.css", researchUri: "research.js", researchCss: "research.css", holodeckUri: "holodeck.js", holodeckCss: "holodeck.css", marketplaceUri: "marketplace.js", marketplaceCss: "marketplace.css", newsUri: "news.js", newsCss: "news.css", introUri: "intro.js", introCss: "intro.css", figureUri: "figure.js", fontFraktur: "fonts/unifraktur_maguntia.ttf", settingsUri: "settings.js", settingsCss: "settings.css", gitUri: "git.js", gitCss: "git.css", mediaUri: "media.js", mediaCss: "media.css", kitCss: "kit.css", backlogCss: "backlog.css", oncallCss: "oncall.css", ...FONTS,
  // The sky's photos (NASA/Goddard SVS Deep Star Maps 2020), by the stage's shape they are for (orbit.js skyPick): the
  // page loads only the one it shows.
  skyDesk: "sky/desk.jpg", skyWide: "sky/wide.jpg", skyPhone: "sky/phone.jpg",
};
export const SESSION_FILES = { appIcon: "app-icon.png", sessionUri: "session.js", diffUri: "diff.js", sessionMapUri: "sessionMap.js", diffCss: "diff.css", asideUri: "aside.js", voiceUri: "voice.js", viewerUri: "viewer.js", asideCss: "aside.css", ...FONTS };
const TRANSPORTS = new Set(["browser", "app"]);
const read = (f) => fs.readFileSync(path.join(MEDIA, f), "utf8");

// The active plugins' UI as tags for a page: their styles and their scripts (with the page's nonce). A plugin's text
// cannot end the tag it is in.
export function pluginTags(ui, nonce) {
  const styles = ui.styles.map((s) => `<style data-plugin="${s.plugin}">${s.css.replace(/<\/style/gi, "<\\/style")}</style>`).join("\n");
  const scripts = ui.scripts.map((s) => `<script nonce="${nonce}" data-plugin="${s.plugin}">${s.js.replace(/<\/script/gi, "<\\/script")}\n</script>`).join("\n");
  return { styles, scripts };
}

// A template filled: its media at mediaUrl, the client for its transport ("browser": the channel itself; "app": the
// same, plus the phone app's bridge and its touch views), the plugins' UI last (their text is never a placeholder).
// boot: the start sequence's story (assistant/boot.js) for the first orbit after a start: the page begins dark, media/boot.js plays.
function fill(template, { page, transport, mediaUrl, files, ui, boot = null }) {
  if (!TRANSPORTS.has(transport)) throw new Error(`no transport "${transport}"`);
  const nonce = crypto.randomBytes(16).toString("base64url");
  let html = template.split("{{cspSource}}").join("'self'").split("{{nonce}}").join(nonce);
  for (const [name, file] of Object.entries(files)) html = html.split(`{{${name}}}`).join(mediaUrl + file);
  // A browser's page talks to its channel (fetch, EventSource): the webview's policy has no connect-src. The orbit's
  // scripts may also come from its own media ('self': the Holodeck imports three.js on first use).
  const policy = new RegExp(`script-src 'nonce-${nonce}'( 'self')?;`);
  if (!policy.test(html)) throw new Error("the page's Content-Security-Policy changed: connect-src has nowhere to go");
  html = html.replace(policy, (m) => `${m} connect-src 'self';`);
  // The app's page: the device's own width, and the touch views' style last, over the page's own (the PC's pages never
  // load it).
  if (transport === "app") html = html.replace("</head>", `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n<link rel="stylesheet" href="${mediaUrl}touch.css">\n</head>`);
  html = html.replace("<head>", `<head>\n<script nonce="${nonce}" src="${mediaUrl}host-client.js" data-page="${page}" data-transport="${transport}"></script>`);
  if (boot) {
    const story = JSON.stringify(boot).replace(/</g, "\\u003c");
    html = html.replace("<html ", "<html data-boot ").replace("</head>", () => `<link rel="stylesheet" href="${mediaUrl}boot.css">\n<script type="application/json" id="bootStory">${story}</script>\n<script nonce="${nonce}" src="${mediaUrl}boot.js"></script>\n</head>`);
  }
  if (ui) {
    const tags = pluginTags(ui, nonce);
    html = html.split("{{pluginStyles}}").join(tags.styles).split("{{pluginScripts}}").join(tags.scripts);
  }
  return html;
}

// ui: the plugins' scripts and styles (core/plugins.js pluginUi; a test's own).
export function orbitPage({ transport, mediaUrl, ui = pluginUi(), boot = null }) {
  const chat = read("session.html");
  const style = /<style>([\s\S]*?)<\/style>/.exec(chat)[1];
  const markup = /<!--chat-->([\s\S]*?)<!--\/chat-->/.exec(chat)[1];
  const html = read("orbit.html").split("{{chatStyle}}").join(style).split("{{chatMarkup}}").join(markup);
  return fill(html, { page: "orbit", transport, mediaUrl, files: ORBIT_FILES, ui, boot });
}

export const sessionPage = ({ transport, mediaUrl }) => fill(read("session.html"), { page: "session", transport, mediaUrl, files: SESSION_FILES, ui: null });
