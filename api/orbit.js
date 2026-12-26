// api/orbit.js — the orbit's and a session tab's channel (their host runs in the server, assistant/orbitHost.js, so VS
// Code, a browser and the phone app are its clients alike), the plugins' UI for the orbit page, the routes of the
// orbit's optional parts (each answers 404 while its plugin is off), and the two pages for a browser (/orbit, /session:
// the extension's media served here, with media/host-client.js as the client).
//
// A client names itself (a random id) and opens the channel: GET /api/orbit/channel?client=…&page=orbit|session, a
// server-sent event stream — first `hello` ({ fresh }: a new host, or the one it had), then `m` for every message to
// its page and every host:* request to itself (409 instead: a client id that holds another page). It posts its
// page's messages and its own (host:visible, host:reply, host:seed, host:bind, host:bye) to POST
// /api/orbit/channel/:client, in order. The channels themselves: assistant/orbitChannel.js. The phone app loads the same
// page (/orbit?transport=app) and uses the same channels; pairing hands it this server's address and token (POST
// /api/orbit/pair).

import express from "express";
import { LOOPBACK } from "../core/access.js";
import os from "node:os";
import crypto from "node:crypto";
import QRCode from "qrcode";
import { getConfig } from "../core/config.js";
import { isPluginActive, pluginUi, themeScreensaverFile } from "../core/plugins.js";
import { setSecret } from "../core/secrets.js";
import { requestOrigin } from "../core/access.js";
import { createOrbitHosts, orbitTheme, seed, startSettings } from "../assistant/orbitHost.js";
import { createChannels } from "../assistant/orbitChannel.js";
import { MEDIA, orbitPage, sessionPage } from "../assistant/orbitPages.js";
import { bootShown, bootStory, orbitAsked } from "../assistant/boot.js";
import { playSpeakers, readySpeakers } from "../assistant/bootSound.js";
import { earthImage } from "../assistant/earth.js";
import { earthMapImage, nightMapImage } from "../assistant/earthMap.js";
import { createScreensaver } from "../assistant/screensaver.js";
import { systemLoad } from "../assistant/systemLoad.js";
import { sharedVpn } from "../assistant/vpn.js";

// retryMs: how soon the hosts ask a failed read again; active(id): whether a plugin runs (core/plugins.js); earth,
// earthMap, nightMap, screensaver, system, vpn: a test's own (the plugins' modules otherwise; the screensaver is made
// only while its plugin runs: making it restores what a run left).
export default function createOrbitRouter({ base, retryMs, active = isPluginActive, earth = earthImage, earthMap = earthMapImage, nightMap = nightMapImage,
  screensaver = active("screensaver") ? createScreensaver({ base }) : null, system = systemLoad, vpn = sharedVpn, ui = pluginUi }) {
  const router = express.Router();
  const { createHost } = createOrbitHosts({ base, retryMs, active });
  // A route of an optional part: 404 while its plugin is off.
  const of = (plugin) => (req, res, next) => (active(plugin) ? next() : res.status(404).json({ error: `the ${plugin} plugin is off` }));
  const channels = createChannels({ createHost });
  const port = new URL(base).port;

  router.get("/orbit/channel", (req, res) => {
    const id = String(req.query.client ?? ""), page = String(req.query.page ?? "");
    if (!/^[\w-]{8,64}$/.test(id)) return res.status(400).json({ error: "a client id, please" });
    // The stream starts with the channel's hello: a refusal before it is an HTTP status.
    let started = false;
    const sink = {
      send: (event, data, nth) => {
        if (!started) { started = true; res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" }); }
        res.write(`${nth === undefined ? "" : `id: ${nth}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      },
      end: () => res.end(),
    };
    // An EventSource that comes back says the last number it got by itself.
    const last = req.get("Last-Event-ID") ?? "", since = /^\d+$/.test(last) ? Number(last) : null;
    try { channels.attach(id, page, sink, { origin: requestOrigin(req), since }); } catch (e) { return res.status(e.status ?? 500).json({ error: e.message }); }
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.on("close", () => { clearInterval(ping); channels.detach(id, sink); });
  });

  router.post("/orbit/channel/:client", (req, res) => {
    const { messages, load, batch } = req.body ?? {};
    if (!channels.post(req.params.client, messages, { onSeed: seed, ...(typeof load === "string" && Number.isInteger(batch) && { load, batch }) })) {
      return res.status(410).json({ error: "no such channel (Kepler restarted?): open it again" });
    }
    res.json({ ok: true });
  });

  // The plugins' scripts and styles for the orbit page (core/plugins.js pluginUi): the VS Code extension inlines them
  // with its page's nonce; a browser's and the app's page have them inlined already (assistant/orbitPages.js).
  router.get("/orbit/plugin-ui", (req, res) => res.json(ui()));

  // The Earth at the orbit's centre (assistant/earth.js, plugin live-earth): the newest image, { earth: { at, image } } —
  // null when there is none yet or it is the one the asker has (have: its time).
  router.get("/orbit/earth", of("live-earth"), (req, res) => {
    const e = earth();
    res.json({ earth: e && e.at !== req.query.have ? { at: e.at, image: e.image } : null });
  });
  // The whole Earth's map the desktop's globe turns on (assistant/earthMap.js): { map: { at, from, image } } — null when
  // there is none yet or it is the one the asker has (have: its time).
  router.get("/orbit/earth-map", of("live-earth"), (req, res) => {
    const m = earthMap();
    res.json({ map: m && m.at !== req.query.have ? { at: m.at, from: m.from, image: m.image } : null });
  });

  // The Earth at night for the globe's night side: { image }, the same each time — a desktop page asks once.
  router.get("/orbit/night-map", of("live-earth"), (req, res) => res.json({ image: nightMap() }));

  // The system's load for the System widget (assistant/systemLoad.js, plugin system-monitor): { system } — null until its
  // sampler has two samples; reading keeps the sampler up (a minute without a read and it ends).
  router.get("/orbit/system", of("system-monitor"), (req, res) => res.json({ system: system() }));

  // The VPN (assistant/vpn.js, plugin vpn-forticlient): GET how it stands ({ available, connected, since, endsAt, busy,
  // lastError }), POST a login by hand — it answers when the login started (the orbit asks GET while it runs), 409 while
  // one runs.
  router.get("/orbit/vpn", of("vpn-forticlient"), (req, res) => res.json(vpn().state()));
  router.post("/orbit/vpn/login", of("vpn-forticlient"), (req, res) => {
    const s = vpn().state();
    if (!s.available) return res.status(404).json({ error: "FortiClient is not installed here" });
    if (s.busy) return res.status(409).json({ error: "a VPN login is already under way" });
    vpn().connect().catch((e) => console.warn(`[vpn] login failed: ${e.message}`));
    res.json(vpn().state());
  });

  // The screensaver (assistant/screensaver.js, plugin screensaver): POST starts it ({ x, y }: a point on the orbit's
  // display), GET says how it stands (the host asks while the one it started runs), and its app at its end asks for the
  // greeting ({ text, audio }).
  router.post("/orbit/screensaver", of("screensaver"), (req, res) => res.json(screensaver.start({ x: Number(req.body?.x), y: Number(req.body?.y) })));
  router.get("/orbit/screensaver", of("screensaver"), (req, res) => res.json(screensaver.state()));
  router.post("/orbit/screensaver/ended", of("screensaver"), async (req, res) => {
    try { res.json(await screensaver.ended()); } catch (e) {
      console.warn(`[screensaver] no greeting: ${e.message}`);
      res.status(502).json({ error: e.message });
    }
  });

  // The orbit's theme for the screensaver (assistant/orbitHost.js orbitTheme): its key and, when its plugin gives the
  // screensaver a script of its own, where that is — the screensaver then loads it instead of drawing the Earth.
  router.get("/orbit/theme", (req, res) => {
    const theme = orbitTheme();
    res.json({ theme, screensaver: themeScreensaverFile(theme) ? "/api/orbit/theme/screensaver.js" : null });
  });
  router.get("/orbit/theme/screensaver.js", (req, res) => {
    const file = themeScreensaverFile(orbitTheme());
    if (!file) return res.status(404).json({ error: `the theme "${orbitTheme()}" has no screensaver of its own` });
    res.set("Cache-Control", "no-cache").type("application/javascript").sendFile(file);
  });

  // What a new or resumed session starts on, for the extension's own commands (New Session, Open Session).
  router.get("/orbit/start-settings", (req, res) => res.json(startSettings(req.query.provider ? String(req.query.provider) : undefined)));

  // Pairing a phone or tablet: a QR code with this server's address and its remote-access token
  // (kepler://pair?url=…&token=…), which the app scans. The address is config remote.publicUrl (a Tailscale name, a
  // reverse proxy) or this PC's first LAN address; the token is made on first use.
  router.post("/orbit/pair", async (req, res) => {
    try {
      if (!process.env.KEPLER_LAN_TOKEN) setSecret("KEPLER_LAN_TOKEN", crypto.randomBytes(24).toString("base64url"));
      const url = getConfig().remote?.publicUrl?.replace(/\/+$/, "") || lanUrl(port);
      if (!url) return res.status(409).json({ error: "no LAN address found: set Settings › Phone & remote › public address" });
      const payload = `kepler://pair?url=${encodeURIComponent(url)}&token=${encodeURIComponent(process.env.KEPLER_LAN_TOKEN)}`;
      res.json({ url, payload, svg: await QRCode.toString(payload, { type: "svg", margin: 1, errorCorrectionLevel: "M" }) });
    } catch (e) { res.status(e.status ?? 500).json({ error: e.message }); }
  });

  return router;
}

// This PC's address on its local network: the first private IPv4 address of an interface that is up.
function lanUrl(port) {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family === "IPv4" && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) return `http://${a.address}:${port}`;
    }
  }
  return null;
}

// The pages for a browser (assistant/orbitPages.js): the orbit and a session tab, their media under /media.
export function createOrbitPages() {
  const router = express.Router();
  router.use("/media", express.static(MEDIA));
  // The phone app asks for transport=app: the same page, with the app's own bridge for what only the phone can do.
  // ?look=1: a page that only looks, for the assistant's own pictures: no start sequence.
  router.get("/orbit", (req, res) => {
    const transport = req.query.transport === "app" ? "app" : "browser", watched = transport === "browser" && req.query.look === undefined;
    const here = LOOPBACK.has(req.socket.remoteAddress);
    if (watched && here) orbitAsked();
    let boot = null;
    try { if (watched) boot = bootStory(); } catch (e) { console.warn(`[boot] no start sequence: ${e.message}`); }
    if (boot?.sound && here) readySpeakers();
    res.type("html").send(orbitPage({ transport, mediaUrl: "/media/", boot }));
  });
  router.post("/api/orbit/boot", (req, res) => { bootShown(); res.json({ ok: true }); }); // it begins to play: once a start
  // Somebody opens the orbit right now (scripts/open-app.mjs, whose browser may take its time): none is opened beside it.
  router.post("/api/orbit/boot/opening", (req, res) => { if (LOOPBACK.has(req.socket.remoteAddress)) orbitAsked(); res.json({ ok: true }); });
  // Its sound on this computer's speakers, for a page here whose browser does not let it play: { play } → { plays }.
  router.post("/api/orbit/boot/sound", express.json(), async (req, res) => {
    if (!LOOPBACK.has(req.socket.remoteAddress)) return res.status(403).json({ error: "only from this computer" });
    res.json({ plays: await playSpeakers(req.body?.play === true) });
  });
  router.get("/session", (req, res) => res.type("html").send(sessionPage({ transport: "browser", mediaUrl: "/media/" })));
  return router;
}
