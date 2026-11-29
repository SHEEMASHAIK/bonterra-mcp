# AI usage

Spec written with Claude on claude.ai; built with Claude Code against [SPEC.md](SPEC.md) and `CLAUDE.md`.

## 1. Specification

- **Second review:** of five points, two were accepted (the Paid rule, `structuredContent` on success), one declined, two needed nothing. Web results called SDK v2 pre-release; npm showed 2.4.0, which the spec followed.
- **Correction:** `wc` showed the trim was about 2,020 → 1,700 words, not "toward 1,300".

## 2. Implementation

- **Prompt:** "find out … what the client receives when input fails schema validation".
- **Result:** a spike showed the SDK rejects invalid input as plain text before the handler runs. The fix is a pass-through Standard Schema.
- **Evidence:** tests compare tools/list with the real schemas and check that identity errors come first.
- **Tooling:** Windows Application Control blocked Vitest's native bundler, so tests moved to `node:test` (SPEC §10).

## 3. Verification

- **Prompt:** "remove the write lock … confirm the race test fails because of an overspend or double payment, not just SQLITE_BUSY".
- **Result:** with no transaction, two processes overspent F2 (−$100) every run; storage triggers still blocked double payment. A deferred lock gave `BUSY` everywhere, not overspend, which misleads clients. Removing atomicity or idempotency also failed their tests.
- **Claude Code's mistake:** a `git checkout` restore wiped an uncommitted fix; server stderr exposed it. It now commits before each removal.

## Corrections by the author

I reviewed each Claude Code report with a separate Claude chat before approving the next step. I allowed the validation workaround only if it used the SDK's public API and was tested; I required proof that skipping better-sqlite3's install step was safe; I made the idempotency 'same arguments' rule explicit and tested; and I asked for a real Node 22 run instead of listing it as untested. It passed.
