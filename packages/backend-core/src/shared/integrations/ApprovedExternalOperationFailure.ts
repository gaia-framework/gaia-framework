import { AppError } from '../types/errorTypes.js';

/** Carries the ledger's proven dispatch outcome without exposing an upstream error message. */
export class ApprovedExternalOperationFailure extends AppError {
  constructor(source: unknown, readonly outcome: 'not_executed' | 'unknown') {
    super(source instanceof AppError ? source.statusCode : 409,
      outcome === 'unknown' ? 'The external operation outcome is uncertain.' : 'The approved external operation was not executed.', {
      code: (source instanceof AppError ? source.code : undefined)
        ?? (outcome === 'unknown' ? 'external_outcome_unknown' : 'external_operation_not_dispatched'),
      cause: source instanceof Error ? source : undefined,
      expose: source instanceof AppError ? source.expose : true,
      details: retryDetails(source),
    });
  }
}

function retryDetails(source: unknown): { retryAfterSeconds: number } | undefined {
  if (!(source instanceof AppError) || !source.details || typeof source.details !== 'object') return undefined;

  const value: unknown = source.details.retryAfterSeconds;

  return typeof value === 'number' && Number.isFinite(value)
    ? { retryAfterSeconds: Math.max(1, Math.min(3600, Math.ceil(value))) } : undefined;
}
