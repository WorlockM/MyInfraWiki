import Database from 'better-sqlite3';

export type DB = Database.Database;

// Schema migrations, applied in order. The database's PRAGMA user_version
// records how many have run. Never edit or reorder an existing entry: append
// a new one. The first two are idempotent because databases created before
// versioned migrations (user_version 0) already have their changes.
const MIGRATIONS: ((db: DB) => void)[] = [
  // 1: initial schema
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS pages (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT 'Untitled',
        content TEXT NOT NULL DEFAULT '',
        parent_id TEXT REFERENCES pages(id) ON DELETE SET NULL,
        position INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS page_versions (
        id TEXT PRIMARY KEY,
        page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        saved_at TEXT NOT NULL,
        version_number INTEGER NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS pages_fts USING fts5(
        page_id UNINDEXED,
        title,
        body,
        tokenize='unicode61'
      );
    `);
  },

  // 2: soft delete. A deleted page keeps its row (and thereby its version
  // history and uploads) in the trash until it is purged. All pages deleted in
  // one action share the same deleted_at, which identifies the batch that is
  // restored or purged together.
  (db) => {
    const columns = db.prepare('PRAGMA table_info(pages)').all() as { name: string }[];
    if (!columns.some((c) => c.name === 'deleted_at')) {
      db.exec('ALTER TABLE pages ADD COLUMN deleted_at TEXT');
    }
  },

  // 3: indexes for the sidebar tree and version history lookups
  (db) => {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_pages_parent ON pages(parent_id, position);
      CREATE INDEX IF NOT EXISTS idx_page_versions_page ON page_versions(page_id, version_number);
    `);
  },
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export function migrate(db: DB): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  if (current > SCHEMA_VERSION) {
    console.warn(
      `Database schema version ${current} is newer than this version of MyInfraWiki supports (${SCHEMA_VERSION}). ` +
        'Was it opened by a newer release?'
    );
    return;
  }
  for (let v = current; v < SCHEMA_VERSION; v++) {
    db.transaction(() => {
      MIGRATIONS[v](db);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
}

export function openDatabase(path: string): DB {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrate(db);
  return db;
}
