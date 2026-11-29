// SQLite schema (SPEC.md §3). Money is INTEGER cents; balances are never stored.
// Composite foreign keys (org_id, x_id) make cross-nonprofit references impossible in storage (R-02).

export const SCHEMA_VERSION = 1;

export const SCHEMA_SQL = `
CREATE TABLE organization (
  id   TEXT PRIMARY KEY,
  name TEXT NOT NULL
) STRICT;

CREATE TABLE staff (
  id     TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organization(id),
  name   TEXT NOT NULL,
  role   TEXT NOT NULL CHECK (role IN ('case_worker', 'program_manager', 'finance')),
  UNIQUE (org_id, id)
) STRICT;

CREATE TABLE participant (
  id     TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organization(id),
  name   TEXT NOT NULL,
  UNIQUE (org_id, id)
) STRICT;

CREATE TABLE fund (
  id               TEXT PRIMARY KEY,
  org_id           TEXT NOT NULL REFERENCES organization(id),
  name             TEXT NOT NULL,
  allocation_cents INTEGER NOT NULL CHECK (allocation_cents BETWEEN 0 AND 9007199254740991),
  UNIQUE (org_id, id)
) STRICT;

CREATE TABLE request (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL REFERENCES organization(id),
  participant_id TEXT NOT NULL,
  fund_id        TEXT NOT NULL,
  purpose        TEXT NOT NULL,
  amount_cents   INTEGER NOT NULL CHECK (amount_cents BETWEEN 1 AND 1000000000),
  status         TEXT NOT NULL CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Paid')),
  created_by     TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  decided_by     TEXT,
  decided_at     TEXT,
  decision_note  TEXT,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, participant_id) REFERENCES participant(org_id, id),
  FOREIGN KEY (org_id, fund_id)        REFERENCES fund(org_id, id),
  FOREIGN KEY (org_id, created_by)     REFERENCES staff(org_id, id),
  FOREIGN KEY (org_id, decided_by)     REFERENCES staff(org_id, id)
) STRICT;
CREATE INDEX request_org_created ON request (org_id, created_at);
CREATE INDEX request_org_fund ON request (org_id, fund_id, status);

CREATE TABLE payment (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL REFERENCES organization(id),
  request_id   TEXT NOT NULL UNIQUE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  reference    TEXT,
  recorded_by  TEXT NOT NULL,
  recorded_at  TEXT NOT NULL,
  FOREIGN KEY (org_id, request_id)  REFERENCES request(org_id, id),
  FOREIGN KEY (org_id, recorded_by) REFERENCES staff(org_id, id)
) STRICT;

CREATE TABLE idempotency (
  org_id     TEXT NOT NULL,
  staff_id   TEXT NOT NULL,
  key        TEXT NOT NULL,
  tool       TEXT NOT NULL,
  args_hash  TEXT NOT NULL,
  request_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (org_id, staff_id, key),
  FOREIGN KEY (org_id, staff_id)   REFERENCES staff(org_id, id),
  FOREIGN KEY (org_id, request_id) REFERENCES request(org_id, id)
) STRICT;

-- New requests start Pending (SPEC §2).
CREATE TRIGGER request_insert_pending BEFORE INSERT ON request
WHEN NEW.status <> 'Pending'
BEGIN SELECT RAISE(ABORT, 'request must be created Pending'); END;

-- Only Pending->Approved, Pending->Rejected, Approved->Paid (SPEC §2).
CREATE TRIGGER request_transition BEFORE UPDATE OF status ON request
WHEN NOT (OLD.status = NEW.status
       OR (OLD.status = 'Pending'  AND NEW.status IN ('Approved', 'Rejected'))
       OR (OLD.status = 'Approved' AND NEW.status = 'Paid'))
BEGIN SELECT RAISE(ABORT, 'invalid status transition'); END;

-- Requests cannot be edited after submission (brief).
CREATE TRIGGER request_immutable BEFORE UPDATE OF org_id, participant_id, fund_id, purpose, amount_cents, created_by, created_at ON request
BEGIN SELECT RAISE(ABORT, 'request fields are immutable'); END;

-- Paid rule, storage half: Paid requires a payment for the full amount.
CREATE TRIGGER request_paid_requires_payment BEFORE UPDATE OF status ON request
WHEN NEW.status = 'Paid' AND NOT EXISTS (
  SELECT 1 FROM payment p WHERE p.org_id = NEW.org_id AND p.request_id = NEW.id AND p.amount_cents = NEW.amount_cents)
BEGIN SELECT RAISE(ABORT, 'Paid requires a full payment'); END;

-- Paid rule, storage half: a payment needs an Approved request and the exact amount.
CREATE TRIGGER payment_requires_approved BEFORE INSERT ON payment
WHEN NOT EXISTS (
  SELECT 1 FROM request r WHERE r.org_id = NEW.org_id AND r.id = NEW.request_id
    AND r.status = 'Approved' AND r.amount_cents = NEW.amount_cents)
BEGIN SELECT RAISE(ABORT, 'payment requires an Approved request and the full amount'); END;

-- Keep everything (SPEC §9 Q7): payments are append-only.
CREATE TRIGGER payment_no_update BEFORE UPDATE ON payment
BEGIN SELECT RAISE(ABORT, 'payments are append-only'); END;
CREATE TRIGGER payment_no_delete BEFORE DELETE ON payment
BEGIN SELECT RAISE(ABORT, 'payments are append-only'); END;

PRAGMA user_version = ${SCHEMA_VERSION};
`;
