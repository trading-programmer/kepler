// The posters on the Films page: fetched from Wikipedia (films) and TVmaze (series) when one is first shown, then kept on this computer. A few at a
// time, and slower when it says so.
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const AT_ONCE = 2, MAX = 2_000_000, TYPES = { ".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif" };

export function createPosters({ dir, get = fetch }) {
  const coming = new Map(), queue = [];
  let busy = 0, wait = 0; // wait: until when nothing is asked, for all of them
  const turn = () => new Promise((go) => { if (busy < AT_ONCE) { busy++; go(); } else queue.push(go); });
  // The newest first: what is on the screen now.
  const done = () => { const next = queue.pop(); if (next) next(); else busy--; };

  async function load(url, to) {
    await turn();
    try {
      for (let i = 0; ; i++) {
        if (wait > Date.now()) await sleep(wait - Date.now());
        const r = await get(url, { headers: { "User-Agent": "film-posters/1.0" }, signal: AbortSignal.timeout(20_000) });
        if (r.status === 429 && i < 6) { wait = Date.now() + Math.min(30, Number(r.headers.get("retry-after")) || 2 * (i + 1)) * 1000; continue; }
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const body = Buffer.from(await r.arrayBuffer());
        if (!body.length || body.length > MAX || !String(r.headers.get("content-type")).startsWith("image/")) throw new Error("not a picture");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(`${to}.part`, body);
        fs.renameSync(`${to}.part`, to);
        return;
      }
    } finally { done(); }
  }
  let filling = false;
  return {
    // All of them, one after the other and behind what is looked at, so that later nothing has to be waited for.
    async fill(list, stopped) {
      if (filling) return;
      filling = true;
      let failed = 0;
      for (const { id, poster } of list) {
        if (stopped() || failed > 5) break;
        if (poster) await this.file(id, poster).then(() => { failed = 0; }, () => { failed++; });
      }
      filling = false;
    },
    async file(id, url) {
      const ext = path.extname(new URL(url).pathname).toLowerCase().replace(".jpeg", ".jpg"), type = TYPES[ext];
      if (!type) throw new Error("no picture");
      const to = path.join(dir, id + ext);
      if (!fs.existsSync(to)) {
        if (!coming.has(id)) coming.set(id, load(url, to).finally(() => coming.delete(id)));
        await coming.get(id);
      }
      return { file: to, type };
    },
  };
}
