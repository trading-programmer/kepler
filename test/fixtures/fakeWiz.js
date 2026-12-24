// A WiZ lamp as it behaves on the network: one JSON object a packet, answered to where it came from. For the tests, on a
// port of its own. lose: so many packets it does not hear; silent: no power; late: its answer
// comes a second time so many milliseconds later, as to a question asked twice, and with it what is no answer.
import dgram from "node:dgram";

const NO = { code: -32602, message: "Invalid params" };

export async function fakeWiz({ mac, room = 7, module = "ESP14_SHTW1C_01", model = { cctRange: [2700, 2700, 6500, 6500] }, pilot = {}, rhythm = null, lose = 0, late = 0 } = {}) {
  const s = dgram.createSocket("udp4"), heard = new Set(), bright = pilot.dimming ?? 100, e = {
    mac, room, module, pilot: { state: false, sceneId: 0, temp: 2700, dimming: 100, ...pilot }, rhythm, lose, late, silent: false, asked: [], sets: [], address: null,
    // The WiZ app gives it its rhythm, with a brightness of its own: it says so for as long as it follows it. Told nothing
    // but "on" it takes it up again, any brightness or white of its own ends it.
    follow() { Object.assign(e.pilot, { schdPsetId: e.rhythm, temp: 3509, dimming: bright }); delete e.pilot.r; delete e.pilot.g; delete e.pilot.b; e.pilot.sceneId = 0; },
    close: () => new Promise((r) => s.close(r)),
  };
  function set(p) {
    if (Object.keys(p).some((k) => !["state", "dimming", "temp", "r", "g", "b", "c", "w", "sceneId", "speed"].includes(k))) return { error: NO };
    if (p.dimming !== undefined && !(Number.isInteger(p.dimming) && p.dimming >= 10 && p.dimming <= 100)) return { error: NO };
    if (p.temp !== undefined && !(Number.isInteger(p.temp) && p.temp >= 1000 && p.temp <= 10_000)) return { error: NO };
    if (p.state === true && Object.keys(p).length === 1 && e.rhythm) e.follow();
    if (p.dimming !== undefined) delete e.pilot.schdPsetId;
    if (["temp", "r", "sceneId"].some((k) => p[k] !== undefined)) { for (const k of ["schdPsetId", "temp", "r", "g", "b", "c", "w", "speed"]) delete e.pilot[k]; e.pilot.sceneId = 0; }
    Object.assign(e.pilot, p);
    return { result: { success: true } };
  }
  const answers = {
    getPilot: () => ({ result: { mac, rssi: -50, ...e.pilot } }),
    getSystemConfig: () => ({ result: { mac, homeId: 1, ...(e.room && { roomId: e.room }), moduleName: module, fwVersion: "1.39.1" } }),
    getModelConfig: () => (model ? { result: model } : { error: { code: -32601, message: "Method not found" } }),
    setPilot: (p) => set(p),
  };
  s.on("message", (raw, from) => {
    const { id, method, params } = JSON.parse(raw);
    if (e.silent || e.lose-- > 0) return;
    // Asked again under its number, because a busy computer was slow: it does it again, but that counts once.
    const said = answers[method]?.(params) ?? { error: { code: -32601, message: "Method not found" } };
    if (!heard.has(id)) { e.asked.push(method); if (method === "setPilot" && said.result) e.sets.push(params); }
    heard.add(id);
    const answer = JSON.stringify({ method, id, env: "pro", ...said });
    s.send(answer, from.port, from.address);
    if (e.late) setTimeout(() => { for (const x of [answer, "null", '{"method":"getPilot"}']) s.send(x, from.port, from.address); }, e.late);
  });
  await new Promise((r) => s.bind(0, "127.0.0.1", r));
  e.address = `127.0.0.1:${s.address().port}`;
  if (rhythm) e.follow();
  return e;
}
