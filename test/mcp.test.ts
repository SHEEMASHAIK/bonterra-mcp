// End-to-end tests through a real MCP client over stdio (SPEC §4, §5; AC-13, AC-14, AC-17).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { inputs, outputs } from '../src/mcp/schemas.js';
import { count, tempDb, type TempDb } from './helpers.js';
import { connect, newKey, runServer, type CallResult, type Session } from './mcp-helpers.js';

const TOOLS = ['list_participants', 'list_funds', 'get_funding_summary', 'list_requests', 'get_request',
  'create_request', 'approve_request', 'reject_request', 'record_payment'] as const;

function ok(r: CallResult): Record<string, any> {
  assert.equal(r.isError, false, `expected success, got ${r.text}`);
  assert.ok(r.structured, 'structuredContent present');
  assert.deepEqual(JSON.parse(r.text), r.structured, 'text is the same JSON as structuredContent');
  return r.structured;
}

function err(r: CallResult, code: string): NonNullable<CallResult['error']> {
  assert.equal(r.isError, true, `expected ${code}, got success ${r.text}`);
  assert.equal(r.structured, undefined);
  assert.ok(r.error);
  assert.equal(r.error.code, code, r.text);
  assert.equal(r.error.retryable, code === 'BUSY');
  assert.equal(typeof r.error.message, 'string');
  return r.error;
}

const bal = (f: { committedCents: number; paidCents: number; availableCents: number }) => [f.committedCents, f.paidCents, f.availableCents];

describe('MCP over stdio: one shared database, three identities', () => {
  let t: TempDb;
  let cw: Session, pm: Session, fin: Session;
  before(async () => {
    t = tempDb();
    [cw, pm, fin] = await Promise.all([connect('a-case-worker', t.file), connect('a-manager', t.file), connect('a-finance', t.file)]);
  });
  after(async () => {
    await Promise.all([cw, pm, fin].map((s) => s?.close()));
    t.cleanup();
  });

  it('R-13 AC-17: tools/list publishes the nine tools with their real input schemas and output schemas', async () => {
    const { tools } = await cw.client.listTools();
    assert.deepEqual(tools.map((x) => x.name).sort(), [...TOOLS].sort());
    for (const tool of tools) {
      const name = tool.name as (typeof TOOLS)[number];
      const expectedIn = inputs[name]['~standard'].jsonSchema.input({ target: 'draft-2020-12' });
      assert.deepEqual(tool.inputSchema, expectedIn, `${name} publishes its real input schema`);
      assert.equal(tool.inputSchema.additionalProperties, false, `${name} input is closed`);
      assert.ok(tool.outputSchema, `${name} has an output schema`);
      assert.deepEqual(tool.outputSchema, outputs[name]['~standard'].jsonSchema.output({ target: 'draft-2020-12' }));
      assert.ok(tool.description && tool.description.length > 20);
    }
    const create = tools.find((x) => x.name === 'create_request')!.inputSchema as any;
    assert.deepEqual(create.properties.amountCents, { type: 'integer', minimum: 1, maximum: 1_000_000_000 });
    assert.deepEqual([...create.required].sort(), ['amountCents', 'fundId', 'idempotencyKey', 'participantId', 'purpose']);
  });

  it('AC-17 R-04 R-09 R-13 R-15: the workflow runs across three identities and ends at $0/$300/$9,700', async () => {
    const participants = ok(await cw.call('list_participants', { query: 'Dana' })).participants;
    assert.deepEqual(participants, [{ id: 'a-p1', name: 'Dana Rivers' }]);
    assert.deepEqual(ok(await fin.call('list_funds')).funds.map((f: any) => f.id), ['F1', 'F2']);

    const created = ok(await cw.call('create_request', { participantId: 'a-p1', fundId: 'F1', purpose: '  October rent  ', amountCents: 30000, idempotencyKey: newKey() }));
    assert.equal(created.request.status, 'Pending');
    assert.equal(created.request.purpose, 'October rent');
    assert.deepEqual(bal(created.fund), [0, 0, 1_000_000]);
    const id = created.request.id;

    const approved = ok(await pm.call('approve_request', { requestId: id, note: 'lease verified', idempotencyKey: newKey() }));
    assert.deepEqual(bal(approved.fund), [30000, 0, 970000]);

    const paid = ok(await fin.call('record_payment', { requestId: id, reference: 'CHK-1001', idempotencyKey: newKey() }));
    assert.equal(paid.request.status, 'Paid');
    assert.equal(paid.request.payment.amountCents, 30000);

    const summary = ok(await cw.call('get_funding_summary', { fundId: 'F1' }));
    assert.deepEqual(bal(summary.funds[0]), [0, 30000, 970000]);
    assert.deepEqual(bal(summary.totals), [0, 30000, 970000]);
    const got = ok(await pm.call('get_request', { requestId: id }));
    assert.equal(got.request.payment.reference, 'CHK-1001');
    const list = ok(await fin.call('list_requests', { status: 'Paid' }));
    assert.equal(list.total, 1);
    assert.equal(list.requests[0].id, id);
  });

  it('AC-14 R-03 R-10 R-13: invalid inputs return the VALIDATION_ERROR envelope and change nothing', async () => {
    const before = count(t.db, 'SELECT COUNT(*) FROM request');
    const base = { participantId: 'a-p1', fundId: 'F1', purpose: 'rent', amountCents: 30000 };
    const cases: [string, Record<string, unknown> | undefined][] = [
      ['amount 0', { ...base, amountCents: 0 }],
      ['amount -1', { ...base, amountCents: -1 }],
      ['amount 0.5', { ...base, amountCents: 0.5 }],
      ['amount "300"', { ...base, amountCents: '300' }],
      ['amount over max', { ...base, amountCents: 1_000_000_001 }],
      ['blank purpose', { ...base, purpose: '   ' }],
      ['extra role', { ...base, role: 'program_manager' }],
      ['missing arguments', undefined],
      ['bad key', { ...base, idempotencyKey: 'short' }],
    ];
    for (const [label, args] of cases) {
      const withKey = args === undefined || 'idempotencyKey' in args ? args : { ...args, idempotencyKey: newKey() };
      const e = err(await cw.call('create_request', withKey), 'VALIDATION_ERROR');
      assert.ok(Array.isArray(e.details?.issues) && (e.details.issues as unknown[]).length > 0, label);
    }
    // Arguments never grant permissions: an extra role on a read is rejected too.
    err(await fin.call('list_funds', { role: 'case_worker' }), 'VALIDATION_ERROR');
    assert.equal(count(t.db, 'SELECT COUNT(*) FROM request'), before);
  });

  it('R-11: empty optional fields equal absent ones; any other difference under one key is IDEMPOTENCY_CONFLICT', async () => {
    const mk = async () => ok(await cw.call('create_request', { participantId: 'a-p2', fundId: 'F1', purpose: 'bus fare', amountCents: 500, idempotencyKey: newKey() })).request.id;
    const r1 = await mk();
    const k1 = newKey();
    ok(await pm.call('reject_request', { requestId: r1, idempotencyKey: k1 }));
    assert.equal(ok(await pm.call('reject_request', { requestId: r1, note: '', idempotencyKey: k1 })).replayed, true);
    assert.equal(ok(await pm.call('reject_request', { requestId: r1, note: '   ', idempotencyKey: k1 })).replayed, true);
    err(await pm.call('reject_request', { requestId: r1, note: 'duplicate', idempotencyKey: k1 }), 'IDEMPOTENCY_CONFLICT');

    const r2 = await mk();
    const k2 = newKey();
    ok(await pm.call('approve_request', { requestId: r2, note: 'ok', idempotencyKey: k2 }));
    assert.equal(ok(await pm.call('approve_request', { requestId: r2, note: '  ok ', idempotencyKey: k2 })).replayed, true);
    err(await pm.call('approve_request', { requestId: r2, idempotencyKey: k2 }), 'IDEMPOTENCY_CONFLICT');
    const stored = ok(await pm.call('get_request', { requestId: r2 })).request;
    assert.equal(stored.decisionNote, 'ok');

    const k3 = newKey();
    ok(await fin.call('record_payment', { requestId: r2, reference: '   ', idempotencyKey: k3 }));
    assert.equal(ok(await fin.call('record_payment', { requestId: r2, idempotencyKey: k3 })).request.payment.reference, null);
  });

  it('R-03 R-13: business errors use the stable codes in the envelope', async () => {
    const e = err(await cw.call('approve_request', { requestId: 'req_x', idempotencyKey: newKey() }), 'FORBIDDEN');
    assert.equal(e.details?.requiredRole, 'program_manager');
    err(await pm.call('get_request', { requestId: 'req_nope' }), 'NOT_FOUND');
    err(await pm.call('get_funding_summary', { fundId: 'F3' }), 'NOT_FOUND');
  });

  it('R-13: an unknown tool is an SDK protocol error', async () => {
    await assert.rejects(cw.client.callTool({ name: 'delete_everything', arguments: {} }), /not found/);
  });
});

describe('MCP identity and startup', () => {
  let t: TempDb;
  beforeEach(() => { t = tempDb(); });
  afterEach(() => t.cleanup());

  it('AC-13 R-01 R-15: no identity or an unknown identity exits non-zero with empty stdout', () => {
    for (const env of [{}, { CB_STAFF_ID: '' }, { CB_STAFF_ID: 'ghost' }] as Record<string, string>[]) {
      const r = runServer({ ...env, CB_DB_PATH: t.file });
      assert.notEqual(r.status, 0, JSON.stringify(env));
      assert.equal(r.stdout, '');
      assert.match(r.stderr, /CB_STAFF_ID|unknown staff/);
    }
  });

  it('R-15: a successful start writes nothing to stdout; its log line goes to stderr', () => {
    const r = runServer({ CB_STAFF_ID: 'a-manager', CB_DB_PATH: t.file }); // stdin closes at once
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /serving as a-manager/);
  });

  it('AC-16 R-14: starting without a database fails and creates nothing', () => {
    const missing = path.join(t.dir, 'absent.db');
    const r = runServer({ CB_STAFF_ID: 'a-manager', CB_DB_PATH: missing });
    assert.notEqual(r.status, 0);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /npm run reset/);
    assert.equal(fs.existsSync(missing), false);
  });

  it('R-01: identity is rechecked on every call, and an unknown identity with invalid input gets UNAUTHENTICATED', async () => {
    const s = await connect('a-finance', t.file);
    try {
      ok(await s.call('list_funds'));
      t.db.prepare("DELETE FROM staff WHERE id = 'a-finance'").run(); // identity disappears while serving
      err(await s.call('list_funds'), 'UNAUTHENTICATED');
      err(await s.call('create_request', { amountCents: '300', role: 'x' }), 'UNAUTHENTICATED');
      err(await s.call('record_payment', {}), 'UNAUTHENTICATED');
    } finally {
      await s.close();
    }
  });

  it('R-13 R-15: a thrown error becomes INTERNAL_ERROR; its message is logged to stderr and never reaches the client', async () => {
    const s = await connect('a-case-worker', t.file);
    try {
      t.db.exec('DROP TABLE idempotency'); // makes the next mutation throw a raw SqliteError
      const r = await s.call('create_request', { participantId: 'a-p1', fundId: 'F1', purpose: 'rent', amountCents: 100, idempotencyKey: newKey() });
      const e = err(r, 'INTERNAL_ERROR');
      assert.equal(e.message, 'an internal error occurred');
      assert.equal(e.details, undefined);
      assert.doesNotMatch(r.text, /idempotency|no such table|SQLITE|sqlite|at \w+ \(/i);
      for (let i = 0; i < 50 && !/no such table: idempotency/.test(s.stderr()); i++) await new Promise((res) => setTimeout(res, 20));
      assert.match(s.stderr(), /tool create_request failed .*no such table: idempotency/);
      assert.equal(count(t.db, 'SELECT COUNT(*) FROM request'), 0);
    } finally {
      await s.close();
    }
  });
});
