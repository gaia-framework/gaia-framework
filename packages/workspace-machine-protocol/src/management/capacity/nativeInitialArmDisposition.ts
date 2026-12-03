import { z } from 'zod';
import { DigestSchema, GenerationSchema, IdentitySchema, MachineAssignmentSchema } from '../bindings.js';
import { MachineCapacityPolicySchema } from './capacity.js';
import { CapacityChallengeHeaderSchema, NativeCapacityPhaseRecordSchema, activeCapacityValueDigest,
  nativeCapacityPhaseBytes } from './activeCapacity.js';
import { machineCapacityPolicyDigest } from '../session/signing.js';
import { createHash } from 'node:crypto';

const release = { releaseId: IdentitySchema, manifestSha256: DigestSchema };
export const NativeInitialDispositionPreviousSchema = z.object({ ...release,
  selectionSha256: DigestSchema, configurationSha256: DigestSchema, configDigest: DigestSchema,
  nativePolicySha256: DigestSchema, serviceSha256: DigestSchema, bootstrapSha256: DigestSchema,
}).strict();
export const NativeInitialDispositionNextSchema = z.object({ ...release,
  configurationSha256: DigestSchema, configDigest: DigestSchema, nativePolicySha256: DigestSchema,
}).strict();
const arm = NativeCapacityPhaseRecordSchema.options[2];
/** Explicit owner intent for ONE expired initial attempt, never a claim of physical writer fencing. */
export const NativeInitialArmDispositionRequestSchema = z.object({ version: z.literal(1), recoveryId: IdentitySchema,
  machineId: IdentitySchema, assignmentGeneration: GenerationSchema,
  expectedComputerRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), nextPolicyId: IdentitySchema,
  original: z.object({ activationId: IdentitySchema, headerSha256: DigestSchema, arm }).strict(),
  previous: NativeInitialDispositionPreviousSchema, next: NativeInitialDispositionNextSchema,
}).strict().superRefine((value, context) => {
  if (value.original.arm.activationId !== value.original.activationId
    || value.original.arm.headerSha256 !== value.original.headerSha256
    || value.original.arm.nativeBirth.policySha256 !== value.previous.nativePolicySha256
    || value.original.arm.nativeBirth.configurationSha256 !== value.previous.configurationSha256
    || value.original.arm.nativeBirth.configDigest !== value.previous.configDigest
    || value.previous.releaseId === value.next.releaseId
    || value.previous.manifestSha256 === value.next.manifestSha256
    || value.previous.configurationSha256 === value.next.configurationSha256
    || value.previous.nativePolicySha256 === value.next.nativePolicySha256
    || value.previous.configDigest === value.next.configDigest) {
    context.addIssue({ code: 'custom', message: 'Initial disposition source or target differs' });
  }
});
export type NativeInitialArmDispositionRequest = z.infer<typeof NativeInitialArmDispositionRequestSchema>;
export const NativeInitialArmDispositionSchema = z.object({ version: z.literal(1),
  profile: z.literal('gaia-initial-native-arm-disposition-v1'), recoveryId: IdentitySchema,
  assignment: MachineAssignmentSchema, computerRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  machineIdentity: z.object({ publicKeySha256: DigestSchema, credentialEpoch: GenerationSchema }).strict(),
  original: z.object({ activationId: IdentitySchema, headerSha256: DigestSchema, armSha256: DigestSchema,
    header: CapacityChallengeHeaderSchema, arm }).strict(),
  previous: NativeInitialDispositionPreviousSchema, next: NativeInitialDispositionNextSchema,
  priorPolicy: MachineCapacityPolicySchema, nextPolicy: MachineCapacityPolicySchema,
  approvedAt: z.iso.datetime(), requestSha256: DigestSchema, state: z.literal('closed-before-sql-commit'),
}).strict().superRefine((value, context) => {
  const original = value.original, prior = value.priorPolicy, next = value.nextPolicy;
  const headerSha256 = phaseDigest({ version: 1, profile: 'gaia-original-native-capacity-phase-v1',
    kind: 'header', activationId: original.activationId, header: original.header });
  const request = { version: 1 as const, recoveryId: value.recoveryId, machineId: value.assignment.machineId,
    assignmentGeneration: value.assignment.assignmentGeneration, expectedComputerRevision: value.computerRevision,
    nextPolicyId: next.id, original: { activationId: original.activationId, headerSha256: original.headerSha256, arm: original.arm },
    previous: value.previous, next: value.next };
  const parsedRequest = NativeInitialArmDispositionRequestSchema.safeParse(request);
  if (original.header.activationId !== original.activationId || original.headerSha256 !== headerSha256
    || original.armSha256 !== phaseDigest(original.arm) || original.arm.headerSha256 !== headerSha256
    || original.arm.activationId !== original.activationId || original.header.rowCount !== 0 || original.header.pageCount !== 0
    || original.arm.pagesSha256 !== activeCapacityValueDigest([])
    || original.arm.heldSetSha256 !== original.header.heldSetSha256
    || activeCapacityValueDigest(original.header.policy) !== activeCapacityValueDigest(prior)
    || original.header.policyDigest !== machineCapacityPolicyDigest(prior)
    || activeCapacityValueDigest(prior.assignment) !== activeCapacityValueDigest(value.assignment)
    || activeCapacityValueDigest(next.assignment) !== activeCapacityValueDigest(value.assignment)
    || prior.revision !== 1 || next.revision !== 1 || prior.id === next.id
    || prior.configDigest !== value.previous.configDigest || next.configDigest !== value.next.configDigest
    || activeCapacityValueDigest(prior.total) !== activeCapacityValueDigest(next.total)
    || activeCapacityValueDigest(prior.placement) !== activeCapacityValueDigest(next.placement)
    || prior.approvedSpecDigest !== next.approvedSpecDigest
    || original.arm.nativeBirth.cgroup.memoryMax !== String(prior.total.memoryBytes)
    || original.arm.nativeBirth.cgroup.cpuMax[0] !== String(BigInt(prior.total.cpuMillis) * 100n)
    || !parsedRequest.success || value.requestSha256 !== activeCapacityValueDigest(parsedRequest.data)) {
    context.addIssue({ code: 'custom', message: 'Initial disposition immutable binding differs' });
  }
});
export type NativeInitialArmDisposition = z.infer<typeof NativeInitialArmDispositionSchema>;
export const NativeInitialDispositionCompletionSchema = z.object({ selectionSha256: DigestSchema,
  serviceSha256: DigestSchema, localCompletionSha256: DigestSchema }).strict();
export type NativeInitialDispositionCompletion = z.infer<typeof NativeInitialDispositionCompletionSchema>;
export function nativeInitialDispositionRequestDigest(input: NativeInitialArmDispositionRequest): string {
  return activeCapacityValueDigest(NativeInitialArmDispositionRequestSchema.parse(input));
}

export function nativeInitialDispositionDigest(input: NativeInitialArmDisposition): string {
  return activeCapacityValueDigest(NativeInitialArmDispositionSchema.parse(input));
}

export function nativeInitialPhaseDigest(input: Parameters<typeof nativeCapacityPhaseBytes>[0]): string { return phaseDigest(input); }

function phaseDigest(input: Parameters<typeof nativeCapacityPhaseBytes>[0]): string {
  return createHash('sha256').update(nativeCapacityPhaseBytes(input)).digest('hex');
}
