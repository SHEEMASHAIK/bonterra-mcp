// Tool input/output schemas, word for word from the SPEC.md appendix. All objects are closed.
import * as z from 'zod';

const Id = z.string().min(1).max(64);
const Key = z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/, 'must be 8–128 characters from A-Z a-z 0-9 . _ : -');
const Text = z.string().trim().min(1).max(500);
/** Optional Text; empty after trimming is treated as absent (SPEC §10, item 3). */
const OptionalText = z.string().trim().max(500).optional();
const Cents = z.int().min(0);
const Status = z.enum(['Pending', 'Approved', 'Rejected', 'Paid']);
const USD = z.literal('USD');

const Participant = z.strictObject({ id: Id, name: z.string() });
const Fund = z.strictObject({ id: Id, name: z.string(), currency: USD, allocationCents: Cents });
const FundSummary = z.strictObject({
  id: Id, name: z.string(), currency: USD, allocationCents: Cents,
  committedCents: Cents, paidCents: Cents, availableCents: Cents,
});
const Payment = z.strictObject({ id: Id, amountCents: Cents, reference: z.string().nullable(), recordedBy: Id, recordedAt: z.string() });
const Request = z.strictObject({
  id: Id, participantId: Id, fundId: Id, purpose: z.string(), amountCents: Cents, currency: USD, status: Status,
  createdBy: Id, createdAt: z.string(), decidedBy: Id.nullable(), decidedAt: z.string().nullable(),
  decisionNote: z.string().nullable(), payment: Payment.nullable(),
});
const Mutation = z.strictObject({ request: Request, fund: FundSummary, replayed: z.boolean() });

export const inputs = {
  list_participants: z.strictObject({ query: Text.optional() }),
  list_funds: z.strictObject({}),
  get_funding_summary: z.strictObject({ fundId: Id.optional() }),
  list_requests: z.strictObject({
    status: Status.optional(),
    participantId: Id.optional(),
    fundId: Id.optional(),
    limit: z.int().min(1).max(100).default(50),
    offset: z.int().min(0).default(0),
  }),
  get_request: z.strictObject({ requestId: Id }),
  create_request: z.strictObject({
    participantId: Id, fundId: Id, purpose: Text, amountCents: z.int().min(1).max(1_000_000_000), idempotencyKey: Key,
  }),
  approve_request: z.strictObject({ requestId: Id, note: OptionalText, idempotencyKey: Key }),
  reject_request: z.strictObject({ requestId: Id, note: OptionalText, idempotencyKey: Key }),
  record_payment: z.strictObject({ requestId: Id, reference: OptionalText, idempotencyKey: Key }),
} as const;

export const outputs = {
  list_participants: z.strictObject({ participants: z.array(Participant) }),
  list_funds: z.strictObject({ funds: z.array(Fund) }),
  get_funding_summary: z.strictObject({
    funds: z.array(FundSummary),
    totals: z.strictObject({ currency: USD, allocationCents: Cents, committedCents: Cents, paidCents: Cents, availableCents: Cents }),
  }),
  list_requests: z.strictObject({ requests: z.array(Request), total: z.int().min(0) }),
  get_request: z.strictObject({ request: Request }),
  create_request: Mutation,
  approve_request: Mutation,
  reject_request: Mutation,
  record_payment: Mutation,
} as const;

export type ToolName = keyof typeof inputs;

/** Empty optional text counts as absent, so it validates and hashes the same as omission. */
export function dropEmpty<T extends Record<string, unknown>>(value: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) if (v !== '' && v !== undefined) out[k] = v;
  return out as T;
}
