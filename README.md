# Community Bridge funding MCP server

A stdio MCP server for submitting, deciding and paying assistance requests against fund allocations. Spec: [SPEC.md](SPEC.md) ([first draft](docs/spec-history/SPEC-v0.1-draft.md)); traceability: [docs/TRACEABILITY.md](docs/TRACEABILITY.md).

**Prerequisites:** Node ≥22 and npm.

## Commands (all platforms)

```
npm ci          # install pinned dependencies
npm test        # build, then node --test
npm run reset   # (re)create data/community-bridge.db with seed data
npm run demo    # client demo on a fresh data/demo.db
npm start       # serve; needs CB_STAFF_ID
```

Env syntax differs: `CB_STAFF_ID=a-manager npm start` vs PowerShell `$env:CB_STAFF_ID='a-manager'; npm start`.

## MCP client registration

After `npm run build` and `npm run reset`, add one entry per identity (absolute paths; launch `node` directly, since npm prints a banner to stdout):

```json
{ "mcpServers": { "cb-manager": {
  "command": "node",
  "args": ["/path/to/Bonterra/dist/src/index.js"],
  "env": { "CB_STAFF_ID": "a-manager", "CB_DB_PATH": "/path/to/Bonterra/data/community-bridge.db" } } } }
```

Identities: `a-case-worker`, `a-manager`, `a-finance`; nonprofit B uses `b-`.

## Design decisions

- **Idempotency key on every mutation:** retries replay instead of repeating.
- **Balances derived from request rows:** there are no counters to drift.
- **`BEGIN IMMEDIATE` per mutation:** locks before funds are read, across processes.
- **Storage triggers:** they enforce the Paid rule and transitions.
- **Identity checked at startup and on every call.**
- **`node:test`:** Vitest's native binary was blocked (SPEC §10).

## Assumptions

1. Text is stored trimmed; AC-15's "verbatim" means never acted on.
2. Error details: `INSUFFICIENT_FUNDS {fundId, availableCents, amountCents}`, `NOT_FOUND {resource, id}`, `INVALID_STATE {currentStatus}`.
3. `FORBIDDEN` precedes `NOT_FOUND`, so role errors reveal nothing.
4. Arguments are compared after trimming; an empty optional field equals an absent one.
5. Database path: `CB_DB_PATH` (default `data/community-bridge.db`). Participants sort by name.
6. The SDK rejects invalid input as plain text, so tools publish their real schema via a pass-through Standard Schema and validate after identity.
7. better-sqlite3's install script is denied; it ships prebuilt binaries.

## Limitations

- Tested only on Windows 11, Node 26.13.0 and 22.23.5 (via `npx node@22`); all tests pass. macOS and Linux are untested.
- Lock waits over 5 s return retryable `BUSY`; retry with the same key.
- The launcher chooses the identity, which is not authentication (SPEC §8).
- Search is case-insensitive for ASCII only. The database needs a local disk (WAL).

**Next:** macOS/Linux CI, then HTTP with OAuth (SPEC §8).

History: the approved spec is the first commit, each plan step (SPEC §7) is one commit, spec revisions are separate `docs(spec)` commits, and small `docs`/`chore` commits sit between them.

Documentation runs to about 5 pages because the acceptance criteria and security section are kept in full.

**Time spent:** 2 h 20 min
