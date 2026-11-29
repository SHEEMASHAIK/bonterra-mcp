// Stable error codes (SPEC.md §4). Only BUSY is retryable.
export type ErrorCode =
  | 'UNAUTHENTICATED'
  | 'VALIDATION_ERROR'
  | 'FORBIDDEN'
  | 'IDEMPOTENCY_CONFLICT'
  | 'NOT_FOUND'
  | 'INVALID_STATE'
  | 'INSUFFICIENT_FUNDS'
  | 'BUSY'
  | 'INTERNAL_ERROR';

export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.details = details;
  }

  get retryable(): boolean {
    return this.code === 'BUSY';
  }
}

export const notFound = (resource: string, id: string) =>
  new DomainError('NOT_FOUND', `${resource} not found`, { resource, id });
