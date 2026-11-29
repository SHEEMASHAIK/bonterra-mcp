# CLAUDE.md: Bonterra take-home, MCP server

This is an engineering take-home for Bonterra, built spec-first. Deliverables: the approved spec (done), a working MCP server in TypeScript, automated tests, a README (setup and run, assumptions, limitations, design decisions) and an AI-usage summary. Every decision must be defensible, so give a one-line reason for any choice that isn't obvious.

## Sources of truth
1. **`SPEC.md`** is the approved spec: requirements, acceptance examples, tool and output schemas, error codes. Follow it exactly. Use its names for tools, fields and error codes word for word.
2. **`_brief/`** holds the original brief. It is git-ignored, so never commit it. Use it for the submission requirements, not for design.
3. **This file** holds the working rules, decisions, status and plan.

If SPEC.md is ambiguous, take the simplest reading that fits the decisions below. Say so in the commit message and note it for the README's assumptions. If the code needs to *change* what SPEC.md says, stop and ask. An approved spec edit gets its own commit, with the reason.

## Ground rules
- **Scope:** build only what SPEC.md describes: its nine tools and nothing extra. Clear structure, tests and docs matter more than features.
- **Git:** SPEC.md is the first commit. Make one commit per plan step, with tests green before each one. Never rewrite history, force-push or `reset --hard` without asking. Don't push.
- **Tests:** every acceptance example has at least one test, with the requirement number in the test name. A test that guards a protection (write lock, idempotency, payment atomicity) only counts after you've seen it fail, for the right reason, with that protection removed. Restore the protection afterwards and never commit the broken version.
- **SDK:** check behaviour against the installed package, using its types, its README or a throwaway script. Your training data may predate SDK v2.
- **Cross-platform:** the author works on Windows, and reviewers may use macOS or Linux. On Windows, npm scripts run in cmd.exe. So avoid `rm -rf`, `VAR=value cmd` and shell globs, and use small Node scripts instead. Spawn child servers with `process.execPath`, build paths with `path.join`, and keep LF line endings (`.gitattributes`).
- **Dependencies:** add only what SPEC.md needs, pin exact versions and commit the lockfile.
- **Reporting:** at each stop, report in 10 lines or fewer: what changed, test results, assumptions made and anything unfinished.

## Commands
Node ≥ 22 (developed on 26.13.0, npm 11.20.0). All scripts are plain `tsc`/`vitest`/`node`, so they run unchanged in cmd.exe, PowerShell and POSIX shells.
- Install: `npm ci`
- Typecheck: `npm run typecheck`
- Build: `npm run build` (cleans, then tsc compiles `src/` and `test/` to `dist/`)
- Test: `npm test` (builds, then `node --test` on `dist/test/**/*.test.js`; Vitest was dropped because Windows Application Control blocks its native binary)
- Reset/seed: `npm run reset` (DB at `CB_DB_PATH`, default `data/community-bridge.db`)
- Start: `npm start` (needs `npm run build` and `CB_STAFF_ID`)
- Demo: `npm run demo` (real MCP client over stdio; resets its own `data/demo.db`, override with `CB_DEMO_DB_PATH`; exits non-zero if any expected result differs)
- Node 22 check: `npx -y node@22 node_modules/typescript/bin/tsc -p tsconfig.json`, then `npx -y node@22 --test "dist/test/**/*.test.js"` (47/47 on 22.23.5)
- `allowScripts` denies better-sqlite3's inferred `node-gyp rebuild`; it ships prebuilt binaries for win/mac/linux in `prebuilds/`.

SDK v2.4.0 facts, checked with a throwaway spike that has since been deleted:
- Handler returns `{ isError: true, content }` → passed through unchanged; `structuredContent` not required on errors even with an `outputSchema`.
- Handler **throws** → SDK returns `isError: true` with the raw `error.message` as text (leaks internals). So every handler must catch and map to `INTERNAL_ERROR`.
- Input failing the schema → SDK returns `isError: true`, plain text `Input validation error: …`, **before** the handler runs. To get the spec's `VALIDATION_ERROR` envelope and the identity → input order, register a pass-through Standard Schema (the real Zod schema's `jsonSchema`, with `validate` accepting anything), then `safeParse` in the handler. The advertised JSON Schema is unchanged.
- Output not matching `outputSchema` → SDK returns `isError: true` "Output validation error".
- Unknown tool → JSON-RPC `ProtocolError` -32602.
- Success: `{ content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out }`.

## Decisions
These are approved, and SPEC.md has the details. Don't reopen them without asking.

| Area | Decision | Alternative not taken |
|---|---|---|
| Retries | Every change requires an idempotency key. The same key replays with no new effect. A new key on an already-changed request gets `INVALID_STATE`. | Rely on request state alone for approve, reject and pay |
| Balances | Calculated from request rows | Stored counters, which read faster but can drift |
| Money at the interface | Integer cents (`30000` = $300.00) | Decimal strings (`"300.00"`) |
| Concurrency | SQLite takes the write lock *before* checking funds, which works across separate server processes | An in-process lock, which doesn't protect two processes |
| Identity | The server won't start with a missing or unknown identity, and rechecks it on every call | Reject only at call time |
| Rejection reason | Optional | Mandatory |
| Duplicate requests | Two identical requests with different keys are both accepted | Flag or block them |

These were also fixed at approval:
- **Payment rule:** a request is Paid if and only if it has exactly one payment, for the full request amount. The payment insert and the status change commit together or not at all. Tests check this after every payment scenario. That includes a failure forced midway, which must leave no payment and the request still Approved. The unique constraint only prevents a second payment. The transaction and the tests cover the rest.
- **Success results:** successful calls return `structuredContent` that matches the tool's output schema, plus the same JSON as text.
- **SDK:** MCP TypeScript SDK v2, `@modelcontextprotocol/server` (2.4.0 when the spec was written). Its error handling and input validation were not verified when the spec was written. Checking them is the first build task.

## Status
- **Complete:** spec (with revisions in SPEC §10) and all six plan steps are done. 47 tests pass on Node 26.13.0 and 22.23.5 (Windows 11), and a clean clone passes `npm ci`, build, test, reset, demo and start. Docs total about 2,500 words plus a 280-word traceability table: over the three-page target.
- **Author to do:** fill in README "Time spent" and the AI_USAGE corrections placeholder, then create the private repo and push (no remote configured).

## Plan
1. Scaffold and SDK check
2. Database, seed and reset
3. Business rules and unit tests
4. MCP tools and identity
5. Concurrency and retry tests, including fail-without-protection checks
6. Demo and docs

Priorities: correctness and tests first, then docs, then demo polish. List anything unfinished under the README's limitations.

## Docs budget
All documentation together (SPEC.md, README.md and AI_USAGE.md) should fit in about three pages. If the brief asks for different file names, use those. The README links to SPEC.md rather than repeating it. Cut words to fit.

## README assumptions (accepted by the author)
1. Text inputs are stored trimmed. AC-15's "verbatim" means the content is never acted on.
2. Error details: `INSUFFICIENT_FUNDS` gives `{fundId, availableCents, amountCents}`, `NOT_FOUND` gives `{resource, id}`, `INVALID_STATE` gives `{currentStatus}`.
3. `FORBIDDEN` comes before `NOT_FOUND`, so a role error reveals nothing about whether a record exists.
4. "Same arguments": compared after trimming, and an empty optional field equals an absent one (SPEC §10, item 3).
5. The database path is `CB_DB_PATH`, defaulting to `data/community-bridge.db`. Participants are listed by name.
6. The input-validation wrapper (step 4): the SDK validates input before the handler and returns plain text. Each tool therefore publishes its real JSON Schema through a pass-through Standard Schema, and the handler validates with Zod after checking identity. This gives the spec's `VALIDATION_ERROR` envelope and its identity → input order, using only the public API.
7. Tested on Node 26.13.0 only; `engines` says >=22. better-sqlite3 ships prebuilt binaries for win32-x64/arm64, linux-x64/arm64 (glibc and musl) and darwin-x64/arm64, so its install script is denied. Only win32-x64 was run.

## AI-usage evidence so far (raw material for AI_USAGE.md)
1. **Stale sources caught.** Web results described MCP TS SDK v2 as pre-release, but the npm registry showed `@modelcontextprotocol/server` 2.4.0. The spec followed the registry. Checking the SDK's error and validation behaviour became the first build task, so it was not left as an assumption.
2. **Review weighed, not rubber-stamped.** A second review of the spec raised five points. Two were accepted: the Paid rule above, and structuredContent on success. One was not adopted as proposed: cutting the build to 130 min, because the plan already fit inside 180 min including spec time. Two needed no change.
3. **Conflicting guidance resolved.** The email estimated about 2 hours, while the brief sets a limit of 3 hours of active work. The plan aimed for 2 hours and treated 3 as the limit.
4. **Kept within the page budget.** The first spec draft was trimmed from about 2,020 to about 1,700 words, excluding the appendix, before the commit. Claude Code measured this and flagged that the earlier figure here ("toward 1,300") was wrong.
5. **Spec and build in separate tools.** The spec was written and reviewed with Claude on claude.ai. The build happens in Claude Code, with the approved spec and this file as the contract.
6. **Blocked tool found and replaced.** Vitest wouldn't start: Windows Application Control blocked rolldown's unsigned native binding. The WASM fallback needed `--force --cpu=wasm32`. A throwaway probe showed `node:test` on tsc output works. The author approved the switch (SPEC §10, item 2).
7. **Fail-without-protection checks (step 3).** Each protection was removed, the suite run, then restored with `git checkout`:
   - Transaction removed: only the mid-payment test fails (`1 !== 0` payment rows).
   - Idempotency lookup and storage removed: 3 AC-07 tests and AC-09 fail. The approve replay hits the INVALID_STATE fallback instead of replaying.
   - Funds check removed: AC-05 and 2 other INSUFFICIENT_FUNDS tests fail.
   - Catch-all removed (step 4): the leak test fails because the raw `no such table` text reached the client.
   - Write lock removed (step 5), three runs per variant:
     - No transaction at all: the two-process approval race overspends in every run (F2 available −$100), and the held-lock approval overspends every time. The payment tests fail as INTERNAL_ERROR, because the storage triggers and unique constraint still block the second payment; that layer is independent of the transaction, so no double payment occurred.
     - Deferred transaction (lock taken late): no overspend. WAL refuses the stale write, so all four tests fail as BUSY. This is safe but wrong behaviour: the client should get INSUFFICIENT_FUNDS or INVALID_STATE.
   - Claude Code's own slip: restoring with `git checkout` once wiped an uncommitted BUSY-mapping fix, which showed up as INTERNAL_ERROR. Caught from server stderr; now it commits before removing a protection.
8. **To add:** anything in Claude Code's work that the author corrected.
