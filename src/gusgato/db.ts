// Fork-owned tables. Never ALTER upstream tables and never touch PRAGMA user_version:
// upstream owns those, and a clash would break an upstream merge.
import db from "../db/db";

const MIGRATIONS: string[] = [
  // 1: user metadata, invites, audit log
  `
  CREATE TABLE IF NOT EXISTS gx_user_meta (
    user_id INTEGER PRIMARY KEY,
    role TEXT NOT NULL DEFAULT 'user',
    disabled INTEGER NOT NULL DEFAULT 0,
    created_at TEXT,
    last_seen_at TEXT,
    temp_password_hash TEXT
  );
  CREATE TABLE IF NOT EXISTS gx_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    email TEXT,
    user_id INTEGER,
    created_by INTEGER,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT
  );
  CREATE TABLE IF NOT EXISTS gx_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    actor_id INTEGER,
    action TEXT NOT NULL,
    target TEXT,
    detail TEXT
  );
  `,
  // 2: email log, per-user notification preference, conversion-ready bookkeeping
  `
  CREATE TABLE IF NOT EXISTS gx_email_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    kind TEXT NOT NULL,
    to_addr TEXT NOT NULL,
    ok INTEGER NOT NULL,
    error TEXT
  );
  ALTER TABLE gx_user_meta ADD COLUMN notify_on_done INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE IF NOT EXISTS gx_job_watch (
    job_id INTEGER PRIMARY KEY,
    pending_seen_at TEXT,
    done_at TEXT
  );
  `,
];

function migrateGusgato(): void {
  db.exec("CREATE TABLE IF NOT EXISTS gx_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);");
  const row = db.query("SELECT value FROM gx_meta WHERE key = 'schema_version'").get() as {
    value: string;
  } | null;
  let version = row ? Number(row.value) : 0;
  while (version < MIGRATIONS.length) {
    db.transaction(() => {
      db.exec(MIGRATIONS[version] ?? "");
      version += 1;
      db.query(
        "INSERT INTO gx_meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(String(version));
    })();
  }
}

migrateGusgato();

export { db };
