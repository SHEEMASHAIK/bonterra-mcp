// Read operations (R-04, R-09). All roles may read, always within their own nonprofit (R-02).
import type { Db } from '../db/open.js';
import { notFound } from './errors.js';
import { existsInOrg, loadFundSummaries, loadRequest, queryRequests } from './records.js';
import { readTx } from './tx.js';
import type { Fund, FundSummary, ListRequestsInput, Participant, Request, Staff, Totals } from './types.js';

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export function listParticipants(db: Db, staff: Staff, input: { query?: string | undefined }): { participants: Participant[] } {
  const participants = input.query === undefined
    ? db.prepare('SELECT id, name FROM participant WHERE org_id = ? ORDER BY name, id').all(staff.orgId)
    : db.prepare("SELECT id, name FROM participant WHERE org_id = ? AND name LIKE ? ESCAPE '\\' ORDER BY name, id")
      .all(staff.orgId, `%${escapeLike(input.query)}%`);
  return { participants: participants as Participant[] };
}

export function listFunds(db: Db, staff: Staff): { funds: Fund[] } {
  const rows = db.prepare('SELECT id, name, allocation_cents FROM fund WHERE org_id = ? ORDER BY id').all(staff.orgId) as
    { id: string; name: string; allocation_cents: number }[];
  return { funds: rows.map((r) => ({ id: r.id, name: r.name, currency: 'USD', allocationCents: r.allocation_cents })) };
}

export function getFundingSummary(db: Db, staff: Staff, input: { fundId?: string | undefined }): { funds: FundSummary[]; totals: Totals } {
  return readTx(db, () => {
    if (input.fundId !== undefined && !existsInOrg(db, 'fund', staff.orgId, input.fundId)) throw notFound('fund', input.fundId);
    const funds = loadFundSummaries(db, staff.orgId, input.fundId);
    const totals: Totals = { currency: 'USD', allocationCents: 0, committedCents: 0, paidCents: 0, availableCents: 0 };
    for (const f of funds) {
      totals.allocationCents += f.allocationCents;
      totals.committedCents += f.committedCents;
      totals.paidCents += f.paidCents;
      totals.availableCents += f.availableCents;
    }
    return { funds, totals };
  });
}

export function listRequests(db: Db, staff: Staff, input: ListRequestsInput): { requests: Request[]; total: number } {
  const where = ['r.org_id = ?'];
  const params: unknown[] = [staff.orgId];
  if (input.status !== undefined) { where.push('r.status = ?'); params.push(input.status); }
  if (input.participantId !== undefined) { where.push('r.participant_id = ?'); params.push(input.participantId); }
  if (input.fundId !== undefined) { where.push('r.fund_id = ?'); params.push(input.fundId); }
  const clause = where.join(' AND ');
  const limit = input.limit ?? 50;
  const offset = input.offset ?? 0;
  return readTx(db, () => {
    const total = db.prepare(`SELECT COUNT(*) FROM request r WHERE ${clause}`).pluck().get(...params) as number;
    // Newest first; rowid breaks ties between requests created in the same millisecond.
    const requests = queryRequests(db, clause, [...params, limit, offset], 'ORDER BY r.created_at DESC, r.rowid DESC LIMIT ? OFFSET ?');
    return { requests, total };
  });
}

export function getRequest(db: Db, staff: Staff, input: { requestId: string }): { request: Request } {
  const request = loadRequest(db, staff.orgId, input.requestId);
  if (!request) throw notFound('request', input.requestId);
  return { request };
}
