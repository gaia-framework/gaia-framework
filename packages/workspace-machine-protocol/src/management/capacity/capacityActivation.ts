import { createHash } from 'node:crypto';
import { z } from 'zod';
import { DigestSchema, GenerationSchema, IdentitySchema, WorkspaceBindingSchema } from '../bindings.js';
import { MachineCapacityPolicySchema } from './capacity.js';
import { machineCapacityPolicyDigest } from '../session/signing.js';

const exactInteger = z.string().regex(/^(0|[1-9][0-9]*)$/).max(40);
export const MachineCapacityInstallationReferenceSchema = z.object({
  installationId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9._-]+$/),
  configurationSha256: DigestSchema, bootstrapAuthoritySha256: DigestSchema,
  bootId: IdentitySchema, invocationId: z.string().regex(/^[a-f0-9]{32}$/),
  pid: z.number().int().positive().safe(), processStartTicks: exactInteger,
  retainedMountIdentity: DigestSchema,
}).strict();
export type MachineCapacityInstallationReference = z.infer<typeof MachineCapacityInstallationReferenceSchema>;

/** SQL supplies every retained hold for the Computer, including older assignments and uncertain outcomes. */
export const MachineCapacityHeldWriterSchema = z.object({
  reservationId: IdentitySchema, ensureOperationId: IdentitySchema, binding: WorkspaceBindingSchema,
  requestDigest: DigestSchema, specDigest: DigestSchema,
  cpuMillis: exactInteger, memoryBytes: exactInteger,
  origin: z.enum(['accepted-v2', 'reconciled-legacy']),
  startPhase: z.enum(['pending', 'provisioning', 'running', 'unknown']),
}).strict().superRefine((value, context) => {
  if (value.cpuMillis === '0' || value.memoryBytes === '0') {
    context.addIssue({ code: 'custom', message: 'Held writer demand must be positive' });
  }
});
export type MachineCapacityHeldWriter = z.infer<typeof MachineCapacityHeldWriterSchema>;

/** A scoped Docker inventory is one input, never a proof of every host writer or admission authority. */
export const MachineCapacityReconciliationSchema = z.object({
  version: z.literal(1), activationId: IdentitySchema, challenge: DigestSchema,
  policy: MachineCapacityPolicySchema, policyDigest: DigestSchema,
  installation: MachineCapacityInstallationReferenceSchema,
  heldWriters: z.array(MachineCapacityHeldWriterSchema).max(8192),
  protectedWorkspaceDigest: DigestSchema, operationJournalDigest: DigestSchema,
  admissionFenceDigest: DigestSchema, resourceReceiptDigest: DigestSchema, storageOwnerDigest: DigestSchema,
  dockerInventoryDigest: DigestSchema,
  writerBoundary: z.literal('host-confinement-not-yet-established'),
  admission: z.literal('closed-prerequisites'),
}).strict().superRefine((value, context) => {
  if (value.policyDigest !== machineCapacityPolicyDigest(value.policy)) {
    context.addIssue({ code: 'custom', message: 'Reconciliation policy digest differs' });
  }
  let previous = '';
  const identities = new Set<string>(), ensures = new Set<string>();
  for (const writer of value.heldWriters) {
    const key = JSON.stringify(writer.binding);
    if (writer.binding.computerId !== value.policy.assignment.computerId
      || writer.binding.userId !== value.policy.assignment.userId
      || writer.reservationId <= previous || identities.has(key) || ensures.has(writer.ensureOperationId)) {
      context.addIssue({ code: 'custom', message: 'Held writer coverage is not canonical and owner-bound' });
    }
    previous = writer.reservationId;
    identities.add(key);
    ensures.add(writer.ensureOperationId);
  }
});
export type MachineCapacityReconciliation = z.infer<typeof MachineCapacityReconciliationSchema>;

/** This increment models an SQL arm request; no transport accepts or manufactures one. It stays closed. */
export const MachineCapacityArmSchema = z.object({
  version: z.literal(1), activationId: IdentitySchema, reconciliationDigest: DigestSchema,
  activationGeneration: GenerationSchema, policyDigest: DigestSchema,
  connection: z.object({
    machineId: IdentitySchema, connectionId: IdentitySchema,
    generation: GenerationSchema, credentialEpoch: GenerationSchema
  }).strict(),
  admission: z.literal('closed-prerequisites'),
}).strict();
export type MachineCapacityArm = z.infer<typeof MachineCapacityArmSchema>;

export function machineCapacityReconciliationDigest(input: MachineCapacityReconciliation): string {
  return createHash('sha256').update(JSON.stringify(MachineCapacityReconciliationSchema.parse(input))).digest('hex');
}

export function assertMachineCapacityArm(input: MachineCapacityReconciliation, inputArm: MachineCapacityArm): void {
  const reconciliation = MachineCapacityReconciliationSchema.parse(input), arm = MachineCapacityArmSchema.parse(inputArm);
  if (arm.activationId !== reconciliation.activationId || arm.policyDigest !== reconciliation.policyDigest
    || arm.reconciliationDigest !== machineCapacityReconciliationDigest(reconciliation)
    || arm.connection.machineId !== reconciliation.policy.assignment.machineId) throw new Error('Capacity arm binding differs');
}
