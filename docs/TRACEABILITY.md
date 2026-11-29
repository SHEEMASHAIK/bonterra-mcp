# Requirement → implementation → tests

Test names carry their AC and R IDs (`npm test` prints them). Files are under `src/` and `test/`.

| Req | Implementation | Tests |
|---|---|---|
| R-01 | `index.ts` (startup refusal), `mcp/server.ts` `handleCall` (per-call recheck), `domain/records.ts` `resolveStaff` | mcp: AC-13, R-01 recheck; domain: R-01 |
| R-02 | `org_id` filter in `domain/records.ts`, `reads.ts`; composite FKs in `db/schema.ts` | domain: AC-12 ×3; db: R-02 |
| R-03 | `domain/mutations.ts` `requireRole`; closed input schemas | domain: AC-11, AC-15; mcp: AC-14, R-03 error codes |
| R-04 | `domain/reads.ts` `listParticipants`, `listFunds` | domain: R-04; mcp: AC-17 |
| R-05 | `mutations.ts` `createRequest` | domain: AC-01 |
| R-06 | `mutations.ts` `approveRequest`, `domain/tx.ts` `writeTx` | domain: AC-02, AC-05, R-06 paid stays counted; concurrency: AC-06 ×2 |
| R-07 | `mutations.ts` `rejectRequest` | domain: AC-04 |
| R-08 | `mutations.ts` `recordPayment`; payment triggers in `schema.ts` | domain: AC-03, AC-08, AC-10 ×2; db: R-08; concurrency: R-08 ×2 |
| R-09 | `domain/reads.ts` | domain: R-09 ×2; mcp: AC-17 |
| R-10 | `CHECK` bounds in `schema.ts`; `z.int()` in `mcp/schemas.ts` | db: R-10; domain: AC-05; mcp: AC-14 |
| R-11 | `mutations.ts` `mutate`, `argsHash` | domain: AC-07 ×3, AC-08, AC-09, R-11 ×2; mcp: R-11; concurrency: BUSY retry |
| R-12 | one transaction per mutation (`tx.ts`); storage triggers | domain: AC-05, AC-10, AC-11, R-11 failed call; db: R-12; concurrency: R-08 held lock |
| R-13 | `mcp/server.ts`, `mcp/schemas.ts` | mcp: AC-17 ×2, AC-14, R-13 error codes, unknown tool, leak; concurrency: BUSY |
| R-14 | `db/open.ts`, `db/seed.ts`, `cli/reset.ts` | db: R-14, AC-16 ×3; mcp: AC-16 |
| R-15 | `index.ts`, `log.ts` (stderr only) | mcp: AC-13, AC-17, R-13 R-15 leak test |
