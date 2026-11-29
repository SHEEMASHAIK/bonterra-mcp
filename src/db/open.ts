import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { SCHEMA_SQL, SCHEMA_VERSION } from './schema.js';
import { seed } from './seed.js';

export type Db = Database.Database;

/** Lock wait before a mutation gives up with BUSY (SPEC §2). */
export const BUSY_TIMEOUT_MS = 5000;

/** Default database location; override with CB_DB_PATH. */
export function defaultDbPath(): string {
  return process.env.CB_DB_PATH ?? path.join(process.cwd(), 'data', 'community-bridge.db');
}

function configure(db: Db): void {
  db.pragma('journal_mode = WAL'); // readers don't block the writer across processes
  db.pragma('foreign_keys = ON');
  db.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
}

/**
 * Opens an existing, initialised database. Never creates one: normal startup must not
 * double as setup (R-14, AC-16).
 */
export function openDatabase(file: string): Db {
  const db = new Database(file, { fileMustExist: true });
  try {
    configure(db);
    const version = db.pragma('user_version', { simple: true });
    if (version !== SCHEMA_VERSION) {
      throw new Error(`database at ${file} has schema version ${String(version)}, expected ${SCHEMA_VERSION}; run the reset command`);
    }
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

/** Deletes the database (and WAL files) and recreates it with schema and seed data. */
export function resetDatabase(file: string): void {
  for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(file + suffix, { force: true });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  try {
    configure(db);
    db.exec(SCHEMA_SQL);
    seed(db);
  } finally {
    db.close();
  }
}
