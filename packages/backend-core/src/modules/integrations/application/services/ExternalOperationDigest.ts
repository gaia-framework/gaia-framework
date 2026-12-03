import { createHash } from 'node:crypto';

/** Preserve JSON field order and serialization for existing approval and reconciliation identities. */
export function externalOperationDigest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
