// Kepler One's page and its line, under /one/<key>/: for the one screen that shows it, which may be another device of the
// home network without a login (a television's browser). The key is made anew at every opening and ends with it; nothing
// else of Kepler is reached through it. Mounted before the access guard (app.js).

import express from "express";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { LOOPBACK } from "../../core/access.js";
import { phrase } from "../../core/i18n.js";
import { language, locale } from "../../core/identity.js";
import { storyNow } from "../boot.js";
import { keplerOne } from "./index.js";

const MEDIA = path.resolve("vscode-extension/media"), ONE = path.join(MEDIA, "one");
// What it is made of, by the name it asks for.
const FILES = {
  "one.js": [ONE, "one.js"], "ear.js": [ONE, "ear.js"], "one.css": [ONE, "one.css"], "film.mp4": [ONE, "film.mp4"], "kepler.webp": [ONE, "kepler.webp"], "eyes.webp": [ONE, "eyes.webp"],
  "boot.js": [MEDIA, "boot.js"], "mascot.webp": [MEDIA, "mascot.webp"], "boot.m4a": [MEDIA, "sky/boot.m4a"],
  "display.ttf": [MEDIA, "fonts/space_grotesk.ttf"], "mono.ttf": [MEDIA, "fonts/jetbrains_mono.ttf"], "sans.ttf": [MEDIA, "fonts/plex_sans.ttf"],
};
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const WORDS = {
  en: { help: "Say: help", helpF8: "Press F8 and say: help", ask: "What's up?", menu: "Main menu", still: "Say: play the video", paused: "Say: continue the video", ended: "Say: play the video again", image: "Say: picture large", playing: "Say: video large", back: "Say: back" },
  de: { help: "Sag: Hilfe", helpF8: "Drück F8 und sag: Hilfe", ask: "Was liegt an?", menu: "Hauptmenü", still: "Sag: Video starten", paused: "Sag: Video weiter", ended: "Sag: Video nochmal starten", image: "Sag: Bild groß", playing: "Sag: Video groß", back: "Sag: zurück" },
};

export function createOnePages({ one = keplerOne } = {}) {
  const router = express.Router();
  router.param("key", (req, res, next, key) => (one().knows(key) ? next() : res.status(404).type("text").send("Kepler One is not open here (any more).")));
  router.use("/one", (req, res, next) => { res.set({ "Content-Security-Policy": CSP, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" }); next(); });
  router.get("/one/:key/", (req, res) => {
    const key = req.params.key, weak = one().weak(key), { name, facts, greeting, systems, mind, voice, atlas } = storyNow();
    const story = { name: "Kepler One", assistant: name, facts, greeting, systems, mind, voice, atlas, ask: phrase(WORDS, "ask"), menu: phrase(WORDS, "menu"), help: phrase(WORDS, one().keyed() ? "helpF8" : "help"), film: Object.fromEntries(["still", "paused", "ended", "image", "playing", "back"].map((k) => [k, phrase(WORDS, k)])), locale: locale(), weak, press: one().presses(key), page: crypto.randomBytes(6).toString("hex") };
    const html = fs.readFileSync(path.join(ONE, "one.html"), "utf8").replace("{{lang}}", language()).replace("{{story}}", () => JSON.stringify(story).replace(/</g, "\\u003c"))
      .replace("{{ear}}", one().listens(key) ? '<script src="ear.js"></script>' : "").replace("{{film}}", weak ? "" : '<script src="boot.js"></script>');
    res.type("html").send(html);
  });
  router.get("/one/:key/events", (req, res) => {
    res.set({ "Content-Type": "text/event-stream", Connection: "keep-alive" });
    res.flushHeaders();
    const send = (m) => res.write(`data: ${JSON.stringify(m)}\n\n`), leave = one().join(req.params.key, send, req.query.page);
    send({ type: "hello" });
    const beat = setInterval(() => res.write(": \n\n"), 5000); // a television switched off is noticed by this
    res.on("close", () => { clearInterval(beat); leave?.(); });
  });
  router.post("/one/:key/said", express.json({ limit: "4kb" }), (req, res) => { one().said(req.params.key, req.body ?? {}); res.status(204).end(); });
  // This computer's microphone, from the page on its monitor (ear.js): only there, never from another device.
  const near = (req, res, next) => (LOOPBACK.has(req.socket.remoteAddress) && one().listens(req.params.key) ? next() : res.status(404).end());
  router.post("/one/:key/ear/:id/open", near, async (req, res, next) => { try { await one().ear.open(req.params.id); res.json({ ok: true }); } catch (e) { next(e); } });
  router.post("/one/:key/ear/:id", near, express.raw({ type: "application/octet-stream", limit: "1mb" }), (req, res, next) => { try { res.json(one().ear.push(req.params.id, req.body, { speaking: req.query.speaking === "1" })); } catch (e) { next(e); } });
  // The picture or film that stands there now (shows.js), by a name of its own.
  router.get("/one/:key/show/:id", (req, res, next) => {
    const f = one().showFile(req.params.key, req.params.id);
    if (!f) return res.status(404).end();
    res.type(f.type).sendFile(f.file, (e) => { if (e && !["ECONNABORTED", "EPIPE", "ECONNRESET"].includes(e.code)) next(e); }); // a player asks for a part and lets go of it
  });
  router.get("/one/:key/:file", (req, res) => {
    const f = Object.hasOwn(FILES, req.params.file) ? FILES[req.params.file] : null;
    if (!f) return res.status(404).end();
    res.sendFile(path.join(...f));
  });
  // Before the guard: whoever asks wrongly learns nothing of this computer.
  router.use((e, req, res, next) => (res.headersSent ? next(e) : res.status(e.status ?? 500).end()));
  return router;
}
