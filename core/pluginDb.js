// A plugin's own tables: numbered migrations, each run once per plugin and recorded in plugin_migrations.

import db from "./db.js";

db.exec(`CREATE TABLE IF NOT EXISTS plugin_migrations (
  plugin TEXT NOT NULL,
  version INTEGER NOT NULL,
  applied_at TEXT NOT NULL,
  PRIMARY KEY (plugin, version)
)`);

export function migrate(plugin, version, sql) {
  if (!Number.isInteger(version) || version < 1) throw new Error(`[plugin:${plugin}] migration version must be a positive integer`);
  const done = db.prepare("SELECT 1 FROM plugin_migrations WHERE plugin = ? AND version = ?").get(plugin, version);
  if (done) return false;
  db.transaction(() => {
    db.exec(sql);
    db.prepare("INSERT INTO plugin_migrations (plugin, version, applied_at) VALUES (?, ?, ?)").run(plugin, version, new Date().toISOString());
  })();
  return true;
}
