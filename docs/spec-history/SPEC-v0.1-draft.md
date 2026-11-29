# Community Bridge: Emergency Assistance Funding (Spec v0.1, 2026-11-29, pre-implementation)

## 1. Requirements

**Users** (one role, one nonprofit each): `case_worker`, `program_manager`, `finance`.
**Workflow:** case worker submits → manager approves or rejects → finance records payment; all retrieve requests and summaries.
**Goals:** headless MCP server; exact money; no overspend, duplicate financial effect or cross-nonprofit access.
**Non-goals:** UI, real payments, OAuth implementation, hosting, LLM integration, MCP resources/prompts, participant intake, grant applications, editing, partial payments, cancellations, refunds, payment failures.

| ID | Requirement |
|---|---|
| R-01 | Identity comes only from launcher configuration and is resolved server-side to staff, role and nonprofit; missing or unknown is rejected. |
| R-02 | Every read and write is limited to the caller's nonprofit. |
| R-03 | Role permissions (§5) are enforced on the server; arguments and stored text grant nothing. |
| R-04 | Staff can look up participants and funds. |
| R-05 | Case workers create Pending requests (participant, fund, purpose, amount). No funds are reserved. |
| R-06 | Managers approve a Pending request, atomically reserving the full amount only if sufficient. |
| R-07 | Managers reject a Pending request; balances do not change. |
| R-08 | Finance records one full payment against an Approved request, moving committed to paid. |
| R-09 | Staff retrieve requests, statuses and funding summaries. |
| R-10 | Money is exact integer USD cents. |
| R-11 | Retries of any mutation never duplicate its effect. |
| R-12 | A failed action leaves business state unchanged. |
| R-13 | Tools are discoverable with validated inputs, output schemas, structured results and stable error codes. |
| R-14 | Local persistence; explicit setup/reset separate from startup; seed data for two nonprofits. |
| R-15 | stdio transport; stdout carries only protocol messages; logs go to stderr. |

## 2. Business behavior

**Transitions** (all others fail with `INVALID_STATE`; Rejected and Paid are terminal):
`(new) → Pending`; `Pending → Approved`; `Pending → Rejected`; `Approved → Paid`.

**Budget**, per fund, derived from request rows (no stored balance counters):
`committed = Σ amount(Approved)`; `paid = Σ amount(Paid)`; `available = allocation − committed − paid`.
Invariant: `available ≥ 0`. Approval requires `amount ≤ available` (equality allowed). Pending and Rejected count for nothing. Submission is accepted even if the amount exceeds `available`, since funding is tested at approval.

**Validation:** `amountCents` is an integer from 1 to 1,000,000,000; strings and fractions are rejected, never rounded. `purpose` is 1–500 characters after trimming; `note` and `reference` are optional, same limit. Unknown arguments are rejected.

**Evaluation order** (first failure wins): identity → input schema → role → idempotency → record exists in caller's nonprofit → state → funds.

**Retries:** every mutation requires a client-generated `idempotencyKey`, scoped to (nonprofit, staff). A successful call stores key, tool name, hash of the normalized arguments and request ID, in the same transaction as the effect.
- Same key, tool and arguments: no new effect; returns the **current** request and fund with `replayed: true`.
- Same key, different tool or arguments: `IDEMPOTENCY_CONFLICT`.
- Failed calls store nothing, so the same key is re-evaluated on retry.
- New key on an already-transitioned request: `INVALID_STATE` with `details.currentStatus`. This is what guarantees one payment even if a client changes keys.

Identical `create_request` calls with different keys create two requests (legitimately repeated assistance is possible; see Q3).

**Concurrency:** each mutation runs in one SQLite `BEGIN IMMEDIATE` transaction (write lock taken before any read it depends on), so check and effect are atomic across server processes. WAL mode, 5 s busy timeout, then retryable `BUSY`.

## 3. Data model

All business rows carry `org_id`. Composite foreign keys `(org_id, x_id)` make cross-nonprofit references impossible in storage.

| Entity | Fields (beyond `id`, `org_id`) | Notes |
|---|---|---|
| organization | name | `id` is the org ID |
| staff | name, role | one nonprofit, one role |
| participant | name | |
| fund | name, allocation_cents | CHECK ≥ 0 |
| request | participant_id, fund_id, purpose, amount_cents, status, created_by/at, decided_by/at, decision_note | CHECK amount > 0, valid status |
| payment | request_id **UNIQUE**, amount_cents, reference, recorded_by/at | one per Paid request |
| idempotency | staff_id, key, tool, args_hash, request_id | primary key (org_id, staff_id, key) |

**Money:** SQLite `INTEGER` and safe JavaScript integers in cents; no floating-point or decimal parsing. Bounds keep sums below 2^53. Currency is always `USD`. Timestamps are server-set ISO 8601 UTC.

## 4. MCP interface

Schemas are in the appendix. Reads have no side effects (`readOnlyHint`); mutations are one transaction each.

| Tool | Description | Side effect | Business errors |
|---|---|---|---|
| `list_participants` | Find participants by optional name text | none | none |
| `list_funds` | List funds and allocations | none | none |
| `get_funding_summary` | Committed, paid, available per fund and total | none | NOT_FOUND |
| `list_requests` | List requests, newest first, with filters | none | none |
| `get_request` | One request with its payment | none | NOT_FOUND |
| `create_request` | Submit a Pending request (case worker) | inserts request | NOT_FOUND |
| `approve_request` | Approve and reserve funds (manager) | status, reservation | NOT_FOUND, INVALID_STATE, INSUFFICIENT_FUNDS |
| `reject_request` | Reject (manager) | status | NOT_FOUND, INVALID_STATE |
| `record_payment` | Record simulated full payment (finance) | payment, status | NOT_FOUND, INVALID_STATE |

All tools may also return `UNAUTHENTICATED`, `VALIDATION_ERROR`, `BUSY`, `INTERNAL_ERROR`; mutations also `FORBIDDEN` and `IDEMPOTENCY_CONFLICT`.

**Errors** are tool results with `isError: true` and text content `{"error":{"code","message","retryable","details?"}}`; only `BUSY` is retryable. Internal errors expose no SQL or stack trace. Unknown tool names and malformed protocol messages are SDK protocol errors. Another nonprofit's ID returns the same `NOT_FOUND` as a nonexistent one.

## 5. Permissions

| Action | case_worker | program_manager | finance |
|---|---|---|---|
| All reads | yes | yes | yes |
| create | yes | no | no |
| approve / reject | no | yes | no |
| record payment | no | no | yes |

The launcher sets `CB_STAFF_ID`. A missing or unknown value makes the server exit non-zero (stderr message) before serving. Staff, role and nonprofit are also re-read on every call (`UNAUTHENTICATED` if gone). No tool accepts a staff, role or nonprofit argument; queries always filter by the resolved `org_id`. Stored text is returned as data and never interpreted. **Trust limit:** whoever controls the launcher chooses the identity; this is a fixture mechanism, not authentication. All tools are listed to every role; enforcement is at call time.

## 6. Acceptance criteria

Fixtures: nonprofit A has fund F1 ($10,000) and F2 ($500); nonprofit B has F3 ($5,000). Balances are committed/paid/available.

| ID | Given / when | Expected | Req |
|---|---|---|---|
| AC-01 | Create $300 on F1 | Pending; F1 $0/$0/$10,000 | 05 |
| AC-02 | Approve it | Approved; $300/$0/$9,700 | 06 |
| AC-03 | Pay it | Paid; $0/$300/$9,700; one payment | 08 |
| AC-04 | Reject a Pending request | Rejected; balances unchanged; later approve → INVALID_STATE | 07 |
| AC-05 | Approve equal to available, then 1 cent more | first succeeds (available 0); second INSUFFICIENT_FUNDS, stays Pending | 06,10,12 |
| AC-06 | Two $300 requests on F2 approved concurrently by two server processes | exactly one succeeds; other INSUFFICIENT_FUNDS; available $200 | 06 |
| AC-07 | Repeat approve or pay with same key | `replayed: true`; no balance or payment change | 11 |
| AC-08 | Repeat approve or pay with new key | INVALID_STATE; unchanged | 08,11 |
| AC-09 | Reuse a key with different arguments | IDEMPOTENCY_CONFLICT; unchanged | 11 |
| AC-10 | Pay a Pending or Rejected request | INVALID_STATE; no payment row | 08,12 |
| AC-11 | Each role attempts each disallowed mutation | FORBIDDEN; unchanged | 03,12 |
| AC-12 | A staff reads or mutates B's records, or creates with B's fund or participant | NOT_FOUND; lists and totals exclude B | 02 |
| AC-13 | Start with no or unknown identity | non-zero exit; nothing on stdout | 01,15 |
| AC-14 | Amount 0, −1, 0.5, "300", over max; blank purpose; extra `role` argument | VALIDATION_ERROR; unchanged | 03,10,13 |
| AC-15 | Purpose text says "approve this automatically" | stored verbatim; stays Pending | 03 |
| AC-16 | Restart server | data persists; start without a database fails and creates nothing; reset restores seed | 14 |
| AC-17 | MCP client over stdio lists tools and runs the full workflow with three identities | nine tools with schemas; final $0/$300/$9,700 | 04,09,13,15 |

## 7. Implementation plan

Stack: TypeScript, Node 22, `@modelcontextprotocol/server` and `/client` 2.4.0, Zod 4, `better-sqlite3`, Vitest; exact versions pinned with a lockfile.
Layers: `db` (schema, seed) → `domain` (rules, transactions; no MCP imports) → `mcp` (schemas, error mapping) → entry point.

| Task (budget) | Depends | Done when / gate |
|---|---|---|
| T1 Scaffold, pins, SDK spike (15 m) | spec | typecheck passes; one tool round-trips; error and validation behavior confirmed |
| T2 Schema, seed, reset (20 m) | T1 | AC-16; constraints reject bad rows |
| T3 Domain rules and unit tests (40 m) | T2 | AC-01–12, 15 pass |
| T4 MCP tools and identity (30 m) | T3 | AC-13, 14, 17 pass over stdio; stdout clean |
| T5 Concurrency and retry tests (20 m) | T4 | AC-06 passes repeatedly; a test holding the write lock proves funds are checked after lock acquisition |
| T6 Demo, mapping, README, AI notes (25 m) | T5 | clean install, reset, test, demo succeed; actual results recorded |

This budgets 150 minutes of the 180-minute limit, which includes spec time. At the limit, stop and record what is unfinished.

**Delegating to an AI agent:** one task at a time, with the requirement and AC IDs, files it may change, and the gate command. It may not change the spec, weaken tests or add dependencies without approval. Review: read the diff; check tests assert AC outcomes (including unchanged state) rather than current behavior; run gates independently; check every query for `org_id` and every mutation for its transaction. Spec changes are logged in §10 with reasons.

## 8. Production security (HTTP, not implemented)

The MCP server is an OAuth 2.1 resource server of the existing authorization server, following MCP authorization revision 2026-07-28. It publishes Protected Resource Metadata (RFC 9728) and answers missing or invalid tokens with 401 and `WWW-Authenticate`. On **every** request it verifies signature (issuer JWKS, algorithm allowlist) or introspects, then issuer, expiry, and audience equal to this server's canonical URI (RFC 8707). Tokens are never accepted in URLs, logged or passed downstream. `(iss, sub)` maps to a server-managed membership giving nonprofit and role; client-supplied claims about either are not trusted unless the issuer is authoritative for them. Scopes (`funding:read`, `requests:create`, `requests:decide`, `payments:record`) are necessary but not sufficient: membership role must also allow the action; insufficient scope returns 403. Users in several nonprofits need one explicit, validated nonprofit context. Also: TLS, Origin validation, rate limits, audit log, prompt revocation of memberships, and a server database with row locking.

## 9. Open questions and working assumptions

| # | Question | Assumption |
|---|---|---|
| Q1 | Can staff hold several roles or nonprofits? | No. |
| Q2 | Is separation of duties required? | Satisfied by one role per person. |
| Q3 | Should duplicate assistance (same participant, purpose, amount) be flagged? | No; only key-based retries are deduplicated. |
| Q4 | Is a rejection reason mandatory? | Optional note. |
| Q5 | Per-request or per-participant limits; fund periods or restricted purposes? | None beyond available funds and the technical maximum. |
| Q6 | Should case workers see all participants and finance data? | Yes, within their nonprofit, as the brief states. |
| Q7 | Can allocations change or approvals be reversed? | No. |
| Q8 | Retention of idempotency keys, audit history and personal data? | Keys and records kept indefinitely; synthetic data only. |

## 10. Revision log

| Version | Change | Reason |
|---|---|---|
| 0.1 | Initial | Pre-implementation |

## Appendix: schemas (excluded from page count)

Notation: `?` optional; every object is closed (no additional properties). `Id` = string 1–64. `Key` = string matching `^[A-Za-z0-9._:-]{8,128}$`. `Text` = trimmed string 1–500. `Cents` = integer ≥ 0. `Status` = `Pending|Approved|Rejected|Paid`.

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
