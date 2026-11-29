// Logs go to stderr only: stdout carries MCP protocol messages (R-15).
export function log(level: 'info' | 'error', message: string, err?: unknown): void {
  const detail = err === undefined ? '' : ` ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`;
  process.stderr.write(`${new Date().toISOString()} ${level} ${message}${detail}\n`);
}
