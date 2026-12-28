// What one Samsung TV (2016 and later) understands. Three doors, all in the home network: HTTP on 8001 says what it is, whether
// it is on and which app is shown, and starts apps; UPnP on 9197 reads and sets the volume; the web socket on 8002 takes
// the remote's keys, once the owner allowed it on the TV (it then gives a token). DIAL on 8080 says whether an app is up.
import { WebSocket } from "ws";

export const PORTS = { http: 8001, keys: 8002, sound: 9197, dial: 8080 };
const NAME = Buffer.from("Kepler").toString("base64");
const ASK_MS = 2500, CONNECT_MS = 6000, ALLOW_MS = 60_000, IDLE_MS = 20_000, LIST_MS = 3000;

// What the assistant calls a key → what the remote calls it.
export const KEYS = {
  home: "KEY_HOME", back: "KEY_RETURN", exit: "KEY_EXIT", up: "KEY_UP", down: "KEY_DOWN", left: "KEY_LEFT", right: "KEY_RIGHT", ok: "KEY_ENTER",
  play: "KEY_PLAY", pause: "KEY_PAUSE", stop: "KEY_STOP", forward: "KEY_FF", rewind: "KEY_REWIND",
  "next channel": "KEY_CHUP", "previous channel": "KEY_CHDOWN", guide: "KEY_GUIDE", source: "KEY_SOURCE", info: "KEY_INFO", menu: "KEY_MENU",
};

// Apps to ask a TV for. Their names come from the TV, so a number that means something else there does no harm.
export const APPS = [
  "3201907018807", "11101200001", "111299001912", "3201611010983", "3201512006785", "3201910019365", "3201901017640", "3201807016597", "3201606009684",
  "3201512006963", "3201412000679", "3201511006428", "3201806016390", "3202203026841", "3202301029760", "3201601007230", "3201601007625", "3201710014981",
  "3201804016033", "3201908018988", "3201502001386", "3201411000562", "3201705012365", "3202011022316", "3202307031625", "org.tizen.browser",
  "3201808016802", "3201504001965", "3201606009872", "3201707014489", "3202010022079", "3201907018784",
];

// "ARD Mediathek – Streaming für alle": what comes after the dash is advertising.
const short = (name) => name.split(" – ")[0].trim();
const silent = (message) => Object.assign(new Error(message), { silent: true });

// ports, secure: a test's own TV.
export function createTv({ ports = PORTS, secure = true, idleMs = IDLE_MS } = {}) {
  async function http(address, port, path, init = {}) {
    try {
      const r = await fetch(`http://${address}:${port}${path}`, { ...init, signal: AbortSignal.timeout(ASK_MS) }), body = await r.text(); // just woken, it may begin an answer and not end it
      return { ok: r.ok, status: r.status, text: () => body, json: () => JSON.parse(body) };
    } catch { throw silent("the TV does not answer"); }
  }

  // → { id, name, model, mac, on }; throws (silent) when it does not answer.
  async function about(address) {
    const d = (await (await http(address, ports.http, "/api/v2/")).json()).device;
    return { id: d.id ?? d.duid, name: d.name.replace(/^\[TV\]\s*/, "") || "TV", model: d.modelName ?? null, mac: d.wifiMac ?? null, on: (d.PowerState ?? "on") === "on" };
  }

  async function sound(address, action, args = "") {
    const type = "urn:schemas-upnp-org:service:RenderingControl:1";
    const r = await http(address, ports.sound, "/upnp/control/RenderingControl1", {
      method: "POST", headers: { "Content-Type": 'text/xml; charset="utf-8"', SOAPACTION: `"${type}#${action}"` },
      body: `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${type}"><InstanceID>0</InstanceID><Channel>Master</Channel>${args}</u:${action}></s:Body></s:Envelope>`,
    });
    if (!r.ok) throw new Error(`the TV refused ${action} (${r.status})`);
    return r.text();
  }
  const number = (xml, tag) => { const m = new RegExp(`<${tag}>(\\d+)</${tag}>`).exec(xml); if (!m) throw new Error(`the TV did not say its ${tag}`); return Number(m[1]); };
  const volume = async (address) => number(await sound(address, "GetVolume"), "CurrentVolume");
  const muted = async (address) => number(await sound(address, "GetMute"), "CurrentMute") === 1;

  // → { id, name, visible }, null when it is not installed.
  async function app(address, id) {
    const r = await http(address, ports.http, `/api/v2/applications/${id}`);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`the TV did not tell about the app ${id} (${r.status})`);
    const a = await r.json();
    return a.id ? { id, name: short(a.name), visible: !!a.visible } : null;
  }
  // Closed, not only out of sight: its next start is a fresh one.
  async function stop(address, id) {
    const r = await http(address, ports.http, `/api/v2/applications/${id}`, { method: "DELETE" });
    if (!r.ok) throw new Error(`the TV did not close it (${r.status})`);
  }
  const running = async (address, id) => !!(await (await http(address, ports.http, `/api/v2/applications/${id}`)).json()).running;
  const up = async (address, dial) => (await (await http(address, ports.dial, `/ws/apps/${dial}`)).text()).includes("<state>running<");
  async function start(address, id) {
    const r = await http(address, ports.http, `/api/v2/applications/${id}`, { method: "POST" });
    if (!r.ok) throw new Error(`the TV did not start it (${r.status})`);
  }

  // ── the remote's keys ──
  let line = null; // { address, ws, timer }: kept a while, so the next key goes at once
  function drop() { if (!line) return; clearTimeout(line.timer); line.ws.close(); line = null; }

  // → { ws, token }. Without a token the TV asks the owner whether it may.
  function connect(address, token) {
    return new Promise((resolve, reject) => {
      // Its certificate is its own, signed by nobody: there is nothing to check it against.
      const ws = new WebSocket(`${secure ? "wss" : "ws"}://${address}:${ports.keys}/api/v2/channels/samsung.remote.control?name=${encodeURIComponent(NAME)}${token ? `&token=${token}` : ""}`, { rejectUnauthorized: false });
      const no = (e) => { clearTimeout(timer); ws.terminate(); reject(e); };
      const timer = setTimeout(() => no(token ? silent("the TV does not take keys right now") : new Error("nobody chose Allow on the TV")), token ? CONNECT_MS : ALLOW_MS);
      ws.on("error", () => no(silent("the TV does not answer")));
      ws.on("close", () => no(new Error("the TV closed the line")));
      ws.on("message", (raw) => {
        const m = JSON.parse(raw);
        if (m.event === "ms.channel.connect") { clearTimeout(timer); resolve({ ws, token: m.data?.token ?? token }); }
        else if (m.event === "ms.channel.unauthorized") no(Object.assign(new Error("the TV does not allow it"), { refused: true }));
        else if (m.event === "ms.channel.timeOut") no(new Error("nobody chose Allow on the TV"));
      });
    });
  }
  async function open(address, token) {
    if (line?.address !== address || line.ws.readyState !== WebSocket.OPEN) {
      drop();
      const { ws } = await connect(address, token), mine = line = { address, ws, timer: null };
      ws.on("close", () => { if (line === mine) { clearTimeout(mine.timer); line = null; } });
    }
    clearTimeout(line.timer);
    line.timer = setTimeout(drop, idleMs);
    line.timer.unref();
    return line.ws;
  }
  // key: its name on the remote ("KEY_HOME").
  async function press(address, token, key) {
    const ws = await open(address, token);
    await new Promise((resolve, reject) => ws.send(JSON.stringify({ method: "ms.remote.control", params: { Cmd: "Click", DataOfCmd: key, Option: "false", TypeOfRemote: "SendRemoteKey" } }), (e) => (e ? reject(e) : resolve())));
  }
  // Every app on it → [{ id, name }]; null from a TV that does not tell.
  async function installed(address, token) {
    const ws = await open(address, token);
    return new Promise((resolve) => {
      const end = (list) => { clearTimeout(timer); ws.off("message", hear); resolve(list); };
      const timer = setTimeout(() => end(null), LIST_MS);
      const hear = (raw) => { const m = JSON.parse(raw); if (m.event === "ed.installedApp.get" && Array.isArray(m.data?.data)) end(m.data.data.map((a) => ({ id: a.appId, name: short(a.name) }))); };
      ws.on("message", hear);
      ws.send(JSON.stringify({ method: "ms.channel.emit", params: { event: "ed.installedApp.get", to: "host" } }));
    });
  }

  // A page in its browser. Started over the remote's line; whether it arrived only the page itself can tell.
  async function browse(address, token, url) {
    const ws = await open(address, token);
    ws.send(JSON.stringify({ method: "ms.channel.emit", params: { event: "ed.apps.launch", to: "host", data: { appId: "org.tizen.browser", action_type: "NATIVE_LAUNCH", metaTag: url } } }));
  }

  return {
    browse, about, volume, muted, app, start, stop, running, up, press, installed, close: drop,
    setVolume: (address, v) => sound(address, "SetVolume", `<DesiredVolume>${v}</DesiredVolume>`),
    setMuted: (address, on) => sound(address, "SetMute", `<DesiredMute>${on ? 1 : 0}</DesiredMute>`),
    // Asks for the owner's Allow on the TV → its token.
    async pair(address) { const { ws, token } = await connect(address, null); ws.close(); return token ?? ""; },
  };
}
