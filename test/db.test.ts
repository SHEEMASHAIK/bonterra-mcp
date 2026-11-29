import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { openDatabase, resetDatabase } from '../src/db/open.js';
import { count, tempDb, type TempDb } from './helpers.js';

let t: TempDb;
beforeEach(() => { t = tempDb(); });
afterEach(() => t.cleanup());

const insertRequest = (id: string, orgId = 'org-a', fundId = 'F1', amount = 30000, participantId = 'a-p1', createdBy = 'a-case-worker') =>
  t.db.prepare(`INSERT INTO request (id, org_id, participant_id, fund_id, purpose, amount_cents, status, created_by, created_at)
                VALUES (?, ?, ?, ?, 'rent', ?, 'Pending', ?, '2026-11-29T00:00:00.000Z')`)
    .run(id, orgId, participantId, fundId, amount, createdBy);

describe('database, seed and reset', () => {
  it('R-14: seed has two nonprofits with staff for every role, participants and the spec fund allocations', () => {
    assert.equal(count(t.db, 'SELECT COUNT(*) FROM organization'), 2);
    for (const org of ['org-a', 'org-b']) {
      assert.deepEqual(t.db.prepare('SELECT role FROM staff WHERE org_id = ? ORDER BY role').pluck().all(org),
        ['case_worker', 'finance', 'program_manager']);
      assert.ok(count(t.db, 'SELECT COUNT(*) FROM participant WHERE org_id = ?', org) > 0);
    }
    assert.deepEqual(t.db.prepare('SELECT id, org_id, allocation_cents FROM fund ORDER BY id').all(), [
      { id: 'F1', org_id: 'org-a', allocation_cents: 1_000_000 },
      { id: 'F2', org_id: 'org-a', allocation_cents: 50_000 },
      { id: 'F3', org_id: 'org-b', allocation_cents: 500_000 },
    ]);
  });

  it('AC-16 R-14: data persists after closing and reopening', () => {
    insertRequest('r1');
    t.db.close();
    const db = openDatabase(t.file);
    assert.equal(count(db, "SELECT COUNT(*) FROM request WHERE id = 'r1'"), 1);
    db.close();
  });

  it('AC-16 R-14: opening a missing database fails and creates nothing', () => {
    const missing = path.join(t.dir, 'nope', 'missing.db');
    assert.throws(() => openDatabase(missing));
    assert.equal(fs.existsSync(path.dirname(missing)), false);
    const alsoMissing = path.join(t.dir, 'missing.db');
    assert.throws(() => openDatabase(alsoMissing));
    assert.equal(fs.existsSync(alsoMissing), false);
  });

  it('AC-16 R-14: reset restores the seed', () => {
    insertRequest('r1');
    t.db.close();
    resetDatabase(t.file);
    const db = openDatabase(t.file);
    assert.equal(count(db, 'SELECT COUNT(*) FROM request'), 0);
    assert.equal(count(db, 'SELECT COUNT(*) FROM fund'), 3);
    db.close();
  });
});

describe('storage constraints', () => {
  it('R-02: composite foreign keys block cross-nonprofit references', () => {
    assert.throws(() => insertRequest('x1', 'org-a', 'F3'), /FOREIGN KEY/);
    assert.throws(() => insertRequest('x2', 'org-a', 'F1', 100, 'b-p1'), /FOREIGN KEY/);
    assert.throws(() => insertRequest('x3', 'org-a', 'F1', 100, 'a-p1', 'b-case-worker'), /FOREIGN KEY/);
    assert.equal(count(t.db, 'SELECT COUNT(*) FROM request'), 0);
  });

  it('R-10: amounts are integer cents within bounds', () => {
    assert.throws(() => insertRequest('x1', 'org-a', 'F1', 0), /CHECK/);
    assert.throws(() => insertRequest('x2', 'org-a', 'F1', 1_000_000_001), /CHECK/);
    assert.throws(() => insertRequest('x3', 'org-a', 'F1', 0.5));
  });

  it('R-08: a payment needs an Approved request and the exact amount; Paid needs a payment', () => {
    insertRequest('r1');
    const pay = (amount: number) => t.db.prepare(`INSERT INTO payment (id, org_id, request_id, amount_cents, recorded_by, recorded_at)
      VALUES (lower(hex(randomblob(8))), 'org-a', 'r1', ?, 'a-finance', '2026-11-29T00:00:00.000Z')`).run(amount);
    assert.throws(() => pay(30000), /Approved/); // still Pending
    t.db.prepare("UPDATE request SET status = 'Approved' WHERE id = 'r1'").run();
    assert.throws(() => t.db.prepare("UPDATE request SET status = 'Paid' WHERE id = 'r1'").run(), /full payment/);
    assert.throws(() => pay(29999), /full amount/);
    pay(30000);
    assert.throws(() => pay(30000), /UNIQUE/);
    t.db.prepare("UPDATE request SET status = 'Paid' WHERE id = 'r1'").run();
    assert.equal(count(t.db, "SELECT COUNT(*) FROM payment WHERE request_id = 'r1'"), 1);
    assert.throws(() => t.db.prepare("DELETE FROM payment WHERE request_id = 'r1'").run(), /append-only/);
  });

  it('R-12: invalid transitions and edits are blocked in storage', () => {
    insertRequest('r1');
    assert.throws(() => t.db.prepare("UPDATE request SET status = 'Paid' WHERE id = 'r1'").run(), /transition|full payment/);
    t.db.prepare("UPDATE request SET status = 'Rejected' WHERE id = 'r1'").run();
    assert.throws(() => t.db.prepare("UPDATE request SET status = 'Approved' WHERE id = 'r1'").run(), /transition/);
    assert.throws(() => t.db.prepare("UPDATE request SET amount_cents = 1 WHERE id = 'r1'").run(), /immutable/);
  });
});
