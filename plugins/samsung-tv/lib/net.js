// Finding Samsung TVs in the home network and waking one: SSDP, where everything that plays media answers a question to everybody, and
// Wake-on-LAN, the packet its network card listens for while it is off.
import dgram from "node:dgram";
import os from "node:os";

const SSDP = "239.255.255.250", TARGET = "urn:schemas-upnp-org:device:MediaRenderer:1", LISTEN_MS = 2500;
const QUESTION = `M-SEARCH * HTTP/1.1\r\nHOST: ${SSDP}:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: ${TARGET}\r\n\r\n`;

const homeNets = (nets) => Object.values(nets).flat().filter((a) => a.family === "IPv4" && !a.internal && a.netmask !== "255.255.255.255");
const broadcastOf = (a) => { const mask = a.netmask.split(".").map(Number); return a.address.split(".").map((x, i) => Number(x) | (~mask[i] & 255)).join("."); };

// Sends from each home network this computer is in: a packet leaves through one of them only.
async function fromEach(use, forMs) {
  await Promise.all(homeNets(os.networkInterfaces()).map((a) => new Promise((resolve) => {
    const s = dgram.createSocket("udp4"), end = () => { clearTimeout(timer); try { s.close(); } catch { /* closed by its error */ } resolve(); };
    const timer = setTimeout(end, forMs);
    s.on("error", end); // a network that is just gone
    s.bind(0, a.address, () => { s.setBroadcast(true); use(s, a); });
  })));
}

// This computer's address in the network a TV is in: where the TV reaches it.
export function ownAddressFor(address, nets = os.networkInterfaces()) {
  const num = (ip) => ip.split(".").reduce((n, x) => n * 256 + Number(x), 0) >>> 0;
  const own = homeNets(nets).find((a) => ((num(a.address) ^ num(address)) & num(a.netmask)) === 0);
  if (!own) throw new Error("this computer is not in the TV's network right now");
  return own.address;
}

// → the addresses of the TVs that answer.
export async function search() {
  const found = new Set();
  await fromEach((s) => {
    s.on("message", (raw, from) => { if (/^server:.*samsung/im.test(raw.toString())) found.add(from.address); });
    for (const ms of [0, 400, 1000]) setTimeout(() => { try { s.send(QUESTION, 1900, SSDP, () => {}); } catch { /* closed by its error */ } }, ms);
  }, LISTEN_MS);
  return [...found];
}

export function magicPacket(mac) {
  const m = Buffer.from(mac.replace(/[^0-9a-f]/gi, ""), "hex");
  if (m.length !== 6) throw new Error(`"${mac}" is no network address`);
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(m)]);
}
export async function wake(mac) {
  const packet = magicPacket(mac);
  await fromEach((s, a) => s.send(packet, 9, broadcastOf(a), () => {}), 200);
}
