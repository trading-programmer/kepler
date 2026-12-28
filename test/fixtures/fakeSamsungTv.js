// A Samsung TV as it behaves in the home network: HTTP and the sound's UPnP on one port, the remote's web socket on another.
// answer: what the owner chooses when it asks ("allow", "deny"); lists: it tells its apps; deaf: off and out of the network.
import http from "node:http";
import { WebSocketServer } from "ws";

export async function fakeSamsungTv({ on = true, volume = 10, apps = { 11: "Netflix", 12: "YouTube", 13: "Example Channels" }, answer = "allow", lists = true } = {}) {
  const e = { on, deaf: false, volume, muted: false, shown: null, answer, lists, keys: [], pages: [], woken: 0, booting: false, starts: 0, loses: 0, lost: 0, token: "t-1", wakes: true };
  const web = http.createServer((req, res) => {
    if (e.deaf || (e.booting && req.url !== "/api/v2/")) return req.socket.destroy();
    let body = "";
    req.on("data", (d) => { body += d; }).on("end", () => {
      const json = (d, code = 200) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(d)); };
      if (req.url === "/api/v2/") return json({ device: { id: "uuid:tv1", name: "[TV] Den", modelName: "UE00TEST", wifiMac: "AA:BB:CC:00:11:22", PowerState: e.on ? "on" : "standby" } });
      const id = /^\/api\/v2\/applications\/(.+)$/.exec(req.url)?.[1];
      if (id) {
        if (!apps[id]) return json({ code: 404 }, 404);
        if (req.method === "POST") { if (e.loses-- <= 0) e.shown = id; e.starts++; return json(true); }
        if (req.method === "DELETE") { if (e.shown === id) e.shown = null; return json(true); }
        return json({ id, name: apps[id], running: e.shown === id, visible: e.shown === id });
      }
      if (req.url.startsWith("/ws/apps/")) return res.end(`<service><state>${e.shown ? "running" : "stopped"}</state></service>`);
      const act = /#(\w+)"/.exec(req.headers.soapaction ?? "")?.[1], v = /<Desired\w+>(\d+)</.exec(body)?.[1];
      if (act === "SetVolume") e.volume = Number(v);
      if (act === "SetMute") e.muted = v === "1";
      res.end(`<r><CurrentVolume>${e.volume}</CurrentVolume><CurrentMute>${e.muted ? 1 : 0}</CurrentMute></r>`);
    });
  });
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  wss.on("connection", (ws, req) => {
    const token = new URL(req.url, "http://x").searchParams.get("token"), send = (m) => ws.send(JSON.stringify(m));
    if (token ? token !== e.token : e.answer !== "allow") return send({ event: "ms.channel.unauthorized" });
    send({ event: "ms.channel.connect", data: { token: e.token } });
    ws.on("message", (raw) => {
      const { params: p } = JSON.parse(raw);
      if (p.event === "ed.installedApp.get" && e.lists) send({ event: "ed.installedApp.get", data: { data: Object.entries(apps).map(([appId, name]) => ({ appId, name })) } });
      if (p.event === "ed.apps.launch") e.pages.push(p.data.metaTag);
      if (p.DataOfCmd) { e.keys.push(p.DataOfCmd); if (p.DataOfCmd === "KEY_POWER" && !(e.lost-- > 0)) e.on = !e.on; }
    });
  });
  await Promise.all([new Promise((r) => web.listen(0, "127.0.0.1", r)), new Promise((r) => wss.on("listening", r))]);
  e.ports = { http: web.address().port, sound: web.address().port, dial: web.address().port, keys: wss.address().port };
  e.net = { search: async () => (e.deaf ? [] : ["127.0.0.1"]), wake: async () => { e.woken++; if (e.wakes) { e.deaf = false; e.on = true; } } };
  e.takeBack = async () => { e.token = "t-2"; for (const c of wss.clients) c.close(); await new Promise((r) => setTimeout(r, 50)); };
  e.close = () => { for (const c of wss.clients) c.terminate(); wss.close(); web.closeAllConnections(); web.close(); };
  return e;
}
