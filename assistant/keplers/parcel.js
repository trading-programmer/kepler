// Files that go along with a message between two sessions: read here, written there into a folder of its own under
// data/from-keplers/ — never over anything —, where the session that gets them looks at them before it uses them.
import fs from "node:fs";
import path from "node:path";

const MAX_BYTES = 9 * 1024 * 1024, MAX_FILES = 400; // one encrypted message holds it (net.js MAX_MESSAGE, base64 and all)
const SKIP = new Set(["node_modules", ".git"]);
const INBOX = path.resolve("data", "from-keplers"), KEEP_MS = 30 * 86_400_000;

// Files and folders by their absolute paths → [{ path: "plugin/server.js", data: base64 }]
export async function pack(paths) {
  const out = [];
  let bytes = 0;
  async function take(file, as) {
    const st = await fs.promises.lstat(file);
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      for (const f of (await fs.promises.readdir(file)).sort()) if (!SKIP.has(f)) await take(path.join(file, f), `${as}/${f}`);
      return;
    }
    if (!st.isFile()) return;
    bytes += st.size;
    if (bytes > MAX_BYTES || out.length >= MAX_FILES) throw new Error(`too much to send along: at most ${MAX_BYTES / 1024 / 1024} MB and ${MAX_FILES} files`);
    out.push({ path: as, data: (await fs.promises.readFile(file)).toString("base64") });
  }
  for (const p of paths) {
    if (!path.isAbsolute(p)) throw new Error(`not an absolute path: ${p}`);
    if (!fs.existsSync(p)) throw new Error(`there is no ${p}`);
    await take(p, path.basename(p));
  }
  return out;
}

const NAME = /^[^<>:"|?*\\\u0000-\u001f]{1,160}$/;
// What came along → the folder it was written to. A name that would lead anywhere else is refused.
export async function unpack(files, from, { inbox = INBOX, now = new Date() } = {}) {
  if (!Array.isArray(files) || !files.length || files.length > MAX_FILES) throw new Error("no files in it");
  const parts = files.map((f) => {
    const p = String(f?.path ?? "").split("/");
    if (typeof f?.data !== "string" || !p.every((x) => NAME.test(x) && x !== "." && x !== ".." && !/[. ]$/.test(x))) throw new Error(`a file has no usable name: ${String(f?.path).slice(0, 80)}`);
    return { p, data: Buffer.from(f.data, "base64") };
  });
  await fs.promises.mkdir(inbox, { recursive: true });
  for (const d of await fs.promises.readdir(inbox)) {
    const old = path.join(inbox, d);
    if (now - (await fs.promises.stat(old)).mtime > KEEP_MS) await fs.promises.rm(old, { recursive: true, force: true });
  }
  const stamp = now.toISOString().slice(0, 19).replace(/[T:]/g, "-"), who = String(from).replace(/[^\p{L}\p{N}-]+/gu, "-").slice(0, 40) || "kepler";
  const folder = await fs.promises.mkdtemp(path.join(inbox, `${stamp}-${who}-`));
  for (const { p, data } of parts) {
    const file = path.join(folder, ...p);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, data, { flag: "wx" });
  }
  return { folder, files: parts.map(({ p }) => p.join("/")) };
}
