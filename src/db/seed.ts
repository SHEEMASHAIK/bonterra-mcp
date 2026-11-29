// Synthetic seed data for two nonprofits (R-14). Fund amounts match SPEC.md §6.
import type { Db } from './open.js';

export const SEED = {
  organizations: [
    { id: 'org-a', name: 'Community Bridge' },
    { id: 'org-b', name: 'Harbor Neighbors Aid' },
  ],
  staff: [
    { id: 'a-case-worker', orgId: 'org-a', name: 'Avery Case', role: 'case_worker' },
    { id: 'a-manager', orgId: 'org-a', name: 'Morgan Lead', role: 'program_manager' },
    { id: 'a-finance', orgId: 'org-a', name: 'Riley Ledger', role: 'finance' },
    { id: 'b-case-worker', orgId: 'org-b', name: 'Jordan Field', role: 'case_worker' },
    { id: 'b-manager', orgId: 'org-b', name: 'Casey Review', role: 'program_manager' },
    { id: 'b-finance', orgId: 'org-b', name: 'Quinn Books', role: 'finance' },
  ],
  participants: [
    { id: 'a-p1', orgId: 'org-a', name: 'Dana Rivers' },
    { id: 'a-p2', orgId: 'org-a', name: 'Sam Okafor' },
    { id: 'a-p3', orgId: 'org-a', name: 'Lee Martinez' },
    { id: 'b-p1', orgId: 'org-b', name: 'Robin Chen' },
    { id: 'b-p2', orgId: 'org-b', name: 'Alex Novak' },
  ],
  funds: [
    { id: 'F1', orgId: 'org-a', name: 'Rent Relief', allocationCents: 1_000_000 },
    { id: 'F2', orgId: 'org-a', name: 'Utility Assistance', allocationCents: 50_000 },
    { id: 'F3', orgId: 'org-b', name: 'Transportation Support', allocationCents: 500_000 },
  ],
} as const;

export function seed(db: Db): void {
  db.transaction(() => {
    const org = db.prepare('INSERT INTO organization (id, name) VALUES (?, ?)');
    for (const o of SEED.organizations) org.run(o.id, o.name);
    const staff = db.prepare('INSERT INTO staff (id, org_id, name, role) VALUES (?, ?, ?, ?)');
    for (const s of SEED.staff) staff.run(s.id, s.orgId, s.name, s.role);
    const participant = db.prepare('INSERT INTO participant (id, org_id, name) VALUES (?, ?, ?)');
    for (const p of SEED.participants) participant.run(p.id, p.orgId, p.name);
    const fund = db.prepare('INSERT INTO fund (id, org_id, name, allocation_cents) VALUES (?, ?, ?, ?)');
    for (const f of SEED.funds) fund.run(f.id, f.orgId, f.name, f.allocationCents);
  })();
}
