// stdio entry point (R-15). Identity comes only from the launcher's CB_STAFF_ID (R-01).
// Refuses to start, before writing anything to stdout, if identity or database is missing.
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { defaultDbPath, openDatabase, type Db } from './db/open.js';
import { resolveStaff } from './domain/records.js';
import { log } from './log.js';
import { createServer } from './mcp/server.js';

function fail(message: string): never {
  log('error', message);
  process.exit(1);
}

const staffId = process.env.CB_STAFF_ID?.trim();
if (!staffId) fail('CB_STAFF_ID is not set; the launcher must choose a staff identity');

const dbPath = defaultDbPath();
let db: Db;
try {
  db = openDatabase(dbPath);
} catch (err) {
  fail(`cannot open database at ${dbPath} (${err instanceof Error ? err.message : String(err)}); run "npm run reset" first`);
}

const staff = resolveStaff(db, staffId);
if (!staff) fail(`unknown staff identity "${staffId}"`);

log('info', `serving as ${staff.id} (${staff.role}, ${staff.orgId}) using ${dbPath}`);
await createServer(db, staffId).connect(new StdioServerTransport());
