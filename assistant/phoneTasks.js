// What the phone app does at once for the server, on the owner's word: it takes a task from the request it holds open for
// its messages (GET /api/chat/proactive-wait, "Messages at once") and reports how it went (POST /api/mobile/task).
// The tasks: "play" { app } — the play key pressed on the phone, for the app of that package name.

import { randomUUID } from "node:crypto";

const REPORT_MS = 20_000; // the app starts another one and watches until it is heard
const BETWEEN_MS = 3_000; // between two requests the app holds none for a moment

const phones = new Map(); // the device's name → { can, tablet, give(task) }, the one that asked last at the end
const reports = new Map(); // task id → what takes the phone's report
const arrivals = new Set(); // told when a phone starts to wait

// A device waits. give(task): its request answers with it. A new request of a device replaces its last one, which may
// hang on a network the phone has left. → the end of the wait.
export function phoneWaits({ device, tablet = false, can = [], give }) {
  const phone = { can, tablet, give };
  phones.delete(device);
  phones.set(device, phone);
  for (const look of [...arrivals]) look();
  return () => { if (phones.get(device) === phone) phones.delete(device); };
}

// The device for a task: the one named, else the phone that asked last, else a tablet.
function deviceFor(kind, device) {
  const able = [...phones].filter(([, p]) => p.can.includes(kind)).reverse();
  return able.find(([name]) => name === device) ?? able.find(([, p]) => !p.tablet) ?? able[0] ?? null;
}

async function waitingDevice(kind, device, betweenMs) {
  const now = deviceFor(kind, device);
  if (now) return now;
  return new Promise((resolve) => {
    const end = (found) => { clearTimeout(timer); arrivals.delete(look); resolve(found); };
    const look = () => { const found = deviceFor(kind, device); if (found) end(found); };
    const timer = setTimeout(() => end(null), betweenMs);
    arrivals.add(look);
  });
}

const failed = (code, message) => Object.assign(new Error(message), { code });

// → { device } once the phone did it. Throws with code NO_PHONE (none is waiting), PHONE_SILENT (no report in time) or
// PHONE_FAILED (its own words).
export async function askPhone(kind, args = {}, { device = null, reportMs = REPORT_MS, betweenMs = BETWEEN_MS } = {}) {
  const found = await waitingDevice(kind, device, betweenMs);
  if (!found) throw failed("NO_PHONE", "The phone is not connected. Turn on \"Messages at once\" in the settings of its Kepler app.");
  const [name, phone] = found, id = randomUUID();
  phones.delete(name); // its request is used up: the next task waits for the next one
  const report = new Promise((resolve) => reports.set(id, resolve));
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), reportMs); });
  try {
    phone.give({ id, kind, ...args });
    const r = await Promise.race([report, late]);
    if (!r) throw failed("PHONE_SILENT", `${name} did not answer.`);
    if (!r.ok) throw failed("PHONE_FAILED", r.error || `${name} could not do it.`);
    return { device: name };
  } finally {
    clearTimeout(timer);
    reports.delete(id);
  }
}

// The phone's report. → whether somebody still waited for it.
export function phoneReports(id, { ok, error = null }) {
  const take = reports.get(id);
  take?.({ ok, error });
  return !!take;
}
