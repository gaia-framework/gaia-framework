import { createHash } from 'node:crypto';

/** Meta accepts a stable, pseudonymous end-user identifier of up to 64 characters. */
export function metaSafetyIdentifier(userId?: string): string | undefined {
  if (!userId) return undefined;

  return createHash('sha256').update('gaia:meta:user\0').update(userId).digest('hex');
}
