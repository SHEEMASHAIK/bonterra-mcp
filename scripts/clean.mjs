// Cross-platform `rm -rf dist` so deleted sources never leave stale compiled tests behind.
import fs from 'node:fs';
fs.rmSync(new URL('../dist', import.meta.url), { recursive: true, force: true });
