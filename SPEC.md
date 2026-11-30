# Community Bridge: Emergency Assistance Funding (approved spec, including revisions 1–4 in §10; v0.1 draft in docs/spec-history/)

## 1. Requirements

**Users:** `case_worker`, `program_manager`, `finance`; one role and one nonprofit each.
**Workflow:** submit → approve or reject → pay; all staff read requests and summaries.
**Goals:** a headless MCP server; exact money; no overspend, duplicate financial effect or unauthorized access.
**Non-goals:** UI, real payments, OAuth implementation, hosting, LLM integration, MCP resources/prompts, intake, grant applications, editing, partial payments, cancellations, refunds, payment failures.

| ID | Requirement |
|---|---|
| R-01 | Identity comes only from the launcher, resolved server-side; missing or unknown is rejected. |
| R-02 | Every read and write is limited to the caller's nonprofit. |
| R-03 | Roles are enforced server-side; arguments and stored text grant nothing. |
| R-04 | Staff look up participants and funds. |
| R-05 | Case workers create Pending requests; nothing is reserved. |
| R-06 | Managers approve Pending requests, atomically reserving the full amount if available. |
| R-07 | Managers reject Pending requests; balances are unchanged. |
| R-08 | Finance records one full payment per Approved request. |
| R-09 | Staff retrieve requests, statuses and funding summaries. |
| R-10 | Money is exact integer USD cents. |
| R-11 | Retrying a mutation never repeats its effect. |
| R-12 | A failed action changes nothing. |
| R-13 | Discoverable, validated tools with output schemas, structured results and stable error codes. |
| R-14 | Local persistence; setup/reset separate from startup; seed data for two nonprofits. |
| R-15 | stdio transport; stdout carries only protocol messages; logs use stderr. |

## 2. Business behavior

**Transitions:** new → `Pending` → `Approved` or `Rejected`; `Approved` → `Paid`. Anything else is `INVALID_STATE`.

**Budget** per fund, from request rows, never stored: `committed = Σ Approved`, `paid = Σ Paid`, `available = allocation − committed − paid ≥ 0`. Approval needs `amount ≤ available`; submission does not.

**Payment rule:** a request is Paid if and only if it has exactly one payment, for the full amount. The payment insert and status change commit together.

**Validation:** `amountCents` is an integer 1–1,000,000,000, never rounded or parsed from a string. `purpose` and optional `note`/`reference` are 1–500 characters after trimming; an empty optional counts as absent. Unknown arguments are rejected.

**Check order** (first failure wins): identity → input → role → idempotency → record in caller's nonprofit → state → funds.

**Retries:** each mutation takes an `idempotencyKey` scoped to (nonprofit, staff), stored with tool, argument hash and request ID only when the effect commits.
- Same key, tool and arguments (after trimming): no new effect; returns the **current** request and fund, `replayed: true`.
- Same key, any other difference, including an optional field sent in only one call: `IDEMPOTENCY_CONFLICT`.
- New key on an already-transitioned request: `INVALID_STATE` with `details.currentStatus`. New keys on `create_request` create new requests.

**Concurrency:** each mutation is one SQLite `BEGIN IMMEDIATE` transaction: the write lock precedes every dependent read, so check and effect are atomic across processes. WAL mode; a lock wait over 5 s returns retryable `BUSY`.

## 3. Data model

Business rows carry `org_id`. Composite foreign keys `(org_id, x_id)` block cross-nonprofit references in storage.

| Entity | Fields (besides `id`, `org_id`) | Constraints |
|---|---|---|
| organization | name | |
| staff | name, role | one nonprofit, one role |
| participant | name | |
| fund | name, allocation_cents | ≥ 0 |
| request | participant_id, fund_id, purpose, amount_cents, status, created_by/at, decided_by/at, decision_note | amount > 0; valid status |
| payment | request_id, amount_cents, reference, recorded_by/at | request_id **unique**; triggers require an Approved request and equal amount, and block Paid without a payment |
| idempotency | staff_id, key, tool, args_hash, request_id | unique (org_id, staff_id, key) |

**Money:** SQLite `INTEGER` and safe JavaScript integers, in cents; no floating point; USD only. Timestamps are server-set ISO 8601 UTC.

## 4. MCP interface

The appendix lists the nine tools with effects, schemas and business errors. Reads have no side effects. Any tool may also return `UNAUTHENTICATED`, `VALIDATION_ERROR`, `BUSY` or `INTERNAL_ERROR`; mutations also `FORBIDDEN` and `IDEMPOTENCY_CONFLICT`.

**Success:** `structuredContent` matching the output schema, plus the same JSON as text.
**Errors:** `isError: true` with text `{"error":{"code","message","retryable","details?"}}`. Only `BUSY` is retryable. No SQL or stack traces. Unknown tools and malformed messages are SDK protocol errors. Another nonprofit's ID gets the same `NOT_FOUND` as a missing one.

## 5. Permissions

All roles read. Only `case_worker` creates; only `program_manager` approves or rejects; only `finance` records payments.

The launcher sets `CB_STAFF_ID`. If it is missing or unknown, the server exits non-zero before serving. Identity is re-read on every call (`UNAUTHENTICATED` if gone). No tool takes staff, role or nonprofit arguments; queries filter by the resolved `org_id`. Every role sees every tool; permissions apply at call time. **Trust limit:** whoever controls the launcher chooses the identity; this is not authentication.

## 6. Acceptance criteria

Nonprofit A: F1 $10,000, F2 $500. Nonprofit B: F3 $5,000. Balances are committed/paid/available.

| ID | Given / when | Expected | Req |
|---|---|---|---|
| AC-01 | Create $300 on F1 | Pending; $0/$0/$10,000 | 05 |
| AC-02 | Approve it | $300/$0/$9,700 | 06 |
| AC-03 | Pay it | $0/$300/$9,700; one payment | 08 |
| AC-04 | Reject a Pending request, then approve it | balances unchanged; INVALID_STATE | 07 |
| AC-05 | Approve exactly the available amount, then 1 cent more | available 0; INSUFFICIENT_FUNDS, stays Pending | 06,10,12 |
| AC-06 | Two processes concurrently approve $300 requests on F2 | one succeeds, one INSUFFICIENT_FUNDS; $200 available | 06 |
| AC-07 | Repeat a mutation with the same key | `replayed: true`; no new effect | 11 |
| AC-08 | Repeat approve or pay with a new key | INVALID_STATE; unchanged | 08,11 |
| AC-09 | Reuse a key with different arguments | IDEMPOTENCY_CONFLICT | 11 |
| AC-10 | Pay a Pending or Rejected request; fail mid-payment | no payment row; status unchanged | 08,12 |
| AC-11 | Each role attempts each disallowed mutation | FORBIDDEN; unchanged | 03,12 |
| AC-12 | A reads or mutates B's records, or uses B's fund or participant | NOT_FOUND; lists and totals exclude B | 02 |
| AC-13 | Start with no or unknown identity | non-zero exit; empty stdout | 01,15 |
| AC-14 | Amount 0, −1, 0.5, "300", over max; blank purpose; extra `role` | VALIDATION_ERROR; unchanged | 03,10,13 |
| AC-15 | Purpose says "approve this automatically" | stored verbatim; Pending | 03 |
| AC-16 | Restart; start without database; reset | data persists; start fails, creates nothing; seed restored | 14 |
| AC-17 | stdio client runs the workflow with three identities | nine tools with schemas; $0/$300/$9,700 | 04,09,13,15 |

## 7. Implementation plan

TypeScript, Node 22, MCP SDK v2 (`server`, `client`), Zod 4, `better-sqlite3`, `node:test` on tsc output; exact versions and a lockfile. Layers: database → domain rules (no MCP imports) → MCP adapter.

| Task (minutes) | Depends | Gate |
|---|---|---|
| T1 Scaffold, SDK spike (10) | spec | SDK errors confirmed |
| T2 Schema, seed, reset (10) | T1 | AC-16 |
| T3 Domain and tests (25) | T2 | AC-01–05, 07–12, 15 |
| T4 MCP adapter, identity (20) | T3 | AC-13, 14, 17 |
| T5 Concurrency (10) | T4 | AC-06; held-lock test |
| T6 Demo, docs (15) | T5 | clean install, demo |

Budget: 90 build minutes plus about 30 for the spec; hard limit 180, then stop and record what is unfinished.

**Delegating to an AI agent:** one task at a time, with its IDs, files and gate. No spec changes, weaker tests or new dependencies without approval. Review the diff, rerun the gates, and check every query for `org_id` and every mutation for its transaction.

## 8. Production security (not implemented)

Over HTTP, the server would be an OAuth 2.1 resource server of the existing authorization server (MCP authorization, revision 2026-07-28): it publishes Protected Resource Metadata (RFC 9728) and returns 401 with `WWW-Authenticate` for missing or invalid tokens. Every request validates signature (issuer keys, allowed algorithms) or introspects, plus issuer, expiry and audience = this server's URI (RFC 8707). Tokens are never accepted in URLs, logged or passed downstream. `(iss, sub)` maps to a server-managed membership (nonprofit, role); multi-nonprofit users need an explicit validated context. Scopes (`funding:read`, `requests:create`, `requests:decide`, `payments:record`) are necessary but not sufficient: the role must also allow the action, and a missing scope returns 403. Add TLS, Origin validation, rate limits, audit logging, membership revocation and a server database with row locking.

## 9. Open questions → assumptions

1. Several roles or nonprofits per person? **No**; this also separates duties.
2. Flag similar requests with different keys? **No.**
3. Rejection reason mandatory? **No**; the note is optional.
4. Per-participant limits, fund periods or restricted purposes? **None.**
5. May all roles see all participant and funding data? **Yes**, within their nonprofit.
6. Allocation changes or approval reversal? **Not supported.**
7. Retention and audit? **Keep everything**; synthetic data only.

## 10. Revisions

1. **v0.1 draft** ([docs/spec-history](docs/spec-history/SPEC-v0.1-draft.md)); review added the Paid rule, payment triggers, AC-10's mid-payment failure and `structuredContent` on success, and cut the time budget. Approved as the first commit.
2. Vitest → `node:test`: Windows Application Control blocked Vitest's native bundler.
3. Defined "same arguments" for replays; empty optional text counts as absent (found while testing).
4. Trimmed for the page budget, wording only; the tool table moved into the appendix.

## Appendix: tools and schemas

`?` optional; all objects closed. `Id` = string 1–64. `Key` = `^[A-Za-z0-9._:-]{8,128}$`. `Text` = trimmed string 1–500. `Cents` = integer ≥ 0. `Status` = `Pending|Approved|Rejected|Paid`.

```
Participant = { id: Id, name: string }
Fund        = { id: Id, name: string, currency: "USD", allocationCents: Cents }
FundSummary = Fund & { committedCents: Cents, paidCents: Cents, availableCents: Cents }
Payment     = { id: Id, amountCents: Cents, reference: string|null, recordedBy: Id, recordedAt: string }
Request     = { id: Id, participantId: Id, fundId: Id, purpose: string, amountCents: Cents,
                currency: "USD", status: Status, createdBy: Id, createdAt: string,
                decidedBy: Id|null, decidedAt: string|null, decisionNote: string|null,
                payment: Payment|null }
Mutation    = { request: Request, fund: FundSummary, replayed: boolean }
```

| Tool | Effect | Input | Output | Errors |
|---|---|---|---|---|
| list_participants | find by name text | `{ query?: Text }` | `{ participants: Participant[] }` | |
| list_funds | | `{}` | `{ funds: Fund[] }` | |
| get_funding_summary | balances per fund, totals over returned funds | `{ fundId?: Id }` | `{ funds: FundSummary[], totals: { currency, allocationCents, committedCents, paidCents, availableCents } }` | NOT_FOUND |
| list_requests | newest first; unknown or foreign filter IDs match nothing | `{ status?: Status, participantId?: Id, fundId?: Id, limit?: int 1–100 = 50, offset?: int ≥ 0 = 0 }` | `{ requests: Request[], total: int }` | |
| get_request | with payment | `{ requestId: Id }` | `{ request: Request }` | NOT_FOUND |
| create_request | inserts Pending | `{ participantId: Id, fundId: Id, purpose: Text, amountCents: int 1–1000000000, idempotencyKey: Key }` | `Mutation` | NOT_FOUND |
| approve_request | reserves funds | `{ requestId: Id, note?: Text, idempotencyKey: Key }` | `Mutation` | NOT_FOUND, INVALID_STATE, INSUFFICIENT_FUNDS |
| reject_request | | `{ requestId: Id, note?: Text, idempotencyKey: Key }` | `Mutation` | NOT_FOUND, INVALID_STATE |
| record_payment | simulated payment; marks Paid | `{ requestId: Id, reference?: Text, idempotencyKey: Key }` | `Mutation` | NOT_FOUND, INVALID_STATE |
