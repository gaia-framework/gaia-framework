import { z } from 'zod';
import { GenerationSchema, IdentitySchema, MachineAssignmentSchema } from '../bindings.js';
import { MachineCapacityReportSchema } from '../capacity/capacity.js';

export const MACHINE_CHANNEL_VERSION = 3 as const;
export const MACHINE_NATIVE_SUBPROTOCOL = 'gaia.machine.v3' as const;
// Both roles use the same fenced session frames. Only native-capacity sessions may enter the handover protocol.
export const MACHINE_MANAGEMENT_SUBPROTOCOL = 'gaia.machine.management.v3' as const;

export const MACHINE_HANDOVER_MAXIMUM_MS = 5000;
export const MACHINE_HANDOVER_OBSERVATION_MAXIMUM_MS = 1000;

export const MachineChannelIdentitySchema = IdentitySchema.transform(value => value.toLowerCase());
export const MachineChannelNonceSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const MachineChannelCredentialSchema = z.string().min(32).max(2048);
export const MachineChannelDateSchema = z.string().datetime({ precision: 3 }).refine(value => Number.isFinite(Date.parse(value)));
export const MachineChannelAudienceSchema = z.string().url().max(2048).refine(value => {
  try {
    const url = new URL(value);
    return url.protocol === 'wss:' && !url.username && !url.password && !url.search && !url.hash;
  }
  catch { return false; }
});
export const MachineChannelPublicKeySchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const MachineChannelSignatureSchema = z.string().regex(/^[A-Za-z0-9_-]{86}$/);
export const MachineChannelAssignmentSchema = MachineAssignmentSchema.extend({
  machineId: MachineChannelIdentitySchema, computerId: MachineChannelIdentitySchema,
}).strict();
export const MachineChannelConnectionFenceSchema = z.object({
  machineId: MachineChannelIdentitySchema, connectionId: MachineChannelIdentitySchema, generation: GenerationSchema,
}).strict();
export type MachineChannelConnectionFence = z.infer<typeof MachineChannelConnectionFenceSchema>;
export type MachineChannelAssignment = z.infer<typeof MachineChannelAssignmentSchema>;

export const machineChannelHandoverShape = {
  handoverId: MachineChannelIdentitySchema, assignment: MachineChannelAssignmentSchema, credentialEpoch: GenerationSchema,
  predecessor: MachineChannelConnectionFenceSchema, candidate: MachineChannelConnectionFenceSchema,
};
export const MachineChannelHandoverBindingSchema = z.object(machineChannelHandoverShape).strict().superRefine(refineMachineChannelHandover);
export type MachineChannelHandoverBinding = z.infer<typeof MachineChannelHandoverBindingSchema>;

/** Proposed fences identify the preparation only; this schema grants no SQL head authority. */
export function refineMachineChannelHandover(value: {
  assignment: MachineChannelAssignment; predecessor: MachineChannelConnectionFence; candidate: MachineChannelConnectionFence;
}, context: z.RefinementCtx): void {
  if (value.predecessor.machineId !== value.assignment.machineId || value.candidate.machineId !== value.assignment.machineId) {
    context.addIssue({ code: 'custom', message: 'Handover machine binding differs' });
  }
  if (value.predecessor.connectionId === value.candidate.connectionId
    || !Number.isSafeInteger(value.predecessor.generation + 1)
    || value.candidate.generation !== value.predecessor.generation + 1) {
    context.addIssue({ code: 'custom', message: 'Handover successor fence differs' });
  }
}

export const MachineChannelCapacityObservationSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('legacy-net-free'),
    availableCpuMillis: z.number().int().nonnegative().max(64_000),
    availableMemoryBytes: z.number().int().nonnegative().max(274_877_906_944), storageReady: z.boolean(),
  }).strict(),
  z.object({ kind: z.literal('closed-capacity'), report: MachineCapacityReportSchema }).strict(),
]);
export type MachineChannelCapacityObservation = z.infer<typeof MachineChannelCapacityObservationSchema>;

export const machineChannelEnvelope = { version: z.literal(MACHINE_CHANNEL_VERSION), id: MachineChannelIdentitySchema };
export const machineChannelCredentialFields = {
  credential: MachineChannelCredentialSchema, connection: MachineChannelConnectionFenceSchema,
  assignment: MachineChannelAssignmentSchema, credentialEpoch: GenerationSchema,
};

export function sameMachineChannelAssignment(one: MachineChannelAssignment, two: MachineChannelAssignment): boolean {
  return one.machineId.toLowerCase() === two.machineId.toLowerCase() && one.computerId.toLowerCase() === two.computerId.toLowerCase()
    && one.userId === two.userId && one.assignmentGeneration === two.assignmentGeneration;
}
export function sameMachineChannelConnection(left: MachineChannelConnectionFence, right: MachineChannelConnectionFence): boolean {
  return left.machineId === right.machineId && left.connectionId === right.connectionId && left.generation === right.generation;
}
