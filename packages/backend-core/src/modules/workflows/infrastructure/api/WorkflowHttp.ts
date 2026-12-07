import type { ErrorRequestHandler, Request } from 'express';
import { AppError } from '../../../../shared/types/errorTypes.js';
import type { AuthenticatedRequest } from '../../../../shared/types/authTypes.js';
import { WorkflowError } from '../../domain/Workflow.js';

export function owner(req: AuthenticatedRequest): string {
  if (!req.userId) throw new AppError(401, 'Authentication required');
  return req.userId;
}

export function idempotencyKey(req: Request): string {
  const key = req.get('Idempotency-Key')?.trim();
  if (!key || key.length > 180) throw new AppError(400, 'Supply an Idempotency-Key of up to 180 characters');
  return key;
}

export function expectedResource(req: Request) {
  const match = /^"(\d+)(?:-(\d+))?"$/.exec(req.get('If-Match') ?? '');
  if (!match) throw new AppError(428, 'Supply the workflow ETag in If-Match');
  return { revision: integer(match[1], 1), publishedVersion: match[2] === undefined ? undefined : integer(match[2], 0) };
}

export function expectedRevision(req: Request): number {
  return expectedResource(req).revision;
}

export function integer(value: unknown, minimum: number, maximum = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new AppError(400, 'Invalid numeric parameter');
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < minimum || result > maximum)
    throw new AppError(400, 'Numeric parameter out of range');
  return result;
}

export const translateWorkflowError: ErrorRequestHandler = (error, req, res, next) => {
  if (error instanceof WorkflowError) {
    let details = error.details;
    if (error.code === 'workflow_cursor_expired' && typeof details?.executionId === 'string') {
      const snapshotUrl = req.baseUrl + '/' + encodeURIComponent(details.executionId);
      res.links({ related: snapshotUrl });
      details = { ...details, snapshotUrl };
    }

    next(new AppError(error.status, error.message, { code: error.code, details }));
    return;
  }
  next(error);
};
