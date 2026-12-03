// Which app holds the microphone now — Windows keeps it per app under the privacy settings' consent store
// (HKCU\…\CapabilityAccessManager\ConsentStore\microphone: packaged apps by their package, others under NonPackaged by
// their path with # for \). LastUsedTimeStop 0 while the app has it open. One `reg query`, ~50 ms, no admin.
import { execFile } from "node:child_process";

const KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone";
const FILETIME_EPOCH = 116444736000000000n; // 1601-01-01 → 1970-01-01, in 100 ns

const msOf = (hex) => { const v = BigInt(hex); return v > FILETIME_EPOCH ? Number((v - FILETIME_EPOCH) / 10000n) : 0; };

// reg query's output → [{ app, key, startedAt, inUse }]; app is the package's name or the program's file name.
export function parseMicUse(text) {
  const apps = [];
  let cur = null;
  for (const raw of String(text).split(/\r?\n/)) {
    if (raw.startsWith("HKEY_")) {
      const leaf = raw.slice(raw.lastIndexOf("\\") + 1);
      cur = { key: leaf, app: leaf.includes("#") ? leaf.slice(leaf.lastIndexOf("#") + 1) : leaf.replace(/_[a-z0-9]{13}$/, ""), start: 0, stop: null };
      apps.push(cur);
      continue;
    }
    const m = cur && raw.match(/^\s+LastUsedTime(Start|Stop)\s+REG_QWORD\s+(0x[0-9a-f]+)/i);
    if (m) cur[m[1].toLowerCase()] = msOf(m[2]);
  }
  return apps.filter((a) => a.start > 0 && a.stop != null)
    .map((a) => ({ app: a.app, key: a.key, startedAt: new Date(a.start).toISOString(), inUse: a.stop === 0 }));
}

// The first watched app that holds the microphone: watch is a list of name parts ("Teams"), compared without case.
export function holderOf(uses, watch) {
  const terms = (watch ?? []).map((w) => String(w).trim().toLowerCase()).filter(Boolean);
  if (!terms.length) return null;
  return uses.find((u) => u.inUse && terms.some((t) => u.key.toLowerCase().includes(t))) ?? null;
}

export function readMicUse({ execFileImpl = execFile } = {}) {
  return new Promise((resolve, reject) => {
    execFileImpl("reg.exe", ["query", KEY, "/s"], { windowsHide: true, timeout: 15_000, maxBuffer: 4 << 20 }, (err, stdout) => {
      if (err) reject(new Error(`reading which app uses the microphone: ${err.message}`));
      else resolve(parseMicUse(stdout));
    });
  });
}
