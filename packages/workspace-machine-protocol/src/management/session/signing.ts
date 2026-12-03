import { compareOrdinalStrings } from '../../ordinal.js';
import { createHash } from 'node:crypto';
import type { MachineOperation } from './messages.js';
import type { WorkspaceBinding } from '../bindings.js';
import type { MachineCapacityPolicy, MachineCapacityPolicyReference } from '../capacity/capacity.js';

/** Fixed fields prevent JSON key ordering or unrelated transport fields changing identity. */
export function machineProof(input: {
  purpose: 'enroll' | 'authenticate' | 'rotate'; audience: string; nonce: string;
  machineId?: string; publicKey: string; newPublicKey?: string; enrollmentTokenHash?: string;
}): Buffer {
  return Buffer.from(JSON.stringify({ version: 1, purpose: input.purpose, audience: input.audience,
    nonce: input.nonce, machineId: input.machineId ?? null, publicKey: input.publicKey,
    newPublicKey: input.newPublicKey ?? null, enrollmentTokenHash: input.enrollmentTokenHash ?? null }), 'utf8');
}

export function operationDigest(operation: Omit<MachineOperation, 'requestDigest'>): string {
  return createHash('sha256').update(canonical(operation)).digest('hex');
}

export function capacityOperationDigest(operation: { version: 2; id: string;
  kind: 'workspace.ensure' | 'workspace.stop' | 'workspace.delete'; binding: WorkspaceBinding;
  policy: MachineCapacityPolicyReference }): string {
  return createHash('sha256').update(canonical(operation)).digest('hex');
}

export function machineCapacityPolicyDigest(policy: MachineCapacityPolicy): string {
  return createHash('sha256').update(canonical(policy)).digest('hex');
}

export function machineCapacitySpecDigest(spec: Extract<MachineOperation, { kind: 'workspace.ensure' }>['spec']): string {
  return createHash('sha256').update(canonical(spec)).digest('hex');
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value).filter(([, field]) => field !== undefined).sort(([a], [b]) => compareOrdinalStrings(a, b))
      .map(([key, field]) => `${JSON.stringify(key)}:${canonical(field)}`).join(',')}}`;
  }
  if (value === undefined) throw new Error('Undefined protocol value');
  return JSON.stringify(value);
}
