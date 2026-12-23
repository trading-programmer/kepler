// core/db/keplers.js — the owner's other Keplers this one is paired with (assistant/keplers/).

import connection from "./connection.js";
import "./schema.js";
import { safeParse } from "./util.js";

// What a paired Kepler may have done here from the start; having work done is the owner's to allow.
export const RIGHTS = { voice: true, ask: true, tell: true, act: false };

// db: a test's own.
export function keplerStore(db = connection) {
  const of = (r) => r && {
    id: r.id, name: r.name, key: Buffer.from(r.key, "base64"), address: r.address,
    may: { ...RIGHTS, ...safeParse(r.may) }, about: safeParse(r.about), pairedAt: r.pairedAt, seenAt: r.seenAt,
  };
  const set = (id, column, value) => db.prepare(`UPDATE keplers SET ${column} = ? WHERE id = ?`).run(value, id);
  const get = (id) => of(db.prepare("SELECT * FROM keplers WHERE id = ?").get(id)) ?? null;
  return {
    get,
    all: () => db.prepare("SELECT * FROM keplers ORDER BY name, id").all().map(of),
    // Paired again, it keeps what it may do here.
    add: ({ id, name, key, address }) => db.prepare(`INSERT INTO keplers (id, name, key, address, may, pairedAt) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET name = excluded.name, key = excluded.key, address = excluded.address, pairedAt = excluded.pairedAt`)
      .run(id, name, key.toString("base64"), address ?? null, JSON.stringify(RIGHTS), new Date().toISOString()),
    remove: (id) => db.prepare("DELETE FROM keplers WHERE id = ?").run(id).changes > 0,
    setMay: (id, may) => set(id, "may", JSON.stringify(may)),
    seen: (id) => set(id, "seenAt", new Date().toISOString()),
    setAbout(id, about) { set(id, "about", JSON.stringify(about)); if (about.name) set(id, "name", about.name); },
  };
}
