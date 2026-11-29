// Domain shapes. Field names follow the SPEC.md appendix exactly.

export type Role = 'case_worker' | 'program_manager' | 'finance';
export type Status = 'Pending' | 'Approved' | 'Rejected' | 'Paid';

/** The caller, resolved server-side from the launcher's CB_STAFF_ID (R-01). */
export interface Staff {
  id: string;
  orgId: string;
  name: string;
  role: Role;
}

export interface Participant { id: string; name: string }

export interface Fund { id: string; name: string; currency: 'USD'; allocationCents: number }

export interface FundSummary extends Fund { committedCents: number; paidCents: number; availableCents: number }

export interface Totals {
  currency: 'USD';
  allocationCents: number;
  committedCents: number;
  paidCents: number;
  availableCents: number;
}

export interface Payment { id: string; amountCents: number; reference: string | null; recordedBy: string; recordedAt: string }

export interface Request {
  id: string;
  participantId: string;
  fundId: string;
  purpose: string;
  amountCents: number;
  currency: 'USD';
  status: Status;
  createdBy: string;
  createdAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  payment: Payment | null;
}

export interface Mutation { request: Request; fund: FundSummary; replayed: boolean }

// Inputs, already validated and normalised (trimmed) by the interface layer.
export interface CreateRequestInput { participantId: string; fundId: string; purpose: string; amountCents: number; idempotencyKey: string }
export interface DecisionInput { requestId: string; note?: string | undefined; idempotencyKey: string }
export interface PaymentInput { requestId: string; reference?: string | undefined; idempotencyKey: string }
export interface ListRequestsInput {
  status?: Status | undefined;
  participantId?: string | undefined;
  fundId?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}
