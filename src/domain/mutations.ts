// Mutations (R-05..R-08, R-11, R-12). Check order after identity and input (SPEC §2):
// role -> idempotency -> record exists in caller's nonprofit -> state -> funds.
import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '../db/open.js';
import { DomainError, notFound } from './errors.js';
import { existsInOrg, loadFundSummary, loadRequest } from './records.js';
import { writeTx } from './tx.js';
import type { CreateRequestInput, DecisionInput, Mutation, PaymentInput, Request, Role, Staff, Status } from './types.js';

export type MutationTool = 'create_request' | 'approve_request' | 'reject_request' | 'record_payment';

const now = () => new Date().toISOString();

/** SHA-256 of the normalised arguments (sorted keys, no idempotencyKey, no undefined). */
export function argsHash(input: Record<string, unknown>): string {
  const normalised = Object.keys(input)
    .filter((k) => k !== 'idempotencyKey' && input[k] !== undefined)
    .sort()
    .map((k) => [k, input[k]]);
  return createHash('sha256').update(JSON.stringify(normalised)).digest('hex');
}

function requireRole(staff: Staff, role: Role, action: string): void {
  if (staff.role !== role) {
    throw new DomainError('FORBIDDEN', `only ${role} staff may ${action}`, { requiredRole: role, role: staff.role });
  }
}

function result(db: Db, staff: Staff, requestId: string, replayed: boolean): Mutation {
  const request = loadRequest(db, staff.orgId, requestId) as Request;
  const fund = loadFundSummary(db, staff.orgId, request.fundId);
  if (!fund) throw new Error(`fund ${request.fundId} missing for request ${requestId}`);
  return { request, fund, replayed };
}

/**
 * Shared shell: role check, then one write transaction holding the idempotency
 * lookup, the effect and the key record, so a key is stored only with its effect.
 */
function mutate(db: Db, staff: Staff, tool: MutationTool, role: Role, action: string,
  input: Record<string, unknown> & { idempotencyKey: string }, effect: () => string): Mutation {
  requireRole(staff, role, action);
  const hash = argsHash(input);
  return writeTx(db, () => {
    const prior = db.prepare('SELECT tool, args_hash, request_id FROM idempotency WHERE org_id = ? AND staff_id = ? AND key = ?')
      .get(staff.orgId, staff.id, input.idempotencyKey) as { tool: string; args_hash: string; request_id: string } | undefined;
    if (prior) {
      if (prior.tool === tool && prior.args_hash === hash) return result(db, staff, prior.request_id, true);
      throw new DomainError('IDEMPOTENCY_CONFLICT', 'this idempotency key was already used for a different call', { tool: prior.tool });
    }
    const requestId = effect();
    db.prepare('INSERT INTO idempotency (org_id, staff_id, key, tool, args_hash, request_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(staff.orgId, staff.id, input.idempotencyKey, tool, hash, requestId, now());
    return result(db, staff, requestId, false);
  });
}

function loadInState(db: Db, staff: Staff, requestId: string, expected: Status): Request {
  const request = loadRequest(db, staff.orgId, requestId);
  if (!request) throw notFound('request', requestId);
  if (request.status !== expected) {
    throw new DomainError('INVALID_STATE', `request is ${request.status}, expected ${expected}`, { currentStatus: request.status });
  }
  return request;
}

/** R-05: case workers create Pending requests; nothing is reserved. */
export function createRequest(db: Db, staff: Staff, input: CreateRequestInput): Mutation {
  return mutate(db, staff, 'create_request', 'case_worker', 'create requests', { ...input }, () => {
    if (!existsInOrg(db, 'participant', staff.orgId, input.participantId)) throw notFound('participant', input.participantId);
    if (!existsInOrg(db, 'fund', staff.orgId, input.fundId)) throw notFound('fund', input.fundId);
    const id = `req_${randomUUID()}`;
    db.prepare(`INSERT INTO request (id, org_id, participant_id, fund_id, purpose, amount_cents, status, created_by, created_at)
                VALUES (?, ?, ?, ?, ?, ?, 'Pending', ?, ?)`)
      .run(id, staff.orgId, input.participantId, input.fundId, input.purpose, input.amountCents, staff.id, now());
    return id;
  });
}

/** R-06: approve a Pending request, reserving the full amount only if it fits. */
export function approveRequest(db: Db, staff: Staff, input: DecisionInput): Mutation {
  return mutate(db, staff, 'approve_request', 'program_manager', 'approve requests', { ...input }, () => {
    const request = loadInState(db, staff, input.requestId, 'Pending');
    // Read under the write lock taken by BEGIN IMMEDIATE, so no competing approval can interleave.
    const fund = loadFundSummary(db, staff.orgId, request.fundId);
    if (!fund) throw new Error(`fund ${request.fundId} missing`);
    if (request.amountCents > fund.availableCents) {
      throw new DomainError('INSUFFICIENT_FUNDS', 'the fund does not have enough available money',
        { fundId: fund.id, availableCents: fund.availableCents, amountCents: request.amountCents });
    }
    decide(db, staff, request.id, 'Approved', input.note);
    return request.id;
  });
}

/** R-07: reject a Pending request; balances are unchanged. */
export function rejectRequest(db: Db, staff: Staff, input: DecisionInput): Mutation {
  return mutate(db, staff, 'reject_request', 'program_manager', 'reject requests', { ...input }, () => {
    const request = loadInState(db, staff, input.requestId, 'Pending');
    decide(db, staff, request.id, 'Rejected', input.note);
    return request.id;
  });
}

function decide(db: Db, staff: Staff, requestId: string, status: 'Approved' | 'Rejected', note: string | undefined): void {
  db.prepare('UPDATE request SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE org_id = ? AND id = ?')
    .run(status, staff.id, now(), note ?? null, staff.orgId, requestId);
}

/** R-08: one full payment against an Approved request; insert and status change commit together. */
export function recordPayment(db: Db, staff: Staff, input: PaymentInput): Mutation {
  return mutate(db, staff, 'record_payment', 'finance', 'record payments', { ...input }, () => {
    const request = loadInState(db, staff, input.requestId, 'Approved');
    db.prepare(`INSERT INTO payment (id, org_id, request_id, amount_cents, reference, recorded_by, recorded_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(`pay_${randomUUID()}`, staff.orgId, request.id, request.amountCents, input.reference ?? null, staff.id, now());
    db.prepare("UPDATE request SET status = 'Paid' WHERE org_id = ? AND id = ?").run(staff.orgId, request.id);
    return request.id;
  });
}
