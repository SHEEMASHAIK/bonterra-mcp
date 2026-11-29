import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio';

/** Compiled server entry point (tests run from dist/test). */
export const SERVER = path.join(import.meta.dirname, '..', 'src', 'index.js');

export interface ToolError { code: string; message: string; retryable: boolean; details?: Record<string, unknown> }

export interface CallResult {
  isError: boolean;
  text: string;
  structured: Record<string, any> | undefined;
  error: ToolError | undefined;
}

export interface Session {
  client: Client;
  call: (name: string, args?: Record<string, unknown>) => Promise<CallResult>;
  stderr: () => string;
  close: () => Promise<void>;
}

/** Spawns a real stdio server process for one staff identity and connects an MCP client. */
export async function connect(staffId: string, dbFile: string): Promise<Session> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    env: { ...getDefaultEnvironment(), CB_STAFF_ID: staffId, CB_DB_PATH: dbFile },
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });
  const client = new Client({ name: 'cb-test', version: '0.0.0' });
  await client.connect(transport);
  return {
    client,
    stderr: () => stderr,
    close: () => client.close(),
    call: async (name, args) => {
      const r = await client.callTool({ name, arguments: args });
      const content = r.content as { type: string; text: string }[];
      const text = content[0]?.text ?? '';
      const isError = r.isError === true;
      return {
        isError,
        text,
        structured: r.structuredContent as Record<string, any> | undefined,
        error: isError ? parseError(text) : undefined,
      };
    },
  };
}

/** Runs the server to completion with the given environment (for startup refusals). */
export function runServer(env: Record<string, string>) {
  const r = spawnSync(process.execPath, [SERVER], {
    env: { ...getDefaultEnvironment(), ...env },
    input: '',
    timeout: 15000,
  });
  return { status: r.status, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
}

/** Our envelope, or the SDK's own plain-text error (e.g. output validation) as code SDK_ERROR. */
function parseError(text: string): ToolError {
  try {
    return (JSON.parse(text) as { error: ToolError }).error;
  } catch {
    return { code: 'SDK_ERROR', message: text, retryable: false };
  }
}

let seq = 0;
export const newKey = () => `mcp-key-${process.pid}-${Date.now()}-${++seq}`;
