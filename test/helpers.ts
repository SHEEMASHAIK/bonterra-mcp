import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, resetDatabase, type Db } from '../src/db/open.js';

export interface TempDb {
  dir: string;
  file: string;
  db: Db;
  cleanup: () => void;
}

/** A freshly reset, seeded database in its own temp directory. */
export function tempDb(): TempDb {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-test-'));
  const file = path.join(dir, 'test.db');
  resetDatabase(file);
  const db = openDatabase(file);
  return {
    dir,
    file,
    db,
    cleanup: () => {
      if (db.open) db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function count(db: Db, sql: string, ...params: unknown[]): number {
  return (db.prepare(sql).pluck().get(...params) as number) ?? 0;
}
