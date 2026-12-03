import { ComputerLifecycleError } from '../errors/ComputerLifecycleError.js';

export function computerPageLimit(requestedLimit?: number): number {
  const limit = requestedLimit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new ComputerLifecycleError('computer_invalid_request', 'Page limit must be between 1 and 100');
  }
  return limit;
}
