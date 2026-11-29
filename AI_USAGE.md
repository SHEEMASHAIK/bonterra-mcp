# AI usage

The spec was written with Claude on claude.ai and the build done with Claude Code, with [SPEC.md](SPEC.md) and `CLAUDE.md` as the contract.

## 1. Specification

- **Context:** a second review of the draft spec.
- **Result:** of five points, two were accepted (the Paid rule, and `structuredContent` on success), a shorter time budget was declined, and two needed no change. Web results called SDK v2 pre-release, but npm showed 2.4.0, and the spec followed npm.
- **Correction:** the claimed trim "toward 1,300 words" was wrong. `wc` showed about 2,020 → 1,700, excluding the appendix.

## 2. Implementation

- **Prompt:** "find out … what the client receives when input fails schema validation".
- **Result:** a throwaway spike showed the SDK rejects invalid input before the handler, as plain text. The fix, approved by the author, is a pass-through Standard Schema using public API only.
- **Evidence:** tests compare tools/list with the real schemas and check that identity errors come before validation errors.
- **Tooling:** Windows Application Control blocked Vitest's native bundler. A probe showed `node:test` works; the switch is recorded in SPEC §10.

## 3. Verification

- **Prompt:** "remove the write lock … confirm the race test fails because of an overspend or double payment, not just SQLITE_BUSY".
- **Result, no transaction:** two server processes overspent F2 (−$100) in every run. Storage triggers still blocked double payment.
- **Result, deferred lock:** no overspend, but every test returned `BUSY`, a misleading answer for clients.
- **Other removals:** removing payment atomicity or idempotency failed their tests for the stated reason.
- **Claude Code's mistake:** restoring with `git checkout` wiped an uncommitted fix. Server stderr exposed it, and it now commits before each removal.

## Corrections by the author

> **[AUTHOR: add what you corrected in Claude Code's work here.]**
