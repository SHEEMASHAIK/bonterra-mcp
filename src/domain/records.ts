// Row loading and mapping. Every query filters by org_id (R-02).
import type { Db } from '../db/open.js';
import type { FundSummary, Payment, Request, Role, Staff, Status } from './types.js';

interface RequestRow {
  id: string; participant_id: string; fund_id: string; purpose: string; amount_cents: number; status: Status;
  created_by: string; created_at: string; decided_by: string | null; decided_at: string | null; decision_note: string | null;
  p_id: string | null; p_amount_cents: number | null; p_reference: string | null; p_recorded_by: string | null; p_recorded_at: string | null;
}

export const REQUEST_SELECT = `
  SELECT r.id, r.participant_id, r.fund_id, r.purpose, r.amount_cents, r.status, r.created_by, r.created_at,
         r.decided_by, r.decided_at, r.decision_note,
         p.id AS p_id, p.amount_cents AS p_amount_cents, p.reference AS p_reference,
         p.recorded_by AS p_recorded_by, p.recorded_at AS p_recorded_at
  FROM request r
  LEFT JOIN payment p ON p.org_id = r.org_id AND p.request_id = r.id`;

export function toRequest(row: RequestRow): Request {
  const payment: Payment | null = row.p_id === null ? null : {
    id: row.p_id,
    amountCents: row.p_amount_cents as number,
    reference: row.p_reference,
    recordedBy: row.p_recorded_by as string,
    recordedAt: row.p_recorded_at as string,
  };
  return {
    id: row.id,
    participantId: row.participant_id,
    fundId: row.fund_id,
    purpose: row.purpose,
    amountCents: row.amount_cents,
    currency: 'USD',
    status: row.status,
    createdBy: row.created_by,
    createdAt: row.created_at,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    decisionNote: row.decision_note,
    payment,
  };
}

export function loadRequest(db: Db, orgId: string, requestId: string): Request | undefined {
  const row = db.prepare(`${REQUEST_SELECT} WHERE r.org_id = ? AND r.id = ?`).get(orgId, requestId) as RequestRow | undefined;
  return row && toRequest(row);
}

export function queryRequests(db: Db, where: string, params: unknown[], tail = ''): Request[] {
  return (db.prepare(`${REQUEST_SELECT} WHERE ${where} ${tail}`).all(...params) as RequestRow[]).map(toRequest);
}

interface FundRow { id: string; name: string; allocation_cents: number; committed: number; paid: number }

/** Balances derived from request rows; nothing is stored (SPEC §2). */
const FUND_SUMMARY_SELECT = `
  SELECT f.id, f.name, f.allocation_cents,
         COALESCE(SUM(CASE WHEN r.status = 'Approved' THEN r.amount_cents END), 0) AS committed,
         COALESCE(SUM(CASE WHEN r.status = 'Paid'     THEN r.amount_cents END), 0) AS paid
  FROM fund f
  LEFT JOIN request r ON r.org_id = f.org_id AND r.fund_id = f.id`;

function toFundSummary(row: FundRow): FundSummary {
  return {
    id: row.id,
    name: row.name,
    currency: 'USD',
    allocationCents: row.allocation_cents,
    committedCents: row.committed,
    paidCents: row.paid,
    availableCents: row.allocation_cents - row.committed - row.paid,
  };
}

export function loadFundSummaries(db: Db, orgId: string, fundId?: string): FundSummary[] {
  const rows = fundId === undefined
    ? db.prepare(`${FUND_SUMMARY_SELECT} WHERE f.org_id = ? GROUP BY f.id ORDER BY f.id`).all(orgId)
    : db.prepare(`${FUND_SUMMARY_SELECT} WHERE f.org_id = ? AND f.id = ? GROUP BY f.id`).all(orgId, fundId);
  return (rows as FundRow[]).map(toFundSummary);
}

export function loadFundSummary(db: Db, orgId: string, fundId: string): FundSummary | undefined {
  return loadFundSummaries(db, orgId, fundId)[0];
}

export function existsInOrg(db: Db, table: 'participant' | 'fund', orgId: string, id: string): boolean {
  return db.prepare(`SELECT 1 FROM ${table} WHERE org_id = ? AND id = ?`).get(orgId, id) !== undefined;
}

/** Resolves a staff ID to its nonprofit and role, or undefined if unknown (R-01). */
export function resolveStaff(db: Db, staffId: string): Staff | undefined {
  const row = db.prepare('SELECT id, org_id, name, role FROM staff WHERE id = ?').get(staffId) as
    { id: string; org_id: string; name: string; role: Role } | undefined;
  return row && { id: row.id, orgId: row.org_id, name: row.name, role: row.role };
}
