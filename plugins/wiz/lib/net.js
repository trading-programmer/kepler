// The way to the lamps: WiZ lamps listen on UDP port 38899 of the home network for one JSON object a packet and answer to
// where it came from. No cloud, no account, no pairing. A packet may get lost, so every question is asked again until it is
// answered; all of them may be asked twice without harm. It has a number, which the answer repeats: one that comes late, to
// the question before, is not taken for this one's.
import dgram from "node:dgram";
import os from "node:os";

export const PORT = 38899;
const TRIES_MS = [0, 250, 600, 1100, 1800], GIVE_UP_MS = 2600; // when a question is asked, and when nobody is there
const ROUNDS_MS = [0, 350, 900], ROUND_MS = 1700;              // the same for the question to everybody

// The broadcast address of each home network this computer is in: 255.255.255.255 leaves through one of them only.
export function broadcasts(nets = os.networkInterfaces()) {
  const out = new Set();
  for (const a of Object.values(nets).flat()) {
    if (a.family !== "IPv4" || a.internal || a.netmask === "255.255.255.255") continue;
    const mask = a.netmask.split(".").map(Number);
    out.add(a.address.split(".").map((x, i) => Number(x) | (~mask[i] & 255)).join("."));
  }
  return [...out];
}

// everybody(): the addresses all lamps hear, "host" or "host:port" (a test's lamps have ports of their own); pace: a
// test's own, below 1 it waits shorter.
export function createNet({ everybody = broadcasts, pace = 1, log }) {
  let socket = null, opening = null, asked = 0;
  const waits = new Map(); // a question's number → { address, take } who waits for its answer
  let onPilot = null;      // while everybody is asked: { id, take } whoever answers

  const at = (address) => { const [host, port] = address.split(":"); return [Number(port ?? PORT), host]; };
  const nameOf = ({ address, port }) => (port === PORT ? address : `${address}:${port}`);

  function open() {
    if (socket) return Promise.resolve(socket);
    return opening ??= new Promise((resolve, reject) => {
      const s = dgram.createSocket("udp4");
      s.on("error", (e) => { reject(e); if (socket === s) { socket = null; log.warn(`the line to the lamps broke: ${e.message}`); } s.close(); });
      s.on("message", (raw, from) => {
        let m;
        try { m = JSON.parse(raw.toString()); } catch { return; } // not a lamp's
        if (!m?.id) return; // nor an answer
        const address = nameOf(from), w = waits.get(m.id);
        if (w?.address === address) w.take(m);
        if (m.id === onPilot?.id && m.result?.mac) onPilot.take(address, m.result);
      });
      s.bind(0, () => { s.setBroadcast(true); s.unref(); socket = s; resolve(s); });
    }).finally(() => { opening = null; });
  }
  // A network that is just gone (Wi-Fi switched) refuses the packet: the next try may get through.
  const send = (s, address, text) => new Promise((resolve) => s.send(text, ...at(address), () => resolve()));

  // One question to one lamp → its result. Throws when it does not answer, or says no.
  async function ask(address, method, params = {}) {
    const s = await open(), id = ++asked, text = JSON.stringify({ id, method, params });
    let timers = [];
    try {
      const m = await new Promise((resolve, reject) => {
        waits.set(id, { address, take: resolve });
        timers = [...TRIES_MS.map((ms) => setTimeout(() => send(s, address, text), ms * pace)), setTimeout(() => reject(Object.assign(new Error("it does not answer"), { silent: true })), GIVE_UP_MS * pace)];
      });
      if (m.error) throw new Error(`it said no: ${m.error.message ?? "no reason given"} (${m.error.code ?? "?"})`);
      return m.result ?? {};
    } finally {
      timers.forEach(clearTimeout);
      waits.delete(id);
    }
  }

  // Asks everybody → [address, state] of each lamp that answers.
  let round = null;
  function everyone() {
    return round ??= (async () => {
      const s = await open(), id = ++asked, text = JSON.stringify({ id, method: "getPilot", params: {} }), found = new Map();
      onPilot = { id, take: (address, pilot) => found.set(pilot.mac, [address, pilot]) };
      try {
        for (const [i, ms] of ROUNDS_MS.entries()) {
          await new Promise((r) => setTimeout(r, (ms - (ROUNDS_MS[i - 1] ?? 0)) * pace));
          await Promise.all(everybody().map((address) => send(s, address, text)));
        }
        await new Promise((r) => setTimeout(r, (ROUND_MS - ROUNDS_MS.at(-1)) * pace));
      } finally { onPilot = null; }
      return [...found.values()];
    })().finally(() => { round = null; });
  }

  return { ask, everyone, close() { socket?.close(); socket = null; } };
}
