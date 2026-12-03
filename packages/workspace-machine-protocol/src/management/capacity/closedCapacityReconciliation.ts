import { z } from 'zod';
import { DigestSchema, GenerationSchema, IdentitySchema, MachineAssignmentSchema } from '../bindings.js';
import { MachineCapacityPolicySchema } from './capacity.js';
import { MachineCapacityArmSchema, MachineCapacityHeldWriterSchema, MachineCapacityReconciliationSchema } from './capacityActivation.js';
import { machineCapacityPolicyDigest } from '../session/signing.js';

export const MAX_CLOSED_CAPACITY_HOLDS = 64;
export const MAX_CLOSED_CAPACITY_RECORD_BYTES = 49_152;
const connection = z.object({ machineId: IdentitySchema, connectionId: IdentitySchema,
  generation: GenerationSchema, credentialEpoch: GenerationSchema }).strict();
export const ClosedMachineCapacityChallengeSchema = z.object({
  version: z.literal(1), activationId: IdentitySchema, challenge: DigestSchema,
  policy: MachineCapacityPolicySchema, policyDigest: DigestSchema,
  heldWriters: z.array(MachineCapacityHeldWriterSchema).max(MAX_CLOSED_CAPACITY_HOLDS),
  initialConnection: connection, admission: z.literal('closed-prerequisites'),
}).strict().superRefine((value, context) => {
  if (value.policyDigest !== machineCapacityPolicyDigest(value.policy)
    || value.initialConnection.machineId !== value.policy.assignment.machineId) {
    context.addIssue({ code: 'custom', message: 'Closed challenge policy binding differs' });
  }
  try { assertClosedCapacityRecordBytes(value); } catch { context.addIssue({ code: 'custom', message: 'Closed challenge exceeds record limit' }); }
});
export type ClosedMachineCapacityChallenge = z.infer<typeof ClosedMachineCapacityChallengeSchema>;
const envelope = { version: z.literal(2), id: IdentitySchema };
const authenticated = { ...envelope, assignment: MachineAssignmentSchema, credential: z.string().min(32).max(2048) };
export const ClosedCapacityRequestFrameSchema = z.object({ ...authenticated,
  kind: z.literal('machine.capacity-reconciliation.request') }).strict();
export const ClosedCapacityObservedFrameSchema = z.object({ ...authenticated,
  kind: z.literal('machine.capacity-reconciliation.observed'), reconciliation: MachineCapacityReconciliationSchema,
}).strict().superRefine((value, context) => {
  if (value.reconciliation.heldWriters.length > MAX_CLOSED_CAPACITY_HOLDS) context.addIssue({ code: 'custom', message: 'Too many retained holds' });
  try { assertClosedCapacityRecordBytes(value.reconciliation); } catch { context.addIssue({ code: 'custom', message: 'Closed record exceeds byte limit' }); }
});
export const ClosedCapacityChallengeFrameSchema = z.object({ ...envelope,
  kind: z.literal('machine.capacity-reconciliation.challenge'), credentialEpoch: GenerationSchema,
  request: ClosedMachineCapacityChallengeSchema }).strict();
export const ClosedCapacityArmFrameSchema = z.object({ ...envelope,
  kind: z.literal('machine.capacity-reconciliation.armed'), credentialEpoch: GenerationSchema, arm: MachineCapacityArmSchema }).strict();
export const ClosedCapacityAgentFrameSchema = z.union([ClosedCapacityRequestFrameSchema, ClosedCapacityObservedFrameSchema]);
export const ClosedCapacityServerFrameSchema = z.union([ClosedCapacityChallengeFrameSchema, ClosedCapacityArmFrameSchema]);
export type ClosedCapacityAgentFrame = z.infer<typeof ClosedCapacityAgentFrameSchema>;
export type ClosedCapacityServerFrame = z.infer<typeof ClosedCapacityServerFrameSchema>;
export function assertClosedCapacityRecordBytes(value: unknown): void {
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_CLOSED_CAPACITY_RECORD_BYTES) throw new Error('Closed capacity record exceeds byte limit');
}
