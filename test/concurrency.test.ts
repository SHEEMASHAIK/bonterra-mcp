// Cross-process concurrency (AC-06, SPEC §2): separate stdio server processes share one SQLite file.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { approveRequest, createRequest } from '../src/domain/mutations.js';
import { getFundingSummary } from '../src/domain/reads.js';
import { resolveStaff } from '../src/domain/records.js';
import type { Staff } from '../src/domain/types.js';
import { count, tempDb, type TempDb } from './helpers.js';
import { connect, newKey, type CallResult, type Session } from './mcp-helpers.js';

const ROUNDS = 5;

/** A fresh seeded database plus the given server processes; always torn down. */
async function withServers(staffIds: string[], fn: (t: TempDb, servers: Session[]) => Promise<void>): Promise<void> {
  const t = tempDb();
  const servers = await Promise.all(staffIds.map((id) => connect(id, t.file)));
  try {
    await fn(t, servers);
  } finally {
    await Promise.all(servers.map((s) => s.close()));
    t.cleanup();
  }
}

const staff = (t: TempDb, id: string) => resolveStaff(t.db, id) as Staff;
const pending = (t: TempDb, amountCents: number) =>
  createRequest(t.db, staff(t, 'a-case-worker'), { participantId: 'a-p1', fundId: 'F2', purpose: 'utility bill', amountCents, idempotencyKey: newKey() }).request.id;
const approved = (t: TempDb, amountCents: number) => {
  const id = pending(t, amountCents);
  approveRequest(t.db, staff(t, 'a-manager'), { requestId: id, idempotencyKey: newKey() });
  return id;
};
const f2 = (t: TempDb) => getFundingSummary(t.db, staff(t, 'a-manager'), { fundId: 'F2' }).funds[0]!;
const codeOf = (r: CallResult) => (r.isError ? r.error!.code : 'OK');

/** No overspend, no double payment, Paid rule, all straight from the rows. */
function assertInvariants(t: TempDb): void {
  for (const f of getFundingSummary(t.db, staff(t, 'a-manager'), {}).funds) assert.ok(f.availableCents >= 0, `${f.id} overspent: available ${f.availableCents}`);
  assert.equal(count(t.db, 'SELECT COUNT(*) FROM (SELECT request_id FROM payment GROUP BY request_id HAVING COUNT(*) > 1)'), 0, 'double payment');
  assert.equal(count(t.db, `SELECT COUNT(*) FROM request r WHERE (r.status = 'Paid') <>
    ((SELECT COUNT(*) FROM payment p WHERE p.request_id = r.id AND p.amount_cents = r.amount_cents) = 1)`), 0, 'Paid rule');
}

/** Holds SQLite's write lock from the test process while fn runs, then commits. */
async function holdingWriteLock(t: TempDb, fn: () => Promise<void>): Promise<void> {
  t.db.exec('BEGIN IMMEDIATE');
  try {
    await fn();
    t.db.exec('COMMIT');
  } catch (err) {
    if (t.db.inTransaction) t.db.exec('ROLLBACK');
    throw err;
  }
}

describe('concurrency across server processes', () => {
  it(`AC-06 R-06: two processes approve $300 each against $500; exactly one succeeds, never overspent (${ROUNDS} rounds)`, async () => {
    for (let round = 0; round < ROUNDS; round++) {
      await withServers(['a-manager', 'a-manager'], async (t, [a, b]) => {
        const r1 = pending(t, 30000);
        const r2 = pending(t, 30000);
        const results = await Promise.all([
          a!.call('approve_request', { requestId: r1, idempotencyKey: newKey() }),
          b!.call('approve_request', { requestId: r2, idempotencyKey: newKey() }),
        ]);
        assertInvariants(t); // first, so a broken lock fails as overspend, not as a code mismatch
        assert.deepEqual(results.map(codeOf).sort(), ['INSUFFICIENT_FUNDS', 'OK'], `round ${round}: ${results.map((r) => r.text).join(' | ')}`);
        assert.deepEqual([f2(t).committedCents, f2(t).availableCents], [30000, 20000]);
      });
    }
  });

  it(`R-08 R-11: two processes pay the same Approved request; exactly one payment (${ROUNDS} rounds)`, async () => {
    for (let round = 0; round < ROUNDS; round++) {
      await withServers(['a-finance', 'a-finance'], async (t, [a, b]) => {
        const id = approved(t, 30000);
        const results = await Promise.all([
          a!.call('record_payment', { requestId: id, idempotencyKey: newKey() }),
          b!.call('record_payment', { requestId: id, idempotencyKey: newKey() }),
        ]);
        assertInvariants(t);
        assert.equal(count(t.db, 'SELECT COUNT(*) FROM payment WHERE request_id = ?', id), 1);
        assert.deepEqual(results.map(codeOf).sort(), ['INVALID_STATE', 'OK'], `round ${round}: ${results.map((r) => r.text).join(' | ')}`);
        assert.deepEqual(results.find((r) => r.isError)!.error!.details, { currentStatus: 'Paid' });
        assert.deepEqual([f2(t).committedCents, f2(t).paidCents, f2(t).availableCents], [0, 30000, 20000]);
      });
    }
  });

  it('AC-06 R-06: held-lock test; funds are checked after taking the write lock, not before', async () => {
    await withServers(['a-manager'], async (t, [server]) => {
      const mine = pending(t, 30000);
      const theirs = pending(t, 30000);
      let call!: Promise<CallResult>;
      await holdingWriteLock(t, async () => {
        call = server!.call('approve_request', { requestId: theirs, idempotencyKey: newKey() });
        await sleep(500); // the server is now waiting on the lock
        // While the server waits, a competing approval consumes the funds.
        t.db.prepare("UPDATE request SET status = 'Approved', decided_by = 'a-manager', decided_at = '2026-11-29T00:00:00.000Z' WHERE id = ?").run(mine);
      });
      const r = await call;
      assertInvariants(t);
      assert.equal(codeOf(r), 'INSUFFICIENT_FUNDS', r.text);
      assert.deepEqual(r.error!.details, { fundId: 'F2', availableCents: 20000, amountCents: 30000 });
      assert.deepEqual([f2(t).committedCents, f2(t).availableCents], [30000, 20000]);
    });
  });

  it('R-08 R-12: held-lock test; payment state is checked after taking the write lock', async () => {
    await withServers(['a-finance'], async (t, [server]) => {
      const id = approved(t, 30000);
      let call!: Promise<CallResult>;
      await holdingWriteLock(t, async () => {
        call = server!.call('record_payment', { requestId: id, idempotencyKey: newKey() });
        await sleep(500);
        t.db.prepare(`INSERT INTO payment (id, org_id, request_id, amount_cents, recorded_by, recorded_at)
                      VALUES ('pay_competing', 'org-a', ?, 30000, 'a-finance', '2026-11-29T00:00:00.000Z')`).run(id);
        t.db.prepare("UPDATE request SET status = 'Paid' WHERE id = ?").run(id);
      });
      const r = await call;
      assertInvariants(t);
      assert.equal(count(t.db, 'SELECT COUNT(*) FROM payment WHERE request_id = ?', id), 1);
      assert.equal(codeOf(r), 'INVALID_STATE', r.text);
    });
  });

  it('R-13 R-11: a lock held past 5 s returns retryable BUSY, stores nothing, and the same key then succeeds', async () => {
    await withServers(['a-manager'], async (t, [server]) => {
      const id = pending(t, 1000);
      const key = newKey();
      let r!: CallResult;
      await holdingWriteLock(t, async () => {
        r = await server!.call('approve_request', { requestId: id, idempotencyKey: key });
      });
      assert.equal(codeOf(r), 'BUSY', r.text);
      assert.equal(r.error!.retryable, true);
      assert.equal(count(t.db, "SELECT COUNT(*) FROM request WHERE status = 'Approved'"), 0);
      const retry = await server!.call('approve_request', { requestId: id, idempotencyKey: key });
      assert.equal(codeOf(retry), 'OK', retry.text);
      assert.equal(retry.structured!.replayed, false);
    });
  });
});
