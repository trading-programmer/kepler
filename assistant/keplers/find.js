// The Keplers in this network: a small UDP question to everyone, answered by each one whose owner switched "Other
// Keplers" on, with its name and port. Nothing else is said, and only to an address of a home, office or Tailscale network.
import dgram from "node:dgram";
import os from "node:os";

export const FIND_PORT = 48081;
const SEARCH_MS = 1500, MAX = 500;
const NEAR = /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;

const read = (buf) => { if (buf.length > MAX) return null; try { const m = JSON.parse(buf.toString("utf8")); return m?.kepler === 1 ? m : null; } catch { return null; } };
// What another one calls itself or something of its own: one line of plain text, whatever was sent.
export const oneLine = (s, max) => (typeof s === "string" ? s.slice(0, 4 * max).replace(/[\p{C}<>]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");
export const cleanName = (s) => oneLine(s, 40);

// Every IPv4 network's broadcast address.
export function broadcasts(nets = os.networkInterfaces()) {
  const of = ({ address, netmask }) => { const m = netmask.split(".").map(Number); return address.split(".").map((x, i) => (Number(x) & m[i]) | (~m[i] & 255)).join("."); };
  const own = Object.values(nets).flat().filter((n) => n.family === "IPv4" && !n.internal);
  return [...new Set([...own.map(of), "255.255.255.255"])];
}

// me(): { id, name, port } as others see it.
export function answerSearches({ me, port = FIND_PORT, log = console }) {
  const s = dgram.createSocket({ type: "udp4", reuseAddr: true });
  let said = false;
  s.on("error", (e) => { if (!said) log.warn(`[keplers] cannot be found in this network: ${e.message}`); said = true; });
  s.on("message", (buf, from) => {
    const m = read(buf);
    if (typeof m?.ask !== "string" || !from.port || !NEAR.test(from.address)) return;
    const mine = me();
    if (m.ask !== mine.id) s.send(JSON.stringify({ kepler: 1, ...mine }), from.port, from.address, () => {}); // who asked may be gone again
  });
  s.bind(port);
  s.unref();
  return { close: () => { try { s.close(); } catch { /* closed already */ } } };
}

// → [{ id, name, address }]
export function search({ id, port = FIND_PORT, ms = SEARCH_MS, to = broadcasts() }) {
  return new Promise((resolve, reject) => {
    const found = new Map(), s = dgram.createSocket("udp4");
    s.on("error", (e) => { s.close(); reject(e); });
    s.on("message", (buf, from) => {
      const m = read(buf);
      if (typeof m?.id !== "string" || m.id === id || !Number.isInteger(m.port) || m.port < 1 || m.port > 65535) return;
      found.set(m.id, { id: m.id, name: cleanName(m.name) || from.address, address: `${from.address}:${m.port}` });
    });
    s.bind(0, () => {
      s.setBroadcast(true);
      const ask = JSON.stringify({ kepler: 1, ask: id });
      // Twice: Wi-Fi drops a broadcast now and then. A network that takes none (a VPN's) is no reason to fail.
      const all = () => { for (const a of to) s.send(ask, port, a, () => {}); };
      all();
      const again = setTimeout(all, ms / 3);
      setTimeout(() => { clearTimeout(again); s.close(); resolve([...found.values()]); }, ms);
    });
  });
}
