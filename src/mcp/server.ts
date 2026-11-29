// MCP adapter (R-13): registers the nine tools, maps domain results and errors to tool results.
import { McpServer, type CallToolResult, type StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import type * as z from 'zod';
import type { Db } from '../db/open.js';
import { DomainError } from '../domain/errors.js';
import { approveRequest, createRequest, recordPayment, rejectRequest } from '../domain/mutations.js';
import { getFundingSummary, getRequest, listFunds, listParticipants, listRequests } from '../domain/reads.js';
import { resolveStaff } from '../domain/records.js';
import type { Staff } from '../domain/types.js';
import { log } from '../log.js';
import { dropEmpty, inputs, outputs, type ToolName } from './schemas.js';

/**
 * Publishes the real JSON Schema but accepts any value, so the handler can check identity
 * before input and return the spec's VALIDATION_ERROR envelope. The SDK would otherwise
 * reject invalid input itself with plain text (see CLAUDE.md, SDK facts). Public API only:
 * registerTool accepts any Standard Schema with a JSON Schema converter.
 */
function advertiseOnly(schema: z.ZodType): StandardSchemaWithJSON {
  return {
    '~standard': {
      version: 1,
      vendor: 'community-bridge',
      validate: (value: unknown) => ({ value }),
      jsonSchema: schema['~standard'].jsonSchema,
    },
  } as StandardSchemaWithJSON;
}

function errorResult(code: DomainError['code'], message: string, details?: Record<string, unknown>): CallToolResult {
  const error = { code, message, retryable: code === 'BUSY', ...(details === undefined ? {} : { details }) };
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error }) }] };
}

function successResult(out: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out };
}

type Handler = (db: Db, staff: Staff, input: never) => object;

interface ToolDef { description: string; readOnly: boolean; run: Handler }

const tools: Record<ToolName, ToolDef> = {
  list_participants: {
    description: "Find participants in your nonprofit by optional name text (case-insensitive). Read-only.",
    readOnly: true, run: listParticipants as Handler,
  },
  list_funds: {
    description: "List your nonprofit's funds and their allocations in integer USD cents. Read-only.",
    readOnly: true, run: ((db, staff) => listFunds(db, staff)) as Handler,
  },
  get_funding_summary: {
    description: 'Committed, paid and available balances (integer USD cents) per fund, plus totals over the returned funds. Optional fundId. Read-only.',
    readOnly: true, run: getFundingSummary as Handler,
  },
  list_requests: {
    description: 'List assistance requests, newest first, filtered by status, participantId or fundId, with limit/offset paging and a total. Read-only.',
    readOnly: true, run: listRequests as Handler,
  },
  get_request: {
    description: 'Get one assistance request, including its payment if paid. Read-only.',
    readOnly: true, run: getRequest as Handler,
  },
  create_request: {
    description: 'Case workers only. Submit a Pending assistance request for a participant against a fund; amountCents is integer USD cents. Reserves no funds. Requires an idempotencyKey; retrying with the same key and arguments replays without a new request.',
    readOnly: false, run: createRequest as Handler,
  },
  approve_request: {
    description: 'Program managers only. Approve a Pending request, atomically reserving its full amount if the fund has enough available; otherwise INSUFFICIENT_FUNDS. Optional note. Requires an idempotencyKey.',
    readOnly: false, run: approveRequest as Handler,
  },
  reject_request: {
    description: 'Program managers only. Reject a Pending request; balances are unchanged. Optional note. Requires an idempotencyKey.',
    readOnly: false, run: rejectRequest as Handler,
  },
  record_payment: {
    description: 'Finance only. Record the simulated full payment of an Approved request and mark it Paid; only one payment per request. Optional reference. Requires an idempotencyKey.',
    readOnly: false, run: recordPayment as Handler,
  },
};

/**
 * Runs one call in the spec's order: identity -> input -> (domain: role -> idempotency ->
 * exists -> state -> funds). Never lets an unexpected error's message reach the client.
 */
export function handleCall(db: Db, staffId: string, name: ToolName, args: unknown): CallToolResult {
  try {
    const staff = resolveStaff(db, staffId); // re-read on every call (R-01)
    if (!staff) return errorResult('UNAUTHENTICATED', 'the configured staff identity is not recognised');
    const parsed = inputs[name].safeParse(args ?? {});
    if (!parsed.success) {
      return errorResult('VALIDATION_ERROR', 'invalid arguments', {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    const out = tools[name].run(db, staff, dropEmpty(parsed.data as Record<string, unknown>) as never);
    return successResult(out as Record<string, unknown>);
  } catch (err) {
    if (err instanceof DomainError) return errorResult(err.code, err.message, err.details);
    log('error', `tool ${name} failed`, err);
    return errorResult('INTERNAL_ERROR', 'an internal error occurred');
  }
}

export function createServer(db: Db, staffId: string): McpServer {
  const server = new McpServer({ name: 'community-bridge-funding', version: '0.1.0' });
  for (const name of Object.keys(tools) as ToolName[]) {
    const def = tools[name];
    server.registerTool(name, {
      description: def.description,
      inputSchema: advertiseOnly(inputs[name]),
      outputSchema: outputs[name],
      annotations: { readOnlyHint: def.readOnly, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (args: unknown) => handleCall(db, staffId, name, args));
  }
  return server;
}
