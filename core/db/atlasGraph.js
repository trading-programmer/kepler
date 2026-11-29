// core/db/atlasGraph.js — the atlas's derived graph (units, edges, who changed what, files, cluster members) in a
// database file of its own, attached as schema `atlas` to each connection that reads it. No import of connection.js: the
// build worker writes a file with it, and the knowledge MCP server and the scripts attach one on their own read-only
// handles.
//
// Why a file: replacing the graph's tables inside kepler.db would hold the write lock for seconds (a DROP reads every
// page it frees), and the main connection waits for that lock synchronously. A file the worker writes alone takes no
// lock anyone waits on; the old graph goes by deleting its file.
import Database from "better-sqlite3";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";

// The graph's tables. `index`: the column of each one's second index, built once its rows are in. The primary key leads
// the columns, and the rows go in by it; the tables keyed by two columns are WITHOUT ROWID (else the key's own index
// beside each table would be a large share of the graph's size).
export const ATLAS_GRAPH_TABLES = {
  atlas_nodes: { index: "cluster", columns: `(
    key TEXT PRIMARY KEY,
    repo TEXT NOT NULL,
    kind TEXT NOT NULL,
    path TEXT NOT NULL,
    name TEXT NOT NULL,
    activation REAL NOT NULL DEFAULT 0,
    commits INTEGER NOT NULL DEFAULT 0,
    week INTEGER NOT NULL DEFAULT 0,
    prior INTEGER NOT NULL DEFAULT 0,
    lastChangedAt TEXT,
    cluster INTEGER,
    subjects TEXT NOT NULL DEFAULT '[]'
  )` },
  atlas_edges: { index: "b", columns: `(
    a TEXT NOT NULL,
    b TEXT NOT NULL,
    together REAL NOT NULL DEFAULT 0,
    coact REAL NOT NULL DEFAULT 0,
    support INTEGER NOT NULL DEFAULT 0,
    anatomy REAL NOT NULL DEFAULT 0,
    weight REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (a, b)
  ) WITHOUT ROWID` },
  atlas_changed: { index: "node", columns: `(
    entity TEXT NOT NULL,
    node TEXT NOT NULL,
    weight REAL NOT NULL,
    commits INTEGER NOT NULL,
    lastAt TEXT NOT NULL,
    PRIMARY KEY (entity, node)
  ) WITHOUT ROWID` },
  // Every file at the mainline and its unit: what a path in a fact or a diff names.
  atlas_files: { columns: `(
    repo TEXT NOT NULL,
    path TEXT NOT NULL,
    node TEXT NOT NULL,
    PRIMARY KEY (repo, path)
  ) WITHOUT ROWID` },
  atlas_members: { index: "cluster", columns: `(
    node TEXT NOT NULL,
    cluster INTEGER NOT NULL,
    share REAL NOT NULL,
    PRIMARY KEY (node, cluster)
  ) WITHOUT ROWID` },
};

// Where the server's connection finds the live graph: the file's name in kv_meta, beside kepler.db.
export const GRAPH_FILE_KEY = "atlas:graphFile";

const byKey = (x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0);

// A build's graph as each table's rows.
export function graphRows({ files = {}, nodes = [], edges = [], changed = [], members = [] }) {
  return {
    atlas_nodes: nodes.map((n) => [n.key, n.repo, n.kind, n.path, n.name, n.activation, n.commits, n.week ?? 0, n.prior ?? 0,
      n.lastChangedAt ?? null, n.cluster ?? null, JSON.stringify(n.subjects ?? [])]),
    atlas_edges: edges.map((e) => [e.a, e.b, e.together, e.coact, e.support, e.anatomy, e.weight]),
    atlas_changed: changed.map((c) => [c.entity, c.node, c.weight, c.commits, c.lastAt]),
    atlas_files: Object.entries(files).flatMap(([repo, list]) => list.map(([path, node]) => [repo, path, node])),
    atlas_members: members.map((m) => [m.node, m.cluster, m.share]),
  };
}

// Writes a graph to a new file (one a run cut off goes first). No journal and no sync: nobody reads the file before it
// is complete, and one the machine lost half-written is built again. Statistics for the planner go with it (ANALYZE
// within a limit), so a connection's `PRAGMA optimize` has nothing to read later. Returns the seconds it took.
export function writeAtlasGraphFile(file, rows) {
  const t0 = Date.now();
  rmSync(file, { force: true });
  const db = new Database(file);
  try {
    db.pragma("journal_mode = OFF");
    db.pragma("synchronous = OFF");
    for (const [table, { columns, index }] of Object.entries(ATLAS_GRAPH_TABLES)) {
      const list = rows[table] ?? [];
      db.exec(`CREATE TABLE ${table} ${columns}`);
      if (list.length) {
        list.sort(byKey);
        const ins = db.prepare(`INSERT INTO ${table} VALUES (${list[0].map(() => "?").join(", ")})`);
        db.transaction(() => { for (const r of list) ins.run(r); })();
      }
      if (index) db.exec(`CREATE INDEX ${table}_${index} ON ${table}(${index})`);
    }
    db.pragma("analysis_limit = 1000");
    db.exec("ANALYZE");
  } finally {
    db.close();
  }
  return (Date.now() - t0) / 1000;
}

// Attaches a graph file as `atlas` (the one attached before, if any, detached first). Unqualified names find it: no
// table of these names is left in kepler.db.
export function attachAtlasGraph(db, file) {
  if (db.prepare("SELECT 1 FROM pragma_database_list WHERE name = 'atlas'").get()) db.exec("DETACH DATABASE atlas");
  db.prepare("ATTACH DATABASE ? AS atlas").run(file);
}

// A reader's handle on kepler.db (the knowledge MCP server, the scripts): the live graph attached. None named yet (the
// server has not opened the database yet): nothing is attached.
export function attachLiveAtlasGraph(db) {
  const name = db.prepare("SELECT value FROM kv_meta WHERE key = ?").pluck().get(GRAPH_FILE_KEY);
  if (name) attachAtlasGraph(db, join(dirname(db.name), name));
  return name ?? null;
}
