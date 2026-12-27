// core/db/schema.js — every table, index and migration, in the order they were added. Runs once,
// before any area module prepares a statement.

import db from "./connection.js";

db.exec(`
  CREATE TABLE IF NOT EXISTS usage_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    caller TEXT,
    model TEXT,
    input INTEGER DEFAULT 0,
    output INTEGER DEFAULT 0,
    cacheCreate INTEGER DEFAULT 0,
    cacheRead INTEGER DEFAULT 0,
    costUsd REAL,
    durationMs INTEGER,
    numTurns INTEGER,
    stopReason TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_usage_ts ON usage_events(ts);
  CREATE INDEX IF NOT EXISTS idx_usage_caller ON usage_events(caller);
  CREATE INDEX IF NOT EXISTS idx_usage_model ON usage_events(model);

  CREATE TABLE IF NOT EXISTS insights (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    eventsConsidered INTEGER,
    lookbackHours INTEGER,
    summary TEXT,
    observations TEXT,       -- JSON array
    tone TEXT,
    rawText TEXT,
    acknowledged_at TEXT,
    feedback TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_insights_ts ON insights(ts);

  CREATE TABLE IF NOT EXISTS git_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    repo TEXT NOT NULL,
    hash TEXT NOT NULL,
    author TEXT,
    author_email TEXT,
    subject TEXT,
    refs TEXT,
    files INTEGER DEFAULT 0,
    insertions INTEGER DEFAULT 0,
    deletions INTEGER DEFAULT 0,
    collectedAt TEXT,
    UNIQUE(repo, hash)
  );
  CREATE INDEX IF NOT EXISTS idx_git_ts ON git_events(ts);
  CREATE INDEX IF NOT EXISTS idx_git_repo ON git_events(repo);
  CREATE INDEX IF NOT EXISTS idx_git_email ON git_events(author_email);

  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    action TEXT,
    chatId TEXT,
    sender TEXT,
    payload TEXT NOT NULL    -- full entry JSON
  );
  CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts);
  CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_log(action);
  CREATE INDEX IF NOT EXISTS idx_audit_action_ts ON audit_log(action, ts);
  CREATE INDEX IF NOT EXISTS idx_audit_chat ON audit_log(chatId);
  CREATE INDEX IF NOT EXISTS idx_audit_payload_msgid ON audit_log(json_extract(payload, '$.messageId'));

  CREATE TABLE IF NOT EXISTS learning_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    replyId TEXT UNIQUE NOT NULL,
    timestamp TEXT NOT NULL,
    chatId TEXT,
    contactName TEXT,
    incomingMessage TEXT,
    keplerReply TEXT,
    outcome TEXT NOT NULL,
    groundTruth TEXT,
    diff TEXT,
    embedding BLOB
  );
  CREATE INDEX IF NOT EXISTS idx_learning_chat ON learning_events(chatId);
  CREATE INDEX IF NOT EXISTS idx_learning_ts ON learning_events(timestamp);

  CREATE TABLE IF NOT EXISTS contact_styles (
    chatId TEXT PRIMARY KEY,
    avgLength INTEGER,
    tone TEXT,
    samplePhrases TEXT,      -- JSON array
    positiveCount INTEGER DEFAULT 0,
    correctionCount INTEGER DEFAULT 0,
    updatedAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS embeddings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT,
    type TEXT,
    author TEXT,
    authorId TEXT,
    timestamp TEXT,
    chunk INTEGER DEFAULT 0,
    text TEXT NOT NULL,
    embedding BLOB NOT NULL  -- Float32Array
  );
  CREATE INDEX IF NOT EXISTS idx_emb_source ON embeddings(source);
  CREATE INDEX IF NOT EXISTS idx_emb_authorId ON embeddings(authorId);

  CREATE TABLE IF NOT EXISTS memories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    content TEXT NOT NULL,
    embedding BLOB NOT NULL,
    created_at TEXT NOT NULL,
    source_context TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_memories_created ON memories(created_at);

  CREATE TABLE IF NOT EXISTS tool_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    toolName TEXT NOT NULL,
    caller TEXT,
    durationMs INTEGER,
    success INTEGER NOT NULL DEFAULT 1,
    error TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_toolcalls_ts ON tool_calls(ts);
  CREATE INDEX IF NOT EXISTS idx_toolcalls_name ON tool_calls(toolName);

  CREATE TABLE IF NOT EXISTS briefings (
    id TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    sources TEXT,
    generatedAt TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_briefings_generatedAt ON briefings(generatedAt);

  -- Atlas: one learned graph of the code and what the facts say about it
  -- (assistant/atlas/). Nodes, edges, links, clusters and members are derived:
  -- every run rebuilds them from git and the memories. Descriptions and
  -- relations are the LLM's, edits the owner's; both persist. Nodes, edges,
  -- changed, files and members live in a file of their own (core/db/atlasGraph.js).
  CREATE TABLE IF NOT EXISTS atlas_links (
    fact INTEGER NOT NULL,
    node TEXT NOT NULL,
    how TEXT NOT NULL,
    PRIMARY KEY (fact, node)
  );
  CREATE INDEX IF NOT EXISTS idx_atlas_links_node ON atlas_links(node);
  CREATE TABLE IF NOT EXISTS atlas_clusters (
    id INTEGER PRIMARY KEY,
    alive INTEGER NOT NULL DEFAULT 1,
    size INTEGER NOT NULL,
    activation REAL NOT NULL,
    repos TEXT NOT NULL,
    topics TEXT NOT NULL,
    facts INTEGER NOT NULL DEFAULT 0,
    bornAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    name TEXT,
    summary TEXT,
    namedAt TEXT,
    namedMembers TEXT
  );
  CREATE TABLE IF NOT EXISTS atlas_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    kind TEXT NOT NULL,
    fromIds TEXT NOT NULL,
    toIds TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS atlas_descriptions (
    key TEXT PRIMARY KEY,
    name TEXT,
    kind TEXT,
    summary TEXT,
    factsJson TEXT NOT NULL DEFAULT '[]',
    aliasesJson TEXT NOT NULL DEFAULT '[]',
    namesJson TEXT NOT NULL DEFAULT '[]',
    source TEXT NOT NULL,
    describedAt TEXT NOT NULL,
    basis TEXT
  );
  CREATE TABLE IF NOT EXISTS atlas_relations (
    a TEXT NOT NULL,
    b TEXT NOT NULL,
    type TEXT NOT NULL,
    source TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (a, b, type)
  );
  CREATE INDEX IF NOT EXISTS idx_atlas_relations_b ON atlas_relations(b);
  CREATE TABLE IF NOT EXISTS atlas_edits (
    key TEXT NOT NULL,
    field TEXT NOT NULL,
    value TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (key, field)
  );
  CREATE TABLE IF NOT EXISTS atlas_hints (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    context TEXT NOT NULL,
    queryJson TEXT NOT NULL,
    predictedJson TEXT NOT NULL,
    outcomeJson TEXT,
    scoredAt TEXT
  );
  -- Each call of the knowledge MCP server's atlas and knowledge tools (mcp/knowledge-server.mjs
  -- reports them): what sessions ask the atlas and how much comes back.
  CREATE TABLE IF NOT EXISTS knowledge_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    tool TEXT NOT NULL,
    cwd TEXT,
    input TEXT NOT NULL,
    chars INTEGER NOT NULL,
    empty INTEGER NOT NULL,
    ms INTEGER NOT NULL,
    error TEXT                    -- why a failing call failed
  );
  CREATE INDEX IF NOT EXISTS idx_knowledge_calls_ts ON knowledge_calls(ts);
  CREATE TABLE IF NOT EXISTS atlas_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    startedAt TEXT NOT NULL,
    finishedAt TEXT,
    headsJson TEXT,
    statsJson TEXT,
    error TEXT
  );

  CREATE TABLE IF NOT EXISTS chat_read_state (
    chatId TEXT PRIMARY KEY,
    lastSeenTs TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  );

  -- A Teams chat the owner muted (the orbit's Teams station): it stays listed, but waits for them no more and
  -- wakes nothing (no "needs you", no proactive nudge).
  CREATE TABLE IF NOT EXISTS chat_mute (
    chatId TEXT PRIMARY KEY,
    mutedAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS jenkins_analyses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    folder TEXT NOT NULL,
    jobName TEXT NOT NULL,
    buildNumber INTEGER NOT NULL,
    jobUrl TEXT,
    rootCause TEXT,
    summary TEXT NOT NULL,
    severity TEXT,
    logSnippet TEXT,
    UNIQUE(folder, jobName, buildNumber)
  );
  CREATE INDEX IF NOT EXISTS idx_jenkins_analyses_ts ON jenkins_analyses(ts);

  CREATE TABLE IF NOT EXISTS contact_digests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contactName TEXT NOT NULL,
    chatId TEXT,
    digestDate TEXT NOT NULL,
    summary TEXT NOT NULL,
    openThreads TEXT,
    commitments TEXT,
    messageCount INTEGER DEFAULT 0,
    generatedAt TEXT NOT NULL,
    UNIQUE(contactName, digestDate)
  );
  CREATE INDEX IF NOT EXISTS idx_cd_contact ON contact_digests(contactName);
  CREATE INDEX IF NOT EXISTS idx_cd_date ON contact_digests(digestDate);

  CREATE TABLE IF NOT EXISTS spotify_tokens (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    accessToken TEXT,
    refreshToken TEXT NOT NULL,
    expiresAt TEXT,
    scope TEXT,
    connectedAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS google_tokens (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    accessToken TEXT,
    refreshToken TEXT NOT NULL,
    expiresAt TEXT,
    scope TEXT,
    email TEXT,
    connectedAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS spotify_listens (
    trackId TEXT NOT NULL,
    playedAt TEXT NOT NULL,
    trackName TEXT,
    artistName TEXT,
    artistId TEXT,
    albumName TEXT,
    albumId TEXT,
    durationMs INTEGER,
    contextType TEXT,
    contextUri TEXT,
    PRIMARY KEY (trackId, playedAt)
  );
  CREATE INDEX IF NOT EXISTS idx_spotify_listens_playedAt ON spotify_listens(playedAt);
  CREATE INDEX IF NOT EXISTS idx_spotify_listens_artist ON spotify_listens(artistId);

  CREATE TABLE IF NOT EXISTS spotify_taste (
    snapshotDate TEXT PRIMARY KEY,  -- YYYY-MM-DD (one row per day)
    capturedAt TEXT NOT NULL,
    profile TEXT NOT NULL           -- JSON: topArtists/topTracks/audioFeatures/genreCounts
  );

  CREATE TABLE IF NOT EXISTS brain_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    module TEXT NOT NULL,
    symbol TEXT,
    startedAt TEXT NOT NULL,
    finishedAt TEXT,
    outcome TEXT NOT NULL,           -- 'no-signal','deduped','tier1-rejected','tier2-rejected',
                                     -- 'alert','error','skipped-hours','skipped-token-cap'
    stagesJson TEXT,                 -- JSON array of stage objects (module-defined)
    alertId INTEGER,
    tokensIn INTEGER DEFAULT 0,
    tokensOut INTEGER DEFAULT 0,
    cacheReadTokens INTEGER DEFAULT 0,
    costUsd REAL DEFAULT 0,
    durationMs INTEGER,
    errorText TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_brain_runs_module_started ON brain_runs(module, startedAt DESC);
  CREATE INDEX IF NOT EXISTS idx_brain_runs_outcome ON brain_runs(outcome);

  -- Generic key/value store for module watermarks (sync timestamps, etc.).
  CREATE TABLE IF NOT EXISTS kv_meta (
    key TEXT PRIMARY KEY,
    value TEXT,
    updatedAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS persona_changelog (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    trigger TEXT NOT NULL,
    reason TEXT,
    diff TEXT,
    fullText TEXT NOT NULL,
    previousText TEXT,
    reverted INTEGER DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_persona_changelog_ts ON persona_changelog(ts);

  -- Proactive voice/chat messages produced by the brainProactive module.
  -- route='voice' rows are claimed by the long-poll companion endpoint;
  -- route='chat' / 'silent' / 'push' rows are dispatched server-side and
  -- marked dispatchedAt synchronously.
  CREATE TABLE IF NOT EXISTS proactive_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    createdAt TEXT NOT NULL,
    severity TEXT NOT NULL,
    triggerSource TEXT,
    message TEXT NOT NULL,
    route TEXT NOT NULL,
    sourcesJson TEXT,
    audioPath TEXT,
    dispatchedAt TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_proactive_pending ON proactive_messages(route, dispatchedAt);
  CREATE INDEX IF NOT EXISTS idx_proactive_created ON proactive_messages(createdAt DESC);

`);

// Migration: add embedding column to learning_events (existing DBs).
try { db.exec("ALTER TABLE learning_events ADD COLUMN embedding BLOB"); } catch { /* column already exists */ }

// `memories` holds both Kepler's chat-distilled facts (source='chat') and
// Claude Code's .md files (source='claude-code'). One eval pipeline, one
// review queue, one UI tab — see brain/modules/memorySync.
try { db.exec("ALTER TABLE memories ADD COLUMN source TEXT NOT NULL DEFAULT 'chat'"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN source_path TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN source_scope TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN name TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN description TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN type TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN content_hash TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN classification TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN evaluation_status TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN stale_reason TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN proposed_content TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN confidence REAL"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN last_synced_at TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN last_evaluated_at TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN review_state TEXT NOT NULL DEFAULT 'none'"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN reviewed_at TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN archived_at TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN protected_flag INTEGER NOT NULL DEFAULT 0"); } catch { /* exists */ }
// Knowledge net: every fact can be tagged with
// canonical entity keys ('repo:billing-service', 'ticket:PROJ-123',
// 'person:Sam Rivera', 'pipeline:...', 'service:...', 'topic:...') — the
// entities registry below is the hub table for browsing facts per entity.
try { db.exec("ALTER TABLE memories ADD COLUMN entities TEXT"); } catch { /* exists */ }
try { db.exec("CREATE INDEX IF NOT EXISTS idx_memories_source ON memories(source)"); } catch {}
// Non-partial so ON CONFLICT(source, source_path) works. SQLite treats NULL
// as distinct in unique indexes, so chat memories with NULL source_path
// don't collide with each other.
try { db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_memories_source_path ON memories(source, source_path)"); } catch {}
try { db.exec("CREATE INDEX IF NOT EXISTS idx_memories_review ON memories(review_state)"); } catch {}
try { db.exec("CREATE INDEX IF NOT EXISTS idx_memories_eval_at ON memories(last_evaluated_at)"); } catch {}
// A fact a source or the owner confirmed (assistant/factChecks.js): it never sinks in recall.
try { db.exec("ALTER TABLE memories ADD COLUMN confirmed_at TEXT"); } catch { /* exists */ }

// The fact checks (assistant/factChecks.js): which facts a worker checked against their
// sources and what the owner answered. One row per fact, checked once.
db.exec(`CREATE TABLE IF NOT EXISTS fact_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fact INTEGER NOT NULL UNIQUE,   -- memories.id
  origin TEXT NOT NULL,           -- review: the evaluator's pending verdict on a note | used: a fact chat or a worker recalled
  source TEXT,                    -- the fact's source when it was queued (session, chat, claude-code): how good each source is
  state TEXT NOT NULL,            -- queued | checking | ask | asked | done
  attempts INTEGER NOT NULL DEFAULT 0,
  runId TEXT,                     -- the worker run that checked it
  verdict TEXT,                   -- the worker's: confirmed | refuted | undecidable
  evidence TEXT,                  -- the source it named
  correction INTEGER,             -- memories.id of the corrected fact it (or the owner) left
  question TEXT,
  cardId TEXT,
  answer TEXT,                    -- the owner's: true | false | other
  reason TEXT,
  createdAt TEXT NOT NULL,
  checkedAt TEXT,
  askedAt TEXT,
  answeredAt TEXT,
  -- Help me: what a run found for the owner on their card (json: state, runId | recommend, text, reason, source |
  -- error), and whether they answered after it recommended (assisted: left out of what the answers say about sources).
  help TEXT,
  assisted INTEGER NOT NULL DEFAULT 0,
  contentHash TEXT,               -- the note's text the owner called true: the True holds while the note reads so
  decidedBy TEXT                  -- who decided a done check: "kepler" (its research settled it), else the owner
)`);
try { db.exec("CREATE INDEX IF NOT EXISTS idx_fact_checks_state ON fact_checks(state)"); } catch {}

// An atlas hint's task (assistant/atlas/index.js taskLeads): one per task — a delivery tried again wrote a second one.
try { db.exec("ALTER TABLE atlas_hints ADD COLUMN taskId TEXT"); } catch { /* exists */ }
try { db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_atlas_hints_task ON atlas_hints(taskId) WHERE taskId IS NOT NULL"); } catch { /* exists */ }

// ── Session runs (Kepler-orchestrated Claude sessions) ─
// The Claude sessions Kepler hosted for the owner (the orbit's session tabs): their transcripts say sdk-ts, as Kepler's
// own SDK programs do, so the session miner needs this list to tell them apart.
db.exec(`CREATE TABLE IF NOT EXISTS hosted_sessions (sessionId TEXT PRIMARY KEY, at TEXT NOT NULL)`);

db.exec(`CREATE TABLE IF NOT EXISTS session_runs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,             -- 'new' | 'continue'
  template TEXT,
  input TEXT NOT NULL,
  title TEXT,                     -- optional operator-given name for the run
  repoPath TEXT,
  workspace TEXT NOT NULL DEFAULT 'live',  -- 'live' | 'worktree'
  model TEXT,
  useCopilot INTEGER NOT NULL DEFAULT 0,
  sessionId TEXT,                 -- Claude session id (captured from init msg)
  resumedFrom TEXT,               -- session id this run continued
  status TEXT NOT NULL DEFAULT 'queued',
  error TEXT,
  costUsd REAL,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS session_run_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  runId TEXT NOT NULL,
  ts TEXT NOT NULL,
  type TEXT NOT NULL,
  summary TEXT,
  dataJson TEXT
);
CREATE INDEX IF NOT EXISTS idx_run_events_run ON session_run_events(runId, id)`);

db.exec("CREATE INDEX IF NOT EXISTS idx_session_runs_status ON session_runs(status)");
try { db.exec("ALTER TABLE session_runs ADD COLUMN title TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE session_runs ADD COLUMN teamsChatId TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE session_runs ADD COLUMN teamsChatName TEXT"); } catch { /* exists */ }
// Tokens of a run.
try { db.exec("ALTER TABLE session_runs ADD COLUMN freshTokens INTEGER"); } catch { /* exists */ }
try { db.exec("ALTER TABLE session_runs ADD COLUMN cacheReadTokens INTEGER"); } catch { /* exists */ }
// What a run on an agent that bills per prompt cost (assistant/agents: Copilot's premium requests, the model's multiplier applied).
try { db.exec("ALTER TABLE session_runs ADD COLUMN requests REAL"); } catch { /* exists */ }
// 0: a run whose owner keeps its findings (a fact check, an on-call round): the session miner leaves its transcript alone.
try { db.exec("ALTER TABLE session_runs ADD COLUMN mine INTEGER NOT NULL DEFAULT 1"); } catch { /* exists */ }
// The deck asks for every hook event whether its session is one of Kepler's runs (isOrchestratedSession): a full scan without.
db.exec(`CREATE INDEX IF NOT EXISTS idx_session_runs_session ON session_runs(sessionId)`);

// ── Entities registry (knowledge net) ──────────────────────────────────
db.exec(`CREATE TABLE IF NOT EXISTS entities (
  key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  factCount INTEGER NOT NULL DEFAULT 0,
  lastSeenAt TEXT NOT NULL
)`);

// Knowledge hygiene: recall reinforcement + validity windows.
try { db.exec("ALTER TABLE memories ADD COLUMN recall_count INTEGER NOT NULL DEFAULT 0"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN last_recalled_at TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN valid_until TEXT"); } catch { /* exists */ }
// Write-time resolution (assistant/factResolution.js): a fact folded into the one that says the same
// (merged_into), or made history by a newer one that contradicts it (superseded_by, invalid_at: when it stopped holding)
// — archived, never deleted: unarchiveMemory takes it back. resolved_at: when its own resolution ran (once per fact).
try { db.exec("ALTER TABLE memories ADD COLUMN merged_into INTEGER"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN superseded_by INTEGER"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN invalid_at TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE memories ADD COLUMN resolved_at TEXT"); } catch { /* exists */ }
// Entity aliases (assistant/entityAliases.js): two names of one thing — service:api-mgmt and service:APIM,
// person:A Morgan and person:Alex Morgan — become one: the facts carry the canonical key, the alias row keeps
// which facts it retagged (the way back) and lets a search by the old name find the entity. A pair judged once, same or
// not, is not asked again.
db.exec(`CREATE TABLE IF NOT EXISTS entity_aliases (
  alias TEXT PRIMARY KEY,         -- the key the facts carried
  canonical TEXT NOT NULL,        -- the key they carry instead
  facts TEXT NOT NULL,            -- JSON: the ids of the facts retagged
  reason TEXT,
  decidedAt TEXT NOT NULL
)`);
db.exec(`CREATE TABLE IF NOT EXISTS entity_pairs_judged (
  a TEXT NOT NULL,                -- the two keys, a < b
  b TEXT NOT NULL,
  same INTEGER NOT NULL,
  reason TEXT,
  judgedAt TEXT NOT NULL,
  PRIMARY KEY (a, b)
)`);
// The backfill's next facts and their tags from the index alone, not from the table with its embeddings (a row's later
// columns lie behind its 2 KB vector).
db.exec(`CREATE INDEX IF NOT EXISTS idx_memories_unresolved ON memories(id, entities) WHERE resolved_at IS NULL AND archived_at IS NULL`);
// The fact checks' candidates (core/db/factChecks.js factCheckCandidates) read from the live facts' few columns they
// filter on: scanned from the table, each row's page comes with its embedding; the index is a small fraction of that.
db.exec(`CREATE INDEX IF NOT EXISTS idx_memories_checkable ON memories(review_state, recall_count, source, confirmed_at, valid_until, content_hash)
  WHERE archived_at IS NULL AND protected_flag = 0`);
// The facts' write count, kept by SQLite itself: a token that moves with every write of a fact (the swarm plugin's
// topics follow it). Every writer counts, other connections too; a recall (recall_count, last_recalled_at) does not.
db.exec(`
  CREATE TABLE IF NOT EXISTS memory_rows_version (id INTEGER PRIMARY KEY CHECK (id = 1), v INTEGER NOT NULL);
  INSERT OR IGNORE INTO memory_rows_version (id, v) VALUES (1, 0);
  CREATE TRIGGER IF NOT EXISTS memories_rows_ins AFTER INSERT ON memories BEGIN UPDATE memory_rows_version SET v = v + 1 WHERE id = 1; END;
  CREATE TRIGGER IF NOT EXISTS memories_rows_del AFTER DELETE ON memories BEGIN UPDATE memory_rows_version SET v = v + 1 WHERE id = 1; END;
  CREATE TRIGGER IF NOT EXISTS memories_rows_upd AFTER UPDATE OF content, embedding, created_at, source_context, source, source_scope, name,
    description, entities, protected_flag, valid_until, evaluation_status, review_state, last_evaluated_at, confirmed_at, archived_at
    ON memories BEGIN UPDATE memory_rows_version SET v = v + 1 WHERE id = 1; END;
`);
// What changed, fact by fact, for the memory cache (assistant/memoryStore.js): it reads all facts with their embeddings
// once, then only the rows changed since its last read — a read of all of them on every write of any fact held the
// event loop 1–5 s on a PC that pages (2026-12-01). One row a fact, kept by SQLite for every writer: a change takes the
// next number (AUTOINCREMENT never gives one twice, so no change looks like one the cache has read), and a deleted
// fact keeps its row, so the cache drops it. A recall counts too: the cache stays what a full read would give, the
// session-start notes' and the knowledge MCP server's recalls included.
db.exec(`
  CREATE TABLE IF NOT EXISTS memory_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, id INTEGER NOT NULL UNIQUE);
  CREATE TRIGGER IF NOT EXISTS memories_changes_ins AFTER INSERT ON memories
    BEGIN DELETE FROM memory_changes WHERE id = NEW.id; INSERT INTO memory_changes (id) VALUES (NEW.id); END;
  CREATE TRIGGER IF NOT EXISTS memories_changes_del AFTER DELETE ON memories
    BEGIN DELETE FROM memory_changes WHERE id = OLD.id; INSERT INTO memory_changes (id) VALUES (OLD.id); END;
  CREATE TRIGGER IF NOT EXISTS memories_changes_upd AFTER UPDATE OF content, embedding, created_at, source_context, source, source_scope,
    name, description, entities, protected_flag, recall_count, last_recalled_at, valid_until, evaluation_status, review_state,
    last_evaluated_at, confirmed_at, archived_at
    ON memories BEGIN DELETE FROM memory_changes WHERE id = NEW.id; INSERT INTO memory_changes (id) VALUES (NEW.id); END;
`);
// The people roster's Teams senders (core/db/teams.js readTeamsAuthors) from the index alone: from the table, each
// row would come with its embedding.
db.exec(`CREATE INDEX IF NOT EXISTS idx_emb_authors ON embeddings(author, authorId)`);

// ######################## CALENDAR ########################

db.exec(`CREATE TABLE IF NOT EXISTS calendar_events (
  id TEXT PRIMARY KEY,            -- provider's event (instance) id
  subject TEXT,
  startAt TEXT NOT NULL,          -- ISO UTC
  endAt TEXT NOT NULL,
  isAllDay INTEGER NOT NULL DEFAULT 0,
  location TEXT,
  organizer TEXT,
  attendees TEXT,                 -- JSON array of display names
  responseStatus TEXT,
  webLink TEXT,
  syncedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_calendar_start ON calendar_events(startAt);`);
// Kepler's own reminders of an event (assistant/calendarReminders.js), from the Google event's private
// extended properties: remind "0,2h,1d@19:30", ask "attend"; seriesId = the recurring event's id.
try { db.exec("ALTER TABLE calendar_events ADD COLUMN remind TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE calendar_events ADD COLUMN ask TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE calendar_events ADD COLUMN seriesId TEXT"); } catch { /* exists */ }
// What happened to an occurrence's reminders: `what` is a reminder that went out (its spec part, e.g.
// "2h"), or the owner's answer to the question whether they go ("going" / "not-going"). Kept 60 days.
db.exec(`CREATE TABLE IF NOT EXISTS calendar_reminder_log (
  eventId TEXT NOT NULL,
  what TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (eventId, what)
);`);

// ######################## MAIL ########################
// The inbox from the provider of Settings › Mail & Calendar (the Power
// Automate drop folder, or Gmail): headers, preview and the plain-text body —
// never attachments. A mail the owner drops as a file (assistant/mailFiles.js:
// droppedAt, files) keeps its attachments on disk, data/mail-files/<id>/. bodyText: what is new in the mail (the
// triage's); fullText: the whole of it, the quoted history too (the Mail station's, a session's brief).
db.exec(`CREATE TABLE IF NOT EXISTS mail_messages (
  id TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  fromAddr TEXT,
  toAddrs TEXT,
  subject TEXT,
  receivedAt TEXT NOT NULL,
  importance TEXT,
  hasAttachments INTEGER NOT NULL DEFAULT 0,
  conversationId TEXT,
  preview TEXT,
  ingestedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mail_received ON mail_messages(receivedAt);`);

// Triage (assistant/mailTriage.js): the LLM's read of each mail. relevance =
// needs_you | info | noise | unknown (gave up after 3 failed attempts).
for (const col of [
  "bodyText TEXT", "relevance TEXT", "summary TEXT", "action TEXT", "due TEXT",
  "notify INTEGER NOT NULL DEFAULT 0", "triagedAt TEXT", "triageAttempts INTEGER NOT NULL DEFAULT 0", "notifiedAt TEXT",
  "dismissedAt TEXT", "droppedAt TEXT", "files TEXT", "fullText TEXT",
]) {
  try { db.exec(`ALTER TABLE mail_messages ADD COLUMN ${col}`); } catch { /* exists */ }
}

// ── GitHub Actions runs ──────────────
db.exec(`CREATE TABLE IF NOT EXISTS github_runs (
  repo TEXT NOT NULL,
  run_id INTEGER NOT NULL,
  name TEXT,
  status TEXT,
  conclusion TEXT,
  branch TEXT,
  event TEXT,
  actor TEXT,
  url TEXT,
  attempt INTEGER,
  relevant INTEGER NOT NULL DEFAULT 0,
  failure_summary TEXT,
  created_at TEXT,
  updated_at TEXT,
  notified_at TEXT,
  acknowledged_at TEXT,
  UNIQUE(repo, run_id)
);
CREATE INDEX IF NOT EXISTS idx_github_runs_updated ON github_runs(updated_at);
CREATE INDEX IF NOT EXISTS idx_github_runs_line ON github_runs(repo, name, branch, conclusion);`);
// A pipeline the owner muted (the orbit's red-pipelines popup): repo as github_runs keeps it, workflow the run's name.
// Its runs stay in github_runs as they are; it pops up no more, counts nowhere, wakes nothing.
db.exec(`CREATE TABLE IF NOT EXISTS github_mute (
  repo TEXT NOT NULL,
  workflow TEXT NOT NULL,
  mutedAt TEXT NOT NULL,
  PRIMARY KEY (repo, workflow)
);`);

// ── Colleague offers ─────────────────────────────────────
// A proactive message may carry ONE concrete action Kepler offers to take.
// Offers expire (no queue — the lesson from the threads/decisions era) and
// their final status is the usage metric: accepted / declined / expired.
try { db.exec("ALTER TABLE proactive_messages ADD COLUMN offerJson TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE proactive_messages ADD COLUMN offerExpiresAt TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE proactive_messages ADD COLUMN offerStatus TEXT"); } catch { /* exists */ }
// Pictures shown with a proactive message (assistant/chatPictures.js): JSON [{ url, caption? }].
try { db.exec("ALTER TABLE proactive_messages ADD COLUMN picturesJson TEXT"); } catch { /* exists */ }

// Where the owner ordered the work a done-notice reports (assistant/operator.js): "phone" — the app reads it aloud —, "pc",
// or null for any other message.
try { db.exec("ALTER TABLE proactive_messages ADD COLUMN origin TEXT"); } catch { /* exists */ }
// What a tap on its notification opens on the phone (assistant/proactiveDispatcher.js pushDone); null: the app.
try { db.exec("ALTER TABLE proactive_messages ADD COLUMN place TEXT"); } catch { /* exists */ }

// ── Jira knowledge feed ────────────────────────────────────────────────
// jiraSync writes the active sprint here — pure knowledge (what exists,
// who works on what), no TODO semantics. Tickets that drop out of the
// sprint are kept with inSprint=0 as recent history.
db.exec(`CREATE TABLE IF NOT EXISTS jira_tickets (
  key TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  status TEXT,
  type TEXT,
  priority TEXT,
  assignee TEXT,
  epicKey TEXT,
  epicName TEXT,
  sprintName TEXT,
  storyPoints REAL,
  inSprint INTEGER NOT NULL DEFAULT 1,
  updatedAt TEXT NOT NULL
)`);

// ── The teams' Jira stories (jira/teamStories.js) ──────────────────────────
// Every story and defect of the followed projects that has a team, as Jira last said, and what happened to it
// (created, each status change, into a sprint) — the morning edition's team pages read the events. owesNew / owesDone:
// its fact for the knowledge net (assistant/jiraKnowledge.js) is still owed — planned (in an active sprint and past New,
// plannedSeen: it once was), or closed (done, or dropped by its resolution: Won't Do, Duplicate, …).
db.exec(`CREATE TABLE IF NOT EXISTS jira_stories (
  key TEXT PRIMARY KEY,
  team TEXT,
  components TEXT,
  type TEXT,
  status TEXT,
  title TEXT NOT NULL,
  description TEXT,
  acceptance TEXT,
  assignee TEXT,
  epicKey TEXT,
  created TEXT,
  updated TEXT,
  resolved TEXT,
  resolution TEXT,
  sprint TEXT,
  plannedSeen INTEGER NOT NULL DEFAULT 0,
  owesNew INTEGER NOT NULL DEFAULT 0,
  owesDone INTEGER NOT NULL DEFAULT 0,
  syncedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jira_stories_owed ON jira_stories(owesNew, owesDone);
CREATE TABLE IF NOT EXISTS jira_story_events (
  key TEXT NOT NULL,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  fromStatus TEXT,
  toStatus TEXT,
  author TEXT,
  PRIMARY KEY (key, at, kind)
);
CREATE INDEX IF NOT EXISTS idx_jira_story_events_at ON jira_story_events(at);`);

// The delegation (workers, employee mode) is gone: its tables and their indexes go with it.
db.exec(`DROP TABLE IF EXISTS delegated_tasks;
  DROP TABLE IF EXISTS delegated_runs;
  DROP TABLE IF EXISTS agent_turns`);

// Kepler's own backlog (assistant/localBacklog.js): epics and their stories, per board.
db.exec(`CREATE TABLE IF NOT EXISTS backlog_epics (
  board TEXT NOT NULL,
  key TEXT NOT NULL,              -- EPIC key, A-Z0-9, the prefix of its stories' ids
  name TEXT NOT NULL,
  ord REAL NOT NULL,              -- the team's order
  createdAt TEXT NOT NULL,
  PRIMARY KEY (board, key)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS backlog_items (
  board TEXT NOT NULL,
  id TEXT NOT NULL,               -- <EPIC>-NN
  epic TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  horizon TEXT NOT NULL,          -- now | next | later
  kind TEXT,                      -- null = code, "content" = no code, "analysis" = find out first, build nothing
  size TEXT,
  status TEXT NOT NULL,           -- open | done
  assignee TEXT,
  repo TEXT,                      -- the repo the story is about
  ord REAL NOT NULL,
  src TEXT,                       -- JSON: where the item came from
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  doneAt TEXT,
  PRIMARY KEY (board, id)
)`);
// The story's repo, and its link to the Jira story it belongs to (PROJ-123): whether it is Jira's is the story's
// business, not its epic's — an epic holds linked stories and its own alike.
try { db.exec("ALTER TABLE backlog_items ADD COLUMN repo TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE backlog_items ADD COLUMN link TEXT"); } catch { /* exists */ }

// Kepler's music discoveries (integrations/spotify/discover.js): each batch it picked (the daily ten, or
// more on request) and each track in it with what became of it — played, saved, skipped — so the next pick learns.
db.exec(`CREATE TABLE IF NOT EXISTS music_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,             -- radio | more
  request TEXT,                   -- the genres and the owner's words of a batch on request
  createdAt TEXT NOT NULL,
  playlistId TEXT,                -- the Spotify playlist it went into (Kepler Radio, or one saved from it)
  playlistUrl TEXT
)`);
db.exec(`CREATE TABLE IF NOT EXISTS music_recs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batchId INTEGER NOT NULL,
  trackId TEXT NOT NULL,
  uri TEXT NOT NULL,
  name TEXT,
  artistName TEXT,
  artistId TEXT,                  -- the primary artist
  albumName TEXT,
  albumImageUrl TEXT,
  reason TEXT,                    -- one line: why it fits them
  via TEXT,                       -- the artist of the owner's it comes from
  source TEXT,                    -- colisten (fans of the owner's artists also play it) | lastfm (listeners of a song of theirs) | curator (the model's own pick)
  createdAt TEXT NOT NULL,
  plays INTEGER NOT NULL DEFAULT 0, -- the owner's plays of it since (Spotify lists a play from 30 s)
  playDays INTEGER NOT NULL DEFAULT 0,
  lastPlayedAt TEXT,
  savedAt TEXT,                   -- in the owner's library
  feedback TEXT,                  -- like | dislike: the owner's own word on it
  verdict TEXT,                   -- hit | played | skipped | unheard | disliked; null while open
  settledAt TEXT
)`);
// The owner's rating of a pick, 1 to 10 (Kepler Radio): what the curator weighs most; none says nothing.
try { db.exec("ALTER TABLE music_recs ADD COLUMN rating INTEGER"); } catch { /* exists */ }
try { db.exec("CREATE INDEX IF NOT EXISTS idx_music_recs_batch ON music_recs(batchId)"); } catch {}
try { db.exec("CREATE INDEX IF NOT EXISTS idx_music_recs_track ON music_recs(trackId)"); } catch {}
try { db.exec("CREATE INDEX IF NOT EXISTS idx_spotify_listens_track ON spotify_listens(trackId, playedAt)"); } catch {}
// The playlists Kepler builds in the Media station (integrations/spotify/drafts.js): why each track is there
// and the genre it stands for. Apart from music_recs: these picks are no discoveries, and the owner's playing a song the owner already
// loves would count as Kepler's hit there.
db.exec(`CREATE TABLE IF NOT EXISTS spotify_playlist_picks (
  playlistId TEXT NOT NULL,
  trackId TEXT NOT NULL,
  genre TEXT,
  reason TEXT,
  createdAt TEXT NOT NULL,
  PRIMARY KEY (playlistId, trackId)
) WITHOUT ROWID`);
// Podcast episodes the owner marked heard in the Media station (integrations/spotify/podcasts.js): Spotify gives an app no
// "mark as played", so this is Kepler's own.
db.exec(`CREATE TABLE IF NOT EXISTS podcast_heard (
  episodeId TEXT PRIMARY KEY,
  heardAt TEXT NOT NULL
) WITHOUT ROWID`);
// The shows Kepler suggests (integrations/spotify/podcastSuggest.js): each round's, checked on Spotify, and what the owner
// made of each — followed, or turned down with the owner's reason, which the next round reads.
db.exec(`CREATE TABLE IF NOT EXISTS podcast_suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  roundAt TEXT NOT NULL,
  focus TEXT,                     -- what the owner asked for, when the owner asked
  showId TEXT NOT NULL,
  name TEXT NOT NULL,
  publisher TEXT,
  imageUrl TEXT,
  language TEXT,
  cadence TEXT,                   -- daily | weekly | every 2 weeks | monthly | now and then
  avgMinutes INTEGER,
  latestAt TEXT,                  -- its newest episode's day
  why TEXT,                       -- in the owner's language
  because TEXT,                   -- JSON: what it builds on
  sample TEXT,                    -- JSON: its newest episode
  status TEXT NOT NULL DEFAULT 'open', -- open | followed | declined
  reason TEXT,                    -- the owner's, when declined
  decidedAt TEXT
)`);
try { db.exec("CREATE INDEX IF NOT EXISTS idx_podcast_suggestions_show ON podcast_suggestions(showId)"); } catch {}

// The atlas describer's misses (assistant/atlas/describe.js): a unit an answer left undescribed, counted while
// its commits stay the same. Three and it waits for new commits, instead of going out in every idle window for nothing.
db.exec(`CREATE TABLE IF NOT EXISTS atlas_describe_failures (
  key TEXT PRIMARY KEY,
  failures INTEGER NOT NULL,
  basis TEXT NOT NULL,            -- the unit's commits at these failures (as atlas_descriptions.basis)
  failedAt TEXT NOT NULL
)`);

// The orbit's research (assistant/research.js): the last 20, each whole as it ended — its question, the
// hits of every source, the write-up, a deeper run's answer.
db.exec(`CREATE TABLE IF NOT EXISTS research (
  id TEXT PRIMARY KEY,
  q TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  data TEXT NOT NULL
)`);

// The Holodeck (assistant/holodeck/): a hologram as it was built — the subject, the lines its stream
// passed, what was refused, what Kepler knew about it, its timings — whole, as JSON.
db.exec(`CREATE TABLE IF NOT EXISTS holograms (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  data TEXT NOT NULL
)`);

// The Git station's sync (git/sync.js): what each run did in each repo, a line per thing (a branch
// fast-forwarded, merged, left on a conflict, deleted — its SHA kept for Restore —, the remote branches pruned); the
// marks a branch carries until the next run (a conflict, a gone remote it was kept on); a repo's own sync switch.
db.exec(`CREATE TABLE IF NOT EXISTS git_sync_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  runAt TEXT NOT NULL,
  repo TEXT NOT NULL,
  kind TEXT NOT NULL,             -- prune | ff | merge | conflict | deleted | kept | skip | error | restored
  branch TEXT,
  sha TEXT,
  detail TEXT
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_git_sync_events_repo ON git_sync_events(repo, runAt)");
db.exec(`CREATE TABLE IF NOT EXISTS git_branch_marks (
  repo TEXT NOT NULL,
  branch TEXT NOT NULL,
  kind TEXT NOT NULL,             -- conflict | gone | dirty
  detail TEXT,
  at TEXT NOT NULL,
  PRIMARY KEY (repo, branch)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS git_repo_sync (
  repo TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  intervalMinutes INTEGER,        -- null: the station's interval (gitSync.intervalMinutes)
  lastRunAt TEXT,
  lastState TEXT,                 -- ok | left | skipped | error
  lastNote TEXT
)`);
// The teams' stories' resolution and active sprint (a Won't Do counted as dropped, a story only made as not planned).
try { db.exec("ALTER TABLE jira_stories ADD COLUMN resolution TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE jira_stories ADD COLUMN sprint TEXT"); } catch { /* exists */ }
try { db.exec("ALTER TABLE jira_stories ADD COLUMN plannedSeen INTEGER NOT NULL DEFAULT 0"); } catch { /* exists */ }
// The morning edition's desk pages (assistant/edition.js): [{ key, title, headline, body, repos }], beside the front page in content.
try { db.exec("ALTER TABLE briefings ADD COLUMN pages TEXT"); } catch { /* exists */ }
// A Copilot call's premium requests (core/acpLlm.js): Copilot bills per prompt and reports no dollars.
try { db.exec("ALTER TABLE usage_events ADD COLUMN requests REAL"); } catch { /* exists */ }
// The timeline beside a session (assistant/sessionAside.js): its goal and what it does now, where the timeline has read
// the session up to (an item's id, its time where a resume gave the items new ids), and its entries.
db.exec(`CREATE TABLE IF NOT EXISTS session_timelines (
  sessionId TEXT PRIMARY KEY,
  goal TEXT,
  now TEXT,
  cursorId TEXT,
  cursorAt TEXT,
  updatedAt TEXT NOT NULL
)`);
db.exec(`CREATE TABLE IF NOT EXISTS session_timeline_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sessionId TEXT NOT NULL,
  at TEXT NOT NULL,
  item TEXT,                      -- the chat's item it is about (a click goes there)
  kind TEXT NOT NULL,             -- step | done | decision | question | problem | hint
  title TEXT NOT NULL,
  detail TEXT,
  message TEXT                    -- a hint's note for the session
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_session_timeline_entries ON session_timeline_entries(sessionId, id)");
// A round's map (assistant/sessionMap.js): its areas and how they connect, and where it has read the round up to.
db.exec(`CREATE TABLE IF NOT EXISTS session_maps (
  sessionId TEXT PRIMARY KEY,     -- the map's key: the session's id and its round, "<id>:<n>" or "<id>:<from>-<to>" (mapKey)
  map TEXT NOT NULL,              -- JSON { nodes: [{ id, name, about, files, col, row }], edges: [{ from, to, label }] }
  cursorId TEXT,
  cursorAt TEXT,
  updatedAt TEXT NOT NULL
)`);
// Work Kepler set going or touched in a session for the owner (assistant/operator.js): a task given, an errand, a
// question answered, the assistant session's helpers. Followed to its real end and reported; one still running at a
// start was cut off by the restart.
db.exec(`CREATE TABLE IF NOT EXISTS session_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sessionKey TEXT NOT NULL,       -- the hosted session's key while it runs
  sessionId TEXT,                 -- its transcript once known: names the session again after a restart
  session TEXT,                   -- its name as the owner reads it
  kind TEXT NOT NULL,             -- assign | errand | answer | helper
  title TEXT NOT NULL,
  task TEXT,
  repo TEXT,
  cwd TEXT,
  sentId TEXT,                    -- the session's item the job's work comes after
  createdAt TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'running', -- running | done | failed | cut-off
  endedAt TEXT,
  report TEXT                     -- what the owner was told at its end
)`);
// Where the owner ordered it: "pc" or "phone" (its end is reported there).
try { db.exec("ALTER TABLE session_jobs ADD COLUMN origin TEXT NOT NULL DEFAULT 'pc'"); } catch { /* exists */ }
db.exec("CREATE INDEX IF NOT EXISTS idx_session_jobs_state ON session_jobs(state, endedAt)");
// The owner's other Keplers this one is paired with (assistant/keplers/): the key is this pair's own, never logged,
// never returned.
export const KEPLERS_TABLE = `CREATE TABLE IF NOT EXISTS keplers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  key TEXT NOT NULL,
  address TEXT,                   -- host:port this one reaches it at; NULL: it opens the line to us
  may TEXT NOT NULL,              -- JSON { voice, ask, tell, act }: what it may have done here
  about TEXT,                     -- JSON: what it last said of itself
  pairedAt TEXT NOT NULL,
  seenAt TEXT
)`;
db.exec(KEPLERS_TABLE);

// What a session here asked a session on another Kepler (assistant/keplers/sessions.js): where its answer goes.
export const KEPLER_ASKS_TABLE = `CREATE TABLE IF NOT EXISTS kepler_asks (
  id TEXT PRIMARY KEY,
  kepler TEXT NOT NULL,
  sessionId TEXT NOT NULL,
  at TEXT NOT NULL
)`;
db.exec(KEPLER_ASKS_TABLE);

// What the other Keplers left here that is no word of the owner's: late answers, work done for them. Kept out of the
// owner's chat; Settings › Other Keplers shows it, and the assistant knows it when asked.
export const KEPLER_NOTES_TABLE = `CREATE TABLE IF NOT EXISTS kepler_notes (
  id INTEGER PRIMARY KEY,
  kepler TEXT NOT NULL,
  about TEXT,
  text TEXT NOT NULL,
  at TEXT NOT NULL
)`;
db.exec(KEPLER_NOTES_TABLE);
