// Setup/reset command, separate from server startup (R-14).
import { defaultDbPath, resetDatabase } from '../db/open.js';

const file = defaultDbPath();
try {
  resetDatabase(file);
  console.log(`Database reset with seed data: ${file}`);
} catch (err) {
  console.error(`Reset failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
