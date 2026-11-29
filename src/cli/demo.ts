// Reproducible MCP client demo: discovers tools, then runs the AC-01..03 workflow with three
// fixture identities, one INSUFFICIENT_FUNDS case and one replayed retry. Uses its own fresh
// database (CB_DEMO_DB_PATH, default data/demo.db) so it can be rerun and never touches your data.
import assert from 'node:assert/strict';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { resetDatabase } from '../db/open.js';

const dbFile = process.env.CB_DEMO_DB_PATH ?? path.join(process.cwd(), 'data', 'demo.db');
const serverEntry = path.join(import.meta.dirname, '..', 'index.js');
const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

async function connect(staffId: string) {
  const client = new Client({ name: 'community-bridge-demo', version: '0.1.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [serverEntry],
    env: { ...getDefaultEnvironment(), CB_STAFF_ID: staffId, CB_DB_PATH: dbFile },
    stderr: 'ignore',
  }));
  return { staffId, client };
}

type Who = Awaited<ReturnType<typeof connect>>;

async function call(who: Who, name: string, args: Record<string, unknown> = {}) {
  console.log(`\n> [${who.staffId}] ${name} ${JSON.stringify(args)}`);
  const r = await who.client.callTool({ name, arguments: args });
  const text = (r.content as { text: string }[])[0]?.text ?? '';
  const body = JSON.parse(text) as Record<string, any>;
  console.log(`< ${r.isError ? 'ERROR ' : ''}${JSON.stringify(body, null, 2).replace(/\n/g, '\n  ')}`);
  return { isError: r.isError === true, body };
}

function balances(step: string, fund: { committedCents: number; paidCents: number; availableCents: number }, expected: [number, number, number]) {
  const actual: [number, number, number] = [fund.committedCents, fund.paidCents, fund.availableCents];
  console.log(`  = ${step}: committed ${usd(actual[0])}, paid ${usd(actual[1])}, available ${usd(actual[2])}`);
  assert.deepEqual(actual, expected, `${step} balances`);
}

resetDatabase(dbFile);
console.log(`Fresh demo database: ${dbFile}`);
const [caseWorker, manager, finance] = await Promise.all([connect('a-case-worker'), connect('a-manager'), connect('a-finance')]);

try {
  const { tools } = await caseWorker.client.listTools();
  console.log(`\nDiscovered ${tools.length} tools: ${tools.map((t) => t.name).join(', ')}`);
  assert.equal(tools.length, 9);

  await call(caseWorker, 'list_participants', { query: 'Dana' });
  await call(caseWorker, 'list_funds');

  // AC-01: submit $300 against F1 ($10,000). Nothing is reserved.
  const created = await call(caseWorker, 'create_request', {
    participantId: 'a-p1', fundId: 'F1', purpose: 'October rent', amountCents: 30000, idempotencyKey: 'demo-create',
  });
  const requestId = created.body.request.id as string;
  balances('AC-01 after create (Pending)', created.body.fund, [0, 0, 1_000_000]);

  // AC-02: approve reserves the full amount.
  const approved = await call(manager, 'approve_request', { requestId, note: 'Lease verified', idempotencyKey: 'demo-approve' });
  balances('AC-02 after approve', approved.body.fund, [30000, 0, 970000]);

  // AC-03: pay moves committed to paid without reducing available again.
  const payArgs = { requestId, reference: 'CHK-1001', idempotencyKey: 'demo-pay' };
  const paid = await call(finance, 'record_payment', payArgs);
  balances('AC-03 after payment', paid.body.fund, [0, 30000, 970000]);

  // AC-07: the same payment retried with the same key replays; no second payment.
  const retried = await call(finance, 'record_payment', payArgs);
  assert.equal(retried.body.replayed, true);
  assert.equal(retried.body.request.payment.id, paid.body.request.payment.id);
  balances('AC-07 retry replayed, unchanged', retried.body.fund, [0, 30000, 970000]);

  // AC-05 style: $600 against F2 ($500) can be submitted but not approved.
  const big = await call(caseWorker, 'create_request', {
    participantId: 'a-p2', fundId: 'F2', purpose: 'Winter heating bill', amountCents: 60000, idempotencyKey: 'demo-big',
  });
  const refused = await call(manager, 'approve_request', { requestId: big.body.request.id, idempotencyKey: 'demo-big-approve' });
  assert.equal(refused.isError, true);
  assert.equal(refused.body.error.code, 'INSUFFICIENT_FUNDS');

  // AC-17: final funding summary.
  const summary = await call(caseWorker, 'get_funding_summary', { fundId: 'F1' });
  balances('Final F1 summary', summary.body.funds[0], [0, 30000, 970000]);

  console.log('\nDemo completed: every expected result matched.');
} finally {
  await Promise.all([caseWorker, manager, finance].map((w) => w.client.close()));
}
