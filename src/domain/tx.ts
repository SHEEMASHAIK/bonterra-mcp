import type { Db } from '../db/open.js';
import { DomainError } from './errors.js';

function isBusy(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  // Includes extended codes such as SQLITE_BUSY_SNAPSHOT.
  return typeof code === 'string' && (code.startsWith('SQLITE_BUSY') || code.startsWith('SQLITE_LOCKED'));
}

/**
 * Runs fn in one `BEGIN IMMEDIATE` transaction: the write lock is taken before any
 * dependent read, so check-then-act is atomic across processes (SPEC §2). Any throw
 * rolls back everything; a lock wait past busy_timeout becomes retryable BUSY.
 */
export function writeTx<T>(db: Db, fn: () => T): T {
  try {
    return db.transaction(fn).immediate();
  } catch (err) {
    if (isBusy(err)) throw new DomainError('BUSY', 'the database is busy; retry the same call');
    throw err;
  }
}

/** Read transaction so multi-query reads (list + total) see one snapshot. */
export function readTx<T>(db: Db, fn: () => T): T {
  try {
    return db.transaction(fn).deferred();
  } catch (err) {
    if (isBusy(err)) throw new DomainError('BUSY', 'the database is busy; retry the same call');
    throw err;
  }
}
