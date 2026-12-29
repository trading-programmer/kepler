// Files that go along with a message between two sessions: read here piece by piece, written there into a folder of its own
// under data/from-keplers/ — never over anything —, where the session that gets them looks at them before it uses them. A
// piece that was lost with the line is sent again: a voice of 60 MB outlives a restart of the other one's network.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { SECRET_PATH } from "../../scripts/delegate-guard.mjs";

const PIECE = 2 * 1024 * 1024, MAX_BYTES = 1024 * 1024 * 1024, MAX_FILES = 2000;
const SKIP = new Set(["node_modules", ".git"]);
const DATA = path.resolve("data"), INBOX = path.join(DATA, "from-keplers"), KEEP_MS = 30 * 86_400_000, OPEN_MS = 2 * 60 * 60_000;
const TRIES = 12, AGAIN_MS = 5_000;
// Files that hold secrets by their names, beyond the ones no session may read (SECRET_PATH): password lists, key stores, a
// tool's settings with keys in them. Code that is only called so goes along.
const SECRET_FILE = /passw(or[dt]|ö|oe)|passwd|kennw(o|ö|oe)rt|api[-_. ]?keys?|\.(kdbx?|jks|keystore|ppk|tfvars|tfstate)(\.|$)|^(kubeconfig|local\.settings\.json|auth\.json|service[-_]?account.*\.json)$/i;
const CODE = /\.([cm]?[jt]sx?|py|cs|kt|java|go|rs|rb|php|ps1|sh|sql|html?|s?css|svg|vue)$/i;
export const secretByName = (file) => SECRET_PATH.test(file) || (SECRET_FILE.test(path.basename(file).normalize("NFC")) && !CODE.test(file));
const holdsSecrets = (file, st) => (st.isFile() ? secretByName(file) : SECRET_PATH.test(file));

// Files and folders by their absolute paths → { files: [{ file, path: "plugin/server.js", size }], left: what stays here }.
// What holds secrets does, and Kepler's own data folder: its database keeps the other Keplers' keys, and the chats are
// there too. A folder in it (a voice, a plugin) may go, named itself.
export async function survey(paths, { data = DATA } = {}) {
  const out = [], left = [], same = (a, b) => path.relative(a, b) === "";
  let bytes = 0;
  async function take(file, as, named = false) {
    const st = await fs.promises.lstat(file);
    if (st.isSymbolicLink()) return;
    if (holdsSecrets(file, st) || same(file, data) || (!st.isDirectory() && same(path.dirname(file), data))) {
      if (named) throw new Error(`it stays on this computer, it holds secrets or Kepler's own data: ${file}`);
      left.push(as);
      return;
    }
    if (st.isDirectory()) {
      for (const f of (await fs.promises.readdir(file)).sort()) if (!SKIP.has(f)) await take(path.join(file, f), `${as}/${f}`);
      return;
    }
    if (!st.isFile()) return;
    bytes += st.size;
    if (bytes > MAX_BYTES || out.length >= MAX_FILES) throw new Error(`too much to send along: at most ${MAX_BYTES / 1024 ** 3} GB and ${MAX_FILES} files`);
    out.push({ file, path: as, size: st.size });
  }
  for (const p of paths) {
    if (!path.isAbsolute(p)) throw new Error(`not an absolute path: ${p}`);
    if (!fs.existsSync(p)) throw new Error(`there is no ${p}`);
    await take(path.resolve(p), path.basename(p), true);
  }
  if (!out.length) throw new Error(`there is nothing in it to send along${left.length ? `; what holds secrets stays here: ${left.slice(0, 20).join(", ")}` : ""}`);
  return { files: out, left };
}

// Sends them; ask(input): the other Kepler's "parcel" → resolves when the parcel is whole there, with its id.
export async function dispatch(files, ask, { piece = PIECE, againMs = AGAIN_MS } = {}) {
  const id = crypto.randomUUID();
  const sure = async (input) => {
    for (let n = 1; ; n++) {
      try { return await ask({ id, ...input }); } catch (e) {
        if (n >= TRIES || !/not connected|no answer within|line closed|newer line|went silent/.test(e.message)) throw e;
        await new Promise((r) => { setTimeout(r, againMs); });
      }
    }
  };
  for (const f of files) {
    const h = await fs.promises.open(f.file), sum = crypto.createHash("sha256");
    try {
      let at = 0;
      do {
        const { bytesRead, buffer } = await h.read(Buffer.alloc(piece), 0, piece, at), part = buffer.subarray(0, bytesRead);
        sum.update(part);
        const last = bytesRead < piece || at + bytesRead >= f.size;
        await sure({ path: f.path, at, data: part.toString("base64"), ...(last && { sha256: sum.digest("hex") }) });
        at += bytesRead;
        if (last) break;
      } while (true);
    } finally { await h.close(); }
  }
  return id;
}

const NAME = /^[^<>:"|?*\\\u0000-\u001f]{1,160}$/;
// The parcels that come in here. A name that would lead anywhere but into its folder is refused.
export function createInbox({ inbox = INBOX, now = Date.now } = {}) {
  const open = new Map(); // sender and id → { folder, files, bytes, at, busy }
  async function begin(from) {
    await fs.promises.mkdir(inbox, { recursive: true });
    for (const d of await fs.promises.readdir(inbox)) {
      const old = path.join(inbox, d);
      if (now() - (await fs.promises.stat(old)).mtimeMs > KEEP_MS) await fs.promises.rm(old, { recursive: true, force: true });
    }
    for (const [k, p] of open) if (now() - p.at > OPEN_MS) open.delete(k);
    const stamp = new Date(now()).toISOString().slice(0, 19).replace(/[T:]/g, "-"), who = String(from.name).replace(/[^\p{L}\p{N}-]+/gu, "-").slice(0, 40) || "kepler";
    return { folder: await fs.promises.mkdtemp(path.join(inbox, `${stamp}-${who}-`)), files: new Map(), bytes: 0 };
  }
  async function write(p, { path: name, at, data, sha256 }) {
    const parts = String(name ?? "").split("/");
    if (typeof data !== "string" || !Number.isInteger(at) || at < 0 || !parts.every((x) => NAME.test(x) && !/[. ]$/.test(x))) throw new Error(`a file has no usable name: ${String(name).slice(0, 80)}`);
    const file = path.join(p.folder, ...parts), buf = Buffer.from(data, "base64"), has = p.files.get(name);
    if (!has && p.files.size >= MAX_FILES) throw new Error("too many files");
    const size = has?.size ?? 0;
    if (at > size) throw new Error(`a piece of ${name} is missing before this one`);
    if (at === size && !has?.whole) { // else it was here already, and only our word on it got lost
      if ((p.bytes += buf.length) > MAX_BYTES) throw new Error("too much at once");
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(file, buf, { flag: has ? "a" : "wx" });
      p.files.set(name, { size: size + buf.length, whole: false });
    }
    if (!sha256 || p.files.get(name).whole) return;
    const sum = crypto.createHash("sha256");
    for await (const c of fs.createReadStream(file)) sum.update(c);
    if (sum.digest("hex") !== sha256) throw new Error(`${name} did not arrive whole`);
    p.files.get(name).whole = true;
  }
  return {
    async take(input, from) {
      if (!/^[\w-]{8,64}$/.test(input?.id ?? "")) throw new Error("no parcel");
      const k = `${from.id} ${input.id}`;
      if (!open.has(k)) open.set(k, { at: now(), ready: begin(from), line: Promise.resolve() });
      const p = open.get(k);
      p.at = now();
      Object.assign(p, await p.ready);
      const run = p.line.then(() => write(p, input));
      p.line = run.catch(() => {});
      await run;
      return { has: p.files.get(input.path).size };
    },
    // Whole, for the message it came with → { folder, files }
    close(id, from) {
      const k = `${from.id} ${id}`, p = open.get(k);
      if (!p?.files?.size || [...p.files.values()].some((f) => !f.whole)) throw new Error("what was sent along did not arrive whole");
      open.delete(k);
      return { folder: p.folder, files: [...p.files.keys()] };
    },
  };
}
