import { z } from 'zod';
import { DigestSchema, GenerationSchema, IdentitySchema, MachineAssignmentSchema } from '../bindings.js';
import { MachineCapacityPolicySchema } from './capacity.js';
import { machineCapacityPolicyDigest } from '../session/signing.js';
import { NativeInitialArmDispositionSchema } from './nativeInitialArmDisposition.js';
import { activeCapacityValueDigest } from './activeCapacity.js';

/** A server-owned pending registration closes admission; it is never inventory or activation authority. */
export const PendingMachineCapacityHandoffSchema = z.object({
  version: z.literal(1), registrationId: IdentitySchema, policy: MachineCapacityPolicySchema, policyDigest: DigestSchema,
  initialDisposition: NativeInitialArmDispositionSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.registrationId !== value.policy.id || value.policy.revision !== 1
    || value.policyDigest !== machineCapacityPolicyDigest(value.policy)) {
    context.addIssue({ code: 'custom', message: 'Pending policy registration binding differs' });
  }
  if (value.initialDisposition && activeCapacityValueDigest(value.initialDisposition.nextPolicy) !== activeCapacityValueDigest(value.policy)) {
    context.addIssue({ code: 'custom', message: 'Initial disposition target policy differs' });
  }
});
export type PendingMachineCapacityHandoff = z.infer<typeof PendingMachineCapacityHandoffSchema>;
export const PendingMachineCapacityReceiptSchema = z.object({
  registrationId: IdentitySchema, policyDigest: DigestSchema, configDigest: DigestSchema,
  assignment: MachineAssignmentSchema, phase: z.literal('pending-unreconciled'), admission: z.literal('closed-prerequisites'),
}).strict();
export type PendingMachineCapacityReceipt = z.infer<typeof PendingMachineCapacityReceiptSchema>;
/** Capability request carries no policy, capacity or owner approval supplied by the agent. */
export const PendingMachineCapacityRequestFrameSchema = z.object({
  version: z.literal(2), id: IdentitySchema, kind: z.literal('machine.capacity-policy.request'),
  assignment: MachineAssignmentSchema, credential: z.string().min(32).max(2048),
}).strict();
export type PendingMachineCapacityRequestFrame = z.infer<typeof PendingMachineCapacityRequestFrameSchema>;
export const PendingMachineCapacityDispatchFrameSchema = z.object({
  version: z.literal(2), id: IdentitySchema, kind: z.literal('machine.capacity-policy.pending'),
  credentialEpoch: GenerationSchema, handoff: PendingMachineCapacityHandoffSchema,
}).strict();
export type PendingMachineCapacityDispatchFrame = z.infer<typeof PendingMachineCapacityDispatchFrameSchema>;
export const PendingMachineCapacityInstalledFrameSchema = z.object({
  version: z.literal(2), id: IdentitySchema, kind: z.literal('machine.capacity-policy.installed'), requestId: IdentitySchema,
  assignment: MachineAssignmentSchema, credential: z.string().min(32).max(2048), receipt: PendingMachineCapacityReceiptSchema,
}).strict();
export type PendingMachineCapacityInstalledFrame = z.infer<typeof PendingMachineCapacityInstalledFrameSchema>;
export function pendingMachineCapacityReceipt(handoff: PendingMachineCapacityHandoff): PendingMachineCapacityReceipt {
  const value = PendingMachineCapacityHandoffSchema.parse(handoff);
  return PendingMachineCapacityReceiptSchema.parse({ registrationId: value.registrationId, policyDigest: value.policyDigest,
    configDigest: value.policy.configDigest, assignment: value.policy.assignment,
    phase: 'pending-unreconciled', admission: 'closed-prerequisites' });
}
