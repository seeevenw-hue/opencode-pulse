export const CURRENT_SCHEMA_VERSION = 1;

export function ensureSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS steps (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      ts INTEGER NOT NULL,
      agent TEXT,
      provider TEXT,
      model TEXT,
      variant TEXT,
      input INTEGER DEFAULT 0,
      output INTEGER DEFAULT 0,
      reasoning INTEGER DEFAULT 0,
      cache_read INTEGER DEFAULT 0,
      cache_write INTEGER DEFAULT 0,
      cost REAL DEFAULT 0,
      finish TEXT,
      error_type TEXT,
      error_msg TEXT,
      retry_count INTEGER DEFAULT 0,
      ttft_ms INTEGER,
      duration_ms INTEGER
    );
    CREATE INDEX IF NOT EXISTS steps_ts ON steps(ts);
    CREATE INDEX IF NOT EXISTS steps_session ON steps(session_id);

    CREATE TABLE IF NOT EXISTS prompts (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      ts INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS prompts_ts ON prompts(ts);

    CREATE TABLE IF NOT EXISTS tool_calls (
      session_id TEXT NOT NULL,
      call_id TEXT NOT NULL,
      message_id TEXT,
      ts INTEGER NOT NULL,
      tool TEXT NOT NULL,
      target TEXT,
      status TEXT,
      error_type TEXT,
      error_msg TEXT,
      duration_ms INTEGER,
      input_bytes INTEGER DEFAULT 0,
      output_bytes INTEGER DEFAULT 0,
      metadata TEXT,
      PRIMARY KEY (session_id, call_id)
    );
    CREATE INDEX IF NOT EXISTS tools_ts ON tool_calls(ts);
    CREATE INDEX IF NOT EXISTS tools_name ON tool_calls(tool);

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      parent_id TEXT,
      project_id TEXT,
      agent TEXT,
      model TEXT,
      cost REAL DEFAULT 0,
      input INTEGER DEFAULT 0,
      output INTEGER DEFAULT 0,
      cache_read INTEGER DEFAULT 0,
      cache_write INTEGER DEFAULT 0,
      steps INTEGER DEFAULT 0,
      created_at INTEGER,
      updated_at INTEGER,
      title TEXT,
      time_idle INTEGER,
      idle_outcome TEXT,
      time_busy INTEGER,
      time_suspended INTEGER
    );

    CREATE TABLE IF NOT EXISTS extension_events (
      event_key TEXT PRIMARY KEY,
      ts INTEGER,
      extension TEXT,
      event TEXT,
      session_id TEXT,
      detail TEXT
    );

    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT,
      worktree TEXT NOT NULL,
      vcs TEXT,
      created_at INTEGER,
      updated_at INTEGER,
      initialized_at INTEGER,
      active_at INTEGER,
      archived_at INTEGER,
      path_exists INTEGER,
      is_git INTEGER,
      branch TEXT,
      head_hash TEXT,
      head_subject TEXT,
      head_time INTEGER,
      dirty_total INTEGER DEFAULT 0,
      staged INTEGER DEFAULT 0,
      modified INTEGER DEFAULT 0,
      untracked INTEGER DEFAULT 0,
      commits_total INTEGER DEFAULT 0,
      commits_30d INTEGER DEFAULT 0,
      last_commit_time INTEGER,
      tracked_files INTEGER DEFAULT 0,
      source_files INTEGER DEFAULT 0,
      test_files INTEGER DEFAULT 0,
      doc_files INTEGER DEFAULT 0,
      has_readme INTEGER DEFAULT 0,
      has_agents INTEGER DEFAULT 0,
      checklist_done INTEGER DEFAULT 0,
      checklist_total INTEGER DEFAULT 0,
      checklist_open TEXT,
      repo_error TEXT,
      scanned_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS project_iterations (
      project_id TEXT NOT NULL,
      hash TEXT NOT NULL,
      ts INTEGER,
      author TEXT,
      subject TEXT,
      files INTEGER DEFAULT 0,
      insertions INTEGER DEFAULT 0,
      deletions INTEGER DEFAULT 0,
      recorded_at INTEGER,
      PRIMARY KEY (project_id, hash)
    );
    CREATE INDEX IF NOT EXISTS project_iterations_ts ON project_iterations(project_id, ts);

    CREATE TABLE IF NOT EXISTS project_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      note TEXT,
      status TEXT NOT NULL DEFAULT 'todo',
      priority TEXT NOT NULL DEFAULT 'P2',
      due_date TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      completed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS project_plans_project ON project_plans(project_id);

    CREATE TABLE IF NOT EXISTS project_merges (
      source_id TEXT PRIMARY KEY,
      canonical_id TEXT NOT NULL,
      reason TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS project_merges_canonical ON project_merges(canonical_id);

    -- Pairs the user explicitly split; automatic same-worktree merging must not undo a split.
    CREATE TABLE IF NOT EXISTS project_merge_skips (
      source_id TEXT NOT NULL,
      canonical_id TEXT NOT NULL,
      reason TEXT,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (source_id, canonical_id)
    );

    CREATE TABLE IF NOT EXISTS insight_daily (
      day TEXT NOT NULL,
      finding_id TEXT NOT NULL,
      triggered INTEGER,
      recent_active INTEGER,
      severity TEXT,
      summary TEXT,
      recent_label TEXT,
      recent_value TEXT,
      finding_json TEXT,
      evaluated_at INTEGER NOT NULL,
      PRIMARY KEY (day, finding_id)
    );
    CREATE INDEX IF NOT EXISTS insight_daily_id ON insight_daily(finding_id, day);
  `);
  try { db.exec("ALTER TABLE tool_calls ADD COLUMN metadata TEXT"); } catch { /* column already exists */ }
  for (const column of ["time_idle INTEGER", "idle_outcome TEXT", "time_busy INTEGER", "time_suspended INTEGER"]) {
    try { db.exec(`ALTER TABLE sessions ADD COLUMN ${column}`); } catch { /* column already exists */ }
  }
}
