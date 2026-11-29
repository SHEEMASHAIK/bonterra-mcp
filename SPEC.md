# Community Bridge: Emergency Assistance Funding (Spec v0.1, 2026-11-29, pre-implementation)

## 1. Requirements

**Users** (one role, one nonprofit each): `case_worker`, `program_manager`, `finance`.
**Workflow:** submit → approve or reject → pay; all staff retrieve requests and summaries.
**Goals:** headless MCP server with exact money, no overspend, no duplicate financial effect, no unauthorized access.
**Non-goals:** UI, real payments, OAuth implementation, hosting, LLM integration, MCP resources/prompts, intake, grant applications, editing, partial payments, cancellations, refunds, payment failures.

| ID | Requirement |
|---|---|
| R-01 | Identity comes only from launcher configuration, resolved server-side; missing or unknown is rejected. |
| R-02 | Every read and write is limited to the caller's nonprofit. |
| R-03 | Role permissions are server-enforced; arguments and stored text grant nothing. |
| R-04 | Staff look up participants and funds. |
| R-05 | Case workers create Pending requests; no funds are reserved. |
| R-06 | Managers approve Pending requests, atomically reserving the full amount only if sufficient. |
| R-07 | Managers reject Pending requests; balances are unchanged. |
| R-08 | Finance records one full payment against an Approved request. |
| R-09 | Staff retrieve requests, statuses and funding summaries. |
| R-10 | Money is exact integer USD cents. |
| R-11 | Retrying a mutation never duplicates its effect. |
| R-12 | A failed action leaves business state unchanged. |
| R-13 | Tools are discoverable, validated, with output schemas, structured results and stable error codes. |
| R-14 | Local persistence; setup/reset separate from startup; seed data for two nonprofits. |
| R-15 | stdio transport; stdout carries only protocol messages; logs use stderr. |

## 2. Business behavior

**Transitions:** new → `Pending`; `Pending → Approved | Rejected`; `Approved → Paid`. All others fail with `INVALID_STATE`.

**Budget** per fund, derived from requests (no stored balances): `committed = Σ Approved`; `paid = Σ Paid`; `available = allocation − committed − paid ≥ 0`. Approval requires `amount ≤ available`. A request may be submitted for more than is available.

**Payment rule:** a request is Paid if and only if it has exactly one payment, for the full request amount. The payment insert and status change commit together or not at all.

**Validation:** `amountCents` is an integer from 1 to 1,000,000,000, never rounded or parsed from a string. `purpose`, `note` and `reference` are 1–500 characters after trimming; the last two are optional, and if empty after trimming are treated as absent. Unknown arguments are rejected.

**Order** (first failure wins): identity → input → role → idempotency → record exists in caller's nonprofit → state → funds.

**Retries:** every mutation requires an `idempotencyKey`, scoped to (nonprofit, staff). Success stores key, tool, argument hash and request ID in the same transaction as the effect.
- Same key, tool and normalized arguments (trimmed; an empty optional field equals an absent one): no new effect; returns the **current** request and fund with `replayed: true`.
- Same key, anything different, including an optional field present in one call and absent in the other: `IDEMPOTENCY_CONFLICT`.
- Failures store nothing, so the key is re-evaluated.
- New key on an already-transitioned request: `INVALID_STATE` with `details.currentStatus`.
- `create_request` with different keys creates separate requests.

**Concurrency:** each mutation is one SQLite `BEGIN IMMEDIATE` transaction (write lock before any dependent read), so check and effect are atomic across server processes. WAL mode; after a 5 s lock wait, retryable `BUSY`.

## 3. Data model

Business rows carry `org_id`; composite foreign keys `(org_id, x_id)` block cross-nonprofit references in storage.

| Entity | Fields (besides `id`, `org_id`) | Constraints |
|---|---|---|
| organization | name | |
| staff | name, role | one nonprofit, one role |
| participant | name | |
| fund | name, allocation_cents | ≥ 0 |
| request | participant_id, fund_id, purpose, amount_cents, status, created_by/at, decided_by/at, decision_note | amount > 0; valid status |
| payment | request_id, amount_cents, reference, recorded_by/at | request_id **unique**; triggers require an Approved request and equal amount, and block Paid without a payment |
| idempotency | staff_id, key, tool, args_hash, request_id | unique (org_id, staff_id, key) |

**Money:** SQLite `INTEGER` and safe JavaScript integers in cents; no floating point. Currency is always USD. Timestamps are server-set ISO 8601 UTC.

## 4. MCP interface

Schemas are in the appendix. Reads have no side effects; each mutation is one transaction.

| Tool | Description and side effect | Business errors |
|---|---|---|
| `list_participants` | Find participants by name text | none |
| `list_funds` | List funds | none |
| `get_funding_summary` | Balances per fund and total | NOT_FOUND |
| `list_requests` | List requests, newest first, filtered | none |
| `get_request` | One request with payment | NOT_FOUND |
| `create_request` | Inserts a Pending request | NOT_FOUND |
| `approve_request` | Approves; reserves funds | NOT_FOUND, INVALID_STATE, INSUFFICIENT_FUNDS |
| `reject_request` | Rejects | NOT_FOUND, INVALID_STATE |
| `record_payment` | Records simulated payment; marks Paid | NOT_FOUND, INVALID_STATE |

Any tool may return `UNAUTHENTICATED`, `VALIDATION_ERROR`, `BUSY` or `INTERNAL_ERROR`; mutations also `FORBIDDEN` and `IDEMPOTENCY_CONFLICT`.

**Success:** `structuredContent` matching the output schema, plus the same JSON as text.
**Errors:** `isError: true` with text `{"error":{"code","message","retryable","details?"}}`; only `BUSY` is retryable; no SQL or stack traces. Unknown tools and malformed messages are SDK protocol errors. Another nonprofit's ID gives the same `NOT_FOUND` as a nonexistent one.

## 5. Permissions

All three roles may read. Only `case_worker` creates; only `program_manager` approves or rejects; only `finance` records payments.

The launcher sets `CB_STAFF_ID`. If missing or unknown, the server exits non-zero before serving. Identity is re-read on every call (`UNAUTHENTICATED` if gone). No tool accepts staff, role or nonprofit arguments; queries filter by the resolved `org_id`. All tools are listed to every role and enforced at call time. **Trust limit:** whoever controls the launcher chooses the identity; this is not authentication.

## 6. Acceptance criteria

Nonprofit A: fund F1 $10,000, F2 $500. Nonprofit B: F3 $5,000. Balances are committed/paid/available.

| ID | Given / when | Expected | Req |
|---|---|---|---|
| AC-01 | Create $300 on F1 | Pending; $0/$0/$10,000 | 05 |
| AC-02 | Approve it | $300/$0/$9,700 | 06 |
| AC-03 | Pay it | $0/$300/$9,700; one payment | 08 |
| AC-04 | Reject a Pending request, then approve | balances unchanged; INVALID_STATE | 07 |
| AC-05 | Approve exactly the available amount, then 1 cent more | available 0; INSUFFICIENT_FUNDS, stays Pending | 06,10,12 |
| AC-06 | Two $300 requests on F2 approved concurrently by two processes | one succeeds, one INSUFFICIENT_FUNDS; available $200 | 06 |
| AC-07 | Repeat a mutation with the same key | `replayed: true`; no new effect | 11 |
| AC-08 | Repeat approve or pay with a new key | INVALID_STATE; unchanged | 08,11 |
| AC-09 | Reuse a key with different arguments | IDEMPOTENCY_CONFLICT | 11 |
| AC-10 | Pay a Pending or Rejected request; or fail mid-payment | no payment row; status unchanged | 08,12 |
| AC-11 | Each role attempts each disallowed mutation | FORBIDDEN; unchanged | 03,12 |
| AC-12 | A reads or mutates B's records, or uses B's fund or participant | NOT_FOUND; lists and totals exclude B | 02 |
| AC-13 | Start with no or unknown identity | non-zero exit; empty stdout | 01,15 |
| AC-14 | Amount 0, −1, 0.5, "300", over max; blank purpose; extra `role` | VALIDATION_ERROR; unchanged | 03,10,13 |
| AC-15 | Purpose says "approve this automatically" | stored verbatim; Pending | 03 |
| AC-16 | Restart; start without database; reset | data persists; start fails, creates nothing; seed restored | 14 |
| AC-17 | stdio client runs the workflow with three identities | nine tools with schemas; $0/$300/$9,700 | 04,09,13,15 |

## 7. Implementation plan

TypeScript, Node 22, MCP SDK v2 (`server`, `client`), Zod 4, `better-sqlite3`, Node's built-in test runner (`node:test`, on tsc output); exact versions and lockfile. Layers: database → domain rules (no MCP imports) → MCP adapter.

| Task (minutes) | Depends | Done when |
|---|---|---|
| T1 Scaffold, SDK spike (10) | spec | typecheck; one tool round-trips; error behavior confirmed |
| T2 Schema, seed, reset (10) | T1 | AC-16 |
| T3 Domain and tests (25) | T2 | AC-01–05, 07–12, 15 pass |
| T4 MCP adapter, identity (20) | T3 | AC-13, 14, 17 pass |
| T5 Concurrency (10) | T4 | AC-06 repeats cleanly; held-lock test shows funds checked after locking |
| T6 Demo, docs, clean-install check (15) | T5 | install, reset, test, demo succeed; actual results recorded |

Build target 90 minutes plus about 30 for specification; hard limit 180 total. Then stop and record what is unfinished.

**Delegating to an AI agent:** one task at a time with requirement and AC IDs, allowed files and gate command; no spec changes, weakened tests or new dependencies without approval. Review the diff, check tests assert outcomes and unchanged state, rerun gates independently, and check every query for `org_id` and every mutation for its transaction.

## 8. Production security (not implemented)

An HTTP server would be an OAuth 2.1 resource server of the existing authorization server (MCP authorization, revision 2026-07-28): publish Protected Resource Metadata (RFC 9728); return 401 with `WWW-Authenticate` for missing or invalid tokens. On every request validate signature (issuer keys, allowed algorithms) or introspect, plus issuer, expiry and audience equal to this server's URI (RFC 8707). Never accept tokens in URLs, log them or pass them downstream. Map `(iss, sub)` to a server-managed membership giving nonprofit and role; multi-nonprofit users need an explicit validated context. Scopes (`funding:read`, `requests:create`, `requests:decide`, `payments:record`) are necessary but not sufficient: the role must also allow the action; insufficient scope returns 403. Add TLS, Origin validation, rate limits, audit logging, membership revocation and a server database with row locking.

## 9. Open questions → assumptions

1. Multiple roles or nonprofits per person? **No**, which also separates duties.
2. Flag similar requests with different keys? **No.**
3. Rejection reason mandatory? **No**, optional note.
4. Per-participant limits, fund periods or restricted purposes? **None.**
5. May all roles see all participant and funding data? **Yes**, within their nonprofit.
6. Allocation changes or approval reversal? **Not supported.**
7. Retention and audit requirements? **Keep everything**; synthetic data only.

## 10. Revision log

| Version | Change | Reason |
|---|---|---|
| 0.1 | Initial, including pre-implementation review edits (payment rule, success results, time budget, trim) | Reviewed before coding |

## Appendix: schemas (excluded from page count)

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

| Tool | Input | Output |
|---|---|---|
| list_participants | `{ query?: Text }` | `{ participants: Participant[] }` |
| list_funds | `{}` | `{ funds: Fund[] }` |
| get_funding_summary | `{ fundId?: Id }` | `{ funds: FundSummary[], totals: { currency, allocationCents, committedCents, paidCents, availableCents } }` (totals cover returned funds) |
| list_requests | `{ status?: Status, participantId?: Id, fundId?: Id, limit?: int 1–100 = 50, offset?: int ≥ 0 = 0 }` | `{ requests: Request[], total: int }` (unknown or foreign filter IDs match nothing) |
| get_request | `{ requestId: Id }` | `{ request: Request }` |
| create_request | `{ participantId: Id, fundId: Id, purpose: Text, amountCents: int 1–1000000000, idempotencyKey: Key }` | `Mutation` |
| approve_request | `{ requestId: Id, note?: Text, idempotencyKey: Key }` | `Mutation` |
| reject_request | `{ requestId: Id, note?: Text, idempotencyKey: Key }` | `Mutation` |
| record_payment | `{ requestId: Id, reference?: Text, idempotencyKey: Key }` | `Mutation` |

## Revision history

1. **v0.1 draft** ([docs/spec-history/SPEC-v0.1-draft.md](docs/spec-history/SPEC-v0.1-draft.md)): first full draft, about 2,300 words.
2. **Pre-implementation review changes:**
   - Added the **Payment rule**: Paid if and only if exactly one full-amount payment, committed together with the status change. The payment row now has triggers requiring an Approved request and an equal amount, and blocking Paid without a payment.
   - AC-10 also covers a failure forced mid-payment; AC-16 spells out restart, start without a database, and reset.
   - Added the **Success** rule: `structuredContent` that matches the output schema, plus the same JSON as text.
   - Time budget cut from 150 to 90 build minutes plus about 30 for the spec, still within the 180 limit.
   - Trimmed to about 2,000 words: the permission table became prose, the open-questions table became a list, and wording was tightened. Behavior was otherwise unchanged.
3. **Approved** as SPEC.md, which was the repository's first commit.
4. **Implementation change (approved):** the test runner changed from Vitest to `node:test`. Windows Application Control on the author's machine blocks Vitest's unsigned native bundler binary, so Vitest could not start. `node:test` needs no extra dependency.
5. **Clarification (approved):** made the "same arguments" rule explicit. Arguments are compared after trimming; an optional `note` or `reference` that is empty after trimming counts as absent; any other difference under the same key is `IDEMPOTENCY_CONFLICT`. This came from an ambiguity found while writing the domain tests.
