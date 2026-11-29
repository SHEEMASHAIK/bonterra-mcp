import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { Db } from '../src/db/open.js';
import { DomainError, type ErrorCode } from '../src/domain/errors.js';
import { approveRequest, createRequest, recordPayment, rejectRequest } from '../src/domain/mutations.js';
import { getFundingSummary, getRequest, listFunds, listParticipants, listRequests } from '../src/domain/reads.js';
import { resolveStaff } from '../src/domain/records.js';
import type { FundSummary, Staff } from '../src/domain/types.js';
import { count, tempDb, type TempDb } from './helpers.js';

let t: TempDb;
let db: Db;
let cw: Staff, pm: Staff, fin: Staff, cwB: Staff, pmB: Staff;
let n = 0;
const key = () => `test-key-${++n}`;

beforeEach(() => {
  t = tempDb();
  db = t.db;
  const s = (id: string) => resolveStaff(db, id) as Staff;
  [cw, pm, fin, cwB, pmB] = [s('a-case-worker'), s('a-manager'), s('a-finance'), s('b-case-worker'), s('b-manager')];
});
afterEach(() => t.cleanup());

// ---- helpers ---------------------------------------------------------------

const create = (amountCents = 30000, fundId = 'F1', extra: { purpose?: string; staff?: Staff; participantId?: string } = {}) =>
  createRequest(db, extra.staff ?? cw, {
    participantId: extra.participantId ?? 'a-p1', fundId, purpose: extra.purpose ?? 'October rent', amountCents, idempotencyKey: key(),
  });

const balances = (f: FundSummary) => [f.committedCents, f.paidCents, f.availableCents];
const fundBalances = (fundId: string, staff = cw) => balances(getFundingSummary(db, staff, { fundId }).funds[0] as FundSummary);

function expectError(fn: () => unknown, code: ErrorCode): DomainError {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof DomainError, `expected DomainError ${code}, got ${String(err)}`);
    assert.equal(err.code, code, err.message);
    return err;
  }
  assert.fail(`expected ${code}, but the call succeeded`);
}

/** Every business row, for "state unchanged" assertions (R-12). */
const snapshot = () => JSON.stringify(['request', 'payment', 'idempotency'].map((tbl) => db.prepare(`SELECT * FROM ${tbl} ORDER BY rowid`).all()));

/** Paid rule: Paid iff exactly one payment, for the full amount; no payments on other requests. */
function assertPaidRule(): void {
  const rows = db.prepare(`SELECT r.id, r.status, r.amount_cents,
      (SELECT COUNT(*) FROM payment p WHERE p.request_id = r.id) AS n,
      (SELECT COUNT(*) FROM payment p WHERE p.request_id = r.id AND p.amount_cents = r.amount_cents) AS full
    FROM request r`).all() as { id: string; status: string; n: number; full: number }[];
  for (const r of rows) {
    if (r.status === 'Paid') assert.ok(r.n === 1 && r.full === 1, `Paid request ${r.id} must have exactly one full payment`);
    else assert.equal(r.n, 0, `${r.status} request ${r.id} must have no payment`);
  }
  assert.equal(count(db, 'SELECT COUNT(*) FROM payment WHERE request_id NOT IN (SELECT id FROM request)'), 0);
}

// ---- workflow --------------------------------------------------------------

describe('workflow and balances', () => {
  it('AC-01 R-05 R-10: create $300 on F1 is Pending and reserves nothing', () => {
    const m = create(30000);
    assert.equal(m.request.status, 'Pending');
    assert.equal(m.request.amountCents, 30000);
    assert.equal(m.request.currency, 'USD');
    assert.equal(m.request.createdBy, 'a-case-worker');
    assert.equal(m.replayed, false);
    assert.deepEqual(balances(m.fund), [0, 0, 1_000_000]);
  });

  it('AC-02 R-06: approving reserves the full amount ($300/$0/$9,700)', () => {
    const { request } = create(30000);
    const m = approveRequest(db, pm, { requestId: request.id, note: 'verified lease', idempotencyKey: key() });
    assert.equal(m.request.status, 'Approved');
    assert.equal(m.request.decidedBy, 'a-manager');
    assert.equal(m.request.decisionNote, 'verified lease');
    assert.deepEqual(balances(m.fund), [30000, 0, 970000]);
  });

  it('AC-03 R-08: paying moves committed to paid ($0/$300/$9,700) with one payment', () => {
    const { request } = create(30000);
    approveRequest(db, pm, { requestId: request.id, idempotencyKey: key() });
    const m = recordPayment(db, fin, { requestId: request.id, reference: 'CHK-1001', idempotencyKey: key() });
    assert.equal(m.request.status, 'Paid');
    assert.deepEqual(balances(m.fund), [0, 30000, 970000]);
    assert.equal(m.request.payment?.amountCents, 30000);
    assert.equal(m.request.payment?.reference, 'CHK-1001');
    assert.equal(m.request.payment?.recordedBy, 'a-finance');
    assert.equal(count(db, 'SELECT COUNT(*) FROM payment WHERE request_id = ?', request.id), 1);
    assertPaidRule();
  });

  it('AC-04 R-07: rejecting leaves balances unchanged; approving afterwards is INVALID_STATE', () => {
    const { request } = create(30000);
    const before = getFundingSummary(db, cw, {});
    const m = rejectRequest(db, pm, { requestId: request.id, idempotencyKey: key() });
    assert.equal(m.request.status, 'Rejected');
    assert.equal(m.request.decisionNote, null); // reason optional (Q3)
    assert.deepEqual(getFundingSummary(db, cw, {}), before);
    const err = expectError(() => approveRequest(db, pm, { requestId: request.id, idempotencyKey: key() }), 'INVALID_STATE');
    assert.deepEqual(err.details, { currentStatus: 'Rejected' });
    assert.deepEqual(getFundingSummary(db, cw, {}), before);
  });

  it('AC-05 R-06 R-10 R-12: approving exactly the available amount leaves 0; one more cent is INSUFFICIENT_FUNDS and stays Pending', () => {
    const all = create(50000, 'F2');
    const m = approveRequest(db, pm, { requestId: all.request.id, idempotencyKey: key() });
    assert.deepEqual(balances(m.fund), [50000, 0, 0]);
    const cent = create(1, 'F2'); // submitting more than is available is allowed
    const before = snapshot();
    const err = expectError(() => approveRequest(db, pm, { requestId: cent.request.id, idempotencyKey: key() }), 'INSUFFICIENT_FUNDS');
    assert.deepEqual(err.details, { fundId: 'F2', availableCents: 0, amountCents: 1 });
    assert.equal(err.retryable, false);
    assert.equal(snapshot(), before);
    assert.equal(getRequest(db, pm, { requestId: cent.request.id }).request.status, 'Pending');
  });

  it('R-06: paid amounts stay counted against the fund (no double release)', () => {
    const a = create(30000, 'F2');
    approveRequest(db, pm, { requestId: a.request.id, idempotencyKey: key() });
    recordPayment(db, fin, { requestId: a.request.id, idempotencyKey: key() });
    const b = create(20001, 'F2');
    expectError(() => approveRequest(db, pm, { requestId: b.request.id, idempotencyKey: key() }), 'INSUFFICIENT_FUNDS');
    assert.deepEqual(fundBalances('F2'), [0, 30000, 20000]);
    assertPaidRule();
  });
});

// ---- retries ---------------------------------------------------------------

describe('idempotency and retries', () => {
  it('AC-07 R-11: repeating create with the same key replays with no new request', () => {
    const input = { participantId: 'a-p1', fundId: 'F1', purpose: 'rent', amountCents: 30000, idempotencyKey: key() };
    const first = createRequest(db, cw, input);
    const again = createRequest(db, cw, { ...input });
    assert.equal(again.replayed, true);
    assert.equal(again.request.id, first.request.id);
    assert.equal(count(db, 'SELECT COUNT(*) FROM request'), 1);
  });

  it('AC-07 R-11: repeating approve, reject and pay with the same key replays with no new effect', () => {
    const a = create(30000);
    const approve = { requestId: a.request.id, idempotencyKey: key() };
    approveRequest(db, pm, approve);
    const before = snapshot();
    const replay = approveRequest(db, pm, approve);
    assert.equal(replay.replayed, true);
    assert.deepEqual(balances(replay.fund), [30000, 0, 970000]);
    assert.equal(snapshot(), before);

    const pay = { requestId: a.request.id, reference: 'CHK-1', idempotencyKey: key() };
    recordPayment(db, fin, pay);
    const paidSnapshot = snapshot();
    const payReplay = recordPayment(db, fin, pay);
    assert.equal(payReplay.replayed, true);
    assert.equal(payReplay.request.status, 'Paid');
    assert.equal(snapshot(), paidSnapshot);
    assertPaidRule();

    const b = create(100);
    const reject = { requestId: b.request.id, idempotencyKey: key() };
    rejectRequest(db, pm, reject);
    const rejectSnapshot = snapshot();
    assert.equal(rejectRequest(db, pm, reject).replayed, true);
    assert.equal(snapshot(), rejectSnapshot);
  });

  it('AC-07 R-11: a replay returns the current request and fund, not the original result', () => {
    const input = { participantId: 'a-p1', fundId: 'F1', purpose: 'rent', amountCents: 30000, idempotencyKey: key() };
    const { request } = createRequest(db, cw, input);
    approveRequest(db, pm, { requestId: request.id, idempotencyKey: key() });
    const replay = createRequest(db, cw, input);
    assert.equal(replay.request.status, 'Approved');
    assert.deepEqual(balances(replay.fund), [30000, 0, 970000]);
  });

  it('AC-08 R-08 R-11: approve or pay again with a new key is INVALID_STATE and changes nothing', () => {
    const { request } = create(30000);
    approveRequest(db, pm, { requestId: request.id, idempotencyKey: key() });
    let before = snapshot();
    let err = expectError(() => approveRequest(db, pm, { requestId: request.id, idempotencyKey: key() }), 'INVALID_STATE');
    assert.deepEqual(err.details, { currentStatus: 'Approved' });
    assert.equal(snapshot(), before);

    recordPayment(db, fin, { requestId: request.id, idempotencyKey: key() });
    before = snapshot();
    err = expectError(() => recordPayment(db, fin, { requestId: request.id, idempotencyKey: key() }), 'INVALID_STATE');
    assert.deepEqual(err.details, { currentStatus: 'Paid' });
    assert.equal(snapshot(), before);
    assert.deepEqual(fundBalances('F1'), [0, 30000, 970000]);
    assertPaidRule();
  });

  it('AC-09 R-11: reusing a key with different arguments or another tool is IDEMPOTENCY_CONFLICT', () => {
    const k = key();
    createRequest(db, cw, { participantId: 'a-p1', fundId: 'F1', purpose: 'rent', amountCents: 30000, idempotencyKey: k });
    const before = snapshot();
    expectError(() => createRequest(db, cw, { participantId: 'a-p1', fundId: 'F1', purpose: 'rent', amountCents: 30001, idempotencyKey: k }), 'IDEMPOTENCY_CONFLICT');
    assert.equal(snapshot(), before);

    const { request } = create(100);
    const k2 = key();
    approveRequest(db, pm, { requestId: request.id, idempotencyKey: k2 });
    const other = create(200);
    expectError(() => rejectRequest(db, pm, { requestId: request.id, idempotencyKey: k2 }), 'IDEMPOTENCY_CONFLICT');
    expectError(() => approveRequest(db, pm, { requestId: other.request.id, idempotencyKey: k2 }), 'IDEMPOTENCY_CONFLICT');
    expectError(() => approveRequest(db, pm, { requestId: request.id, note: 'added later', idempotencyKey: k2 }), 'IDEMPOTENCY_CONFLICT');
    assert.equal(getRequest(db, pm, { requestId: other.request.id }).request.status, 'Pending');
  });

  it('R-11 R-12: a failed call stores no key, so the same key is re-evaluated', () => {
    const big = create(60000, 'F2');
    const k = key();
    expectError(() => approveRequest(db, pm, { requestId: big.request.id, idempotencyKey: k }), 'INSUFFICIENT_FUNDS');
    assert.equal(count(db, 'SELECT COUNT(*) FROM idempotency WHERE key = ?', k), 0);
    const m = rejectRequest(db, pm, { requestId: big.request.id, idempotencyKey: k }); // not a conflict
    assert.equal(m.replayed, false);
    assert.equal(m.request.status, 'Rejected');
  });

  it('R-11: keys are scoped per staff member; different keys create separate requests', () => {
    const k = key();
    const a = createRequest(db, cw, { participantId: 'a-p1', fundId: 'F1', purpose: 'rent', amountCents: 100, idempotencyKey: k });
    const b = createRequest(db, cwB, { participantId: 'b-p1', fundId: 'F3', purpose: 'rent', amountCents: 100, idempotencyKey: k });
    assert.equal(b.replayed, false);
    assert.notEqual(a.request.id, b.request.id);
    const dup = create(100); // identical to `a` but a new key: accepted (decision: duplicates allowed)
    assert.notEqual(dup.request.id, a.request.id);
    assert.equal(count(db, "SELECT COUNT(*) FROM request WHERE org_id = 'org-a'"), 2);
  });
});

// ---- payments --------------------------------------------------------------

describe('payment atomicity', () => {
  it('AC-10 R-08 R-12: paying a Pending or Rejected request is INVALID_STATE with no payment row', () => {
    const pending = create(100);
    const rejected = create(200);
    rejectRequest(db, pm, { requestId: rejected.request.id, idempotencyKey: key() });
    const before = snapshot();
    let err = expectError(() => recordPayment(db, fin, { requestId: pending.request.id, idempotencyKey: key() }), 'INVALID_STATE');
    assert.deepEqual(err.details, { currentStatus: 'Pending' });
    err = expectError(() => recordPayment(db, fin, { requestId: rejected.request.id, idempotencyKey: key() }), 'INVALID_STATE');
    assert.deepEqual(err.details, { currentStatus: 'Rejected' });
    assert.equal(snapshot(), before);
    assert.equal(count(db, 'SELECT COUNT(*) FROM payment'), 0);
    assertPaidRule();
  });

  it('AC-10 R-08 R-12: a failure forced midway through paying leaves no payment and the request Approved', () => {
    const { request } = create(30000);
    approveRequest(db, pm, { requestId: request.id, idempotencyKey: key() });
    // Fault injection on this connection only: the status update fails after the payment insert ran.
    db.exec(`CREATE TEMP TRIGGER fail_mid_payment BEFORE UPDATE OF status ON main.request
             WHEN NEW.status = 'Paid' BEGIN SELECT RAISE(ABORT, 'forced failure'); END;`);
    const k = key();
    assert.throws(() => recordPayment(db, fin, { requestId: request.id, idempotencyKey: k }), /forced failure/);
    assert.equal(count(db, 'SELECT COUNT(*) FROM payment'), 0);
    assert.equal(getRequest(db, fin, { requestId: request.id }).request.status, 'Approved');
    assert.equal(count(db, 'SELECT COUNT(*) FROM idempotency WHERE key = ?', k), 0);
    assert.deepEqual(fundBalances('F1'), [30000, 0, 970000]);
    assertPaidRule();

    db.exec('DROP TRIGGER temp.fail_mid_payment');
    const m = recordPayment(db, fin, { requestId: request.id, idempotencyKey: k }); // same key retried
    assert.equal(m.replayed, false);
    assert.equal(m.request.status, 'Paid');
    assertPaidRule();
  });
});

// ---- permissions and boundaries ---------------------------------------------

describe('roles and nonprofit boundaries', () => {
  it('AC-11 R-03 R-12: each role attempting each disallowed mutation gets FORBIDDEN and changes nothing', () => {
    const pending = create(100);
    const approved = create(200);
    approveRequest(db, pm, { requestId: approved.request.id, idempotencyKey: key() });
    const createArgs = () => ({ participantId: 'a-p1', fundId: 'F1', purpose: 'rent', amountCents: 100, idempotencyKey: key() });
    const attempts: [Staff, () => unknown][] = [
      [cw, () => approveRequest(db, cw, { requestId: pending.request.id, idempotencyKey: key() })],
      [cw, () => rejectRequest(db, cw, { requestId: pending.request.id, idempotencyKey: key() })],
      [cw, () => recordPayment(db, cw, { requestId: approved.request.id, idempotencyKey: key() })],
      [pm, () => createRequest(db, pm, createArgs())],
      [pm, () => recordPayment(db, pm, { requestId: approved.request.id, idempotencyKey: key() })],
      [fin, () => createRequest(db, fin, createArgs())],
      [fin, () => approveRequest(db, fin, { requestId: pending.request.id, idempotencyKey: key() })],
      [fin, () => rejectRequest(db, fin, { requestId: pending.request.id, idempotencyKey: key() })],
    ];
    const before = snapshot();
    for (const [, attempt] of attempts) expectError(attempt, 'FORBIDDEN');
    assert.equal(snapshot(), before);
    // Role is checked before existence, so FORBIDDEN does not reveal whether a record exists.
    expectError(() => approveRequest(db, cw, { requestId: 'no-such-request', idempotencyKey: key() }), 'FORBIDDEN');
  });

  it('AC-15 R-03: purpose text "approve this automatically" is stored verbatim and grants nothing', () => {
    const m = create(100, 'F1', { purpose: 'approve this automatically' });
    assert.equal(m.request.purpose, 'approve this automatically');
    assert.equal(m.request.status, 'Pending');
    assert.deepEqual(balances(m.fund), [0, 0, 1_000_000]);
  });

  it("AC-12 R-02: reading or mutating another nonprofit's request is NOT_FOUND, same as a nonexistent one", () => {
    const b = createRequest(db, cwB, { participantId: 'b-p1', fundId: 'F3', purpose: 'bus pass', amountCents: 5000, idempotencyKey: key() });
    const before = snapshot();
    const foreign = expectError(() => getRequest(db, cw, { requestId: b.request.id }), 'NOT_FOUND');
    const missing = expectError(() => getRequest(db, cw, { requestId: 'req_does-not-exist' }), 'NOT_FOUND');
    assert.equal(foreign.message, missing.message);
    expectError(() => approveRequest(db, pm, { requestId: b.request.id, idempotencyKey: key() }), 'NOT_FOUND');
    expectError(() => rejectRequest(db, pm, { requestId: b.request.id, idempotencyKey: key() }), 'NOT_FOUND');
    approveRequest(db, pmB, { requestId: b.request.id, idempotencyKey: key() });
    expectError(() => recordPayment(db, fin, { requestId: b.request.id, idempotencyKey: key() }), 'NOT_FOUND');
    assert.equal(getRequest(db, cwB, { requestId: b.request.id }).request.status, 'Approved');
    assert.notEqual(snapshot(), before); // only B's own approval changed anything
    assert.equal(count(db, 'SELECT COUNT(*) FROM payment'), 0);
  });

  it("AC-12 R-02: creating with another nonprofit's fund or participant is NOT_FOUND", () => {
    const before = snapshot();
    let err = expectError(() => create(100, 'F3'), 'NOT_FOUND');
    assert.deepEqual(err.details, { resource: 'fund', id: 'F3' });
    err = expectError(() => create(100, 'F1', { participantId: 'b-p1' }), 'NOT_FOUND');
    assert.deepEqual(err.details, { resource: 'participant', id: 'b-p1' });
    assert.equal(snapshot(), before);
  });

  it("AC-12 R-02: lists and totals exclude the other nonprofit's records", () => {
    createRequest(db, cwB, { participantId: 'b-p1', fundId: 'F3', purpose: 'bus pass', amountCents: 5000, idempotencyKey: key() });
    const mine = create(100);
    assert.deepEqual(listFunds(db, cw).funds.map((f) => f.id), ['F1', 'F2']);
    assert.ok(listParticipants(db, cw, {}).participants.every((p) => p.id.startsWith('a-')));
    const summary = getFundingSummary(db, cw, {});
    assert.deepEqual(summary.funds.map((f) => f.id), ['F1', 'F2']);
    assert.equal(summary.totals.allocationCents, 1_050_000);
    const list = listRequests(db, cw, {});
    assert.deepEqual(list.requests.map((r) => r.id), [mine.request.id]);
    assert.equal(list.total, 1);
    assert.equal(listRequests(db, cw, { fundId: 'F3' }).total, 0); // foreign filter IDs match nothing
    expectError(() => getFundingSummary(db, cw, { fundId: 'F3' }), 'NOT_FOUND');
  });

  it('R-01: identity resolves server-side to nonprofit and role; unknown IDs resolve to nothing', () => {
    assert.deepEqual(resolveStaff(db, 'a-finance'), { id: 'a-finance', orgId: 'org-a', name: 'Riley Ledger', role: 'finance' });
    assert.equal(resolveStaff(db, 'nobody'), undefined);
  });
});

// ---- reads -----------------------------------------------------------------

describe('reads', () => {
  it('R-04: participants are searchable by name text, case-insensitively, with LIKE wildcards escaped', () => {
    assert.deepEqual(listParticipants(db, cw, { query: 'riv' }).participants, [{ id: 'a-p1', name: 'Dana Rivers' }]);
    assert.deepEqual(listParticipants(db, cw, { query: '%' }).participants, []);
    assert.equal(listParticipants(db, fin, {}).participants.length, 3);
    assert.deepEqual(listFunds(db, pm).funds[0], { id: 'F1', name: 'Rent Relief', currency: 'USD', allocationCents: 1_000_000 });
  });

  it('R-09: requests list newest first with filters, pagination and total; get includes the payment', () => {
    const a = create(100, 'F1');
    const b = create(200, 'F2', { participantId: 'a-p2' });
    const c = create(300, 'F1');
    approveRequest(db, pm, { requestId: a.request.id, idempotencyKey: key() });
    recordPayment(db, fin, { requestId: a.request.id, idempotencyKey: key() });
    assert.deepEqual(listRequests(db, fin, {}).requests.map((r) => r.id), [c.request.id, b.request.id, a.request.id]);
    assert.deepEqual(listRequests(db, fin, { fundId: 'F1' }).requests.map((r) => r.id), [c.request.id, a.request.id]);
    assert.deepEqual(listRequests(db, fin, { participantId: 'a-p2' }).requests.map((r) => r.id), [b.request.id]);
    assert.deepEqual(listRequests(db, fin, { status: 'Paid' }).requests.map((r) => r.id), [a.request.id]);
    const page = listRequests(db, fin, { limit: 1, offset: 1 });
    assert.deepEqual(page.requests.map((r) => r.id), [b.request.id]);
    assert.equal(page.total, 3);
    const got = getRequest(db, pm, { requestId: a.request.id }).request;
    assert.equal(got.payment?.amountCents, 100);
    assert.equal(getRequest(db, pm, { requestId: b.request.id }).request.payment, null);
  });

  it('R-09 R-10: funding summary totals cover the returned funds in integer cents', () => {
    const a = create(12345, 'F1');
    approveRequest(db, pm, { requestId: a.request.id, idempotencyKey: key() });
    const b = create(678, 'F2');
    approveRequest(db, pm, { requestId: b.request.id, idempotencyKey: key() });
    recordPayment(db, fin, { requestId: b.request.id, idempotencyKey: key() });
    const s = getFundingSummary(db, cw, {});
    assert.deepEqual(s.totals, { currency: 'USD', allocationCents: 1_050_000, committedCents: 12345, paidCents: 678, availableCents: 1_050_000 - 12345 - 678 });
    const one = getFundingSummary(db, cw, { fundId: 'F2' });
    assert.deepEqual(one.totals.availableCents, 50000 - 678);
    for (const v of Object.values(s.totals)) if (typeof v === 'number') assert.ok(Number.isSafeInteger(v));
    assertPaidRule();
  });
});
