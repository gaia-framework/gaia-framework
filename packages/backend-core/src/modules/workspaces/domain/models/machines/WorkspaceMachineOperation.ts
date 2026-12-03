import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  ActiveCapacityRetirementOperationSchema, activeCapacityValueDigest,
  type ActiveCapacityRetirementOperation, type AgentToServer, type MachineOperation,
  type ActiveCapacityOperation, type ActiveCapacityObservation,
} from '@gaia-framework/workspace-machine-protocol';
import type { WorkspaceLifecycleLease } from '../WorkspaceLifecycleLease.js';

export type MachineOperationObservation = Pick<Extract<AgentToServer, { kind: 'operation.observed' }>,
  'operationId' | 'requestDigest' | 'state' | 'code'>;
export interface WorkspaceMachineOperationRecord {
  operation: MachineOperation;
  lifecycleLease?: WorkspaceLifecycleLease;
  protectedAuthority?: string;
  state: 'prepared' | MachineOperationObservation['state'];
  code?: MachineOperationObservation['code'];
  createdAt: Date;
  updatedAt: Date;
}

export interface ActiveWorkspaceMachineOperationRecord {
  operation: ActiveCapacityOperation; lifecycleLease?: WorkspaceLifecycleLease; protectedAuthority?: string;
  state: 'prepared' | ActiveCapacityObservation['state']; code?: ActiveCapacityObservation['code'];
  createdAt: Date; updatedAt: Date;
}
export type DispatchableWorkspaceMachineOperationRecord = WorkspaceMachineOperationRecord | ActiveWorkspaceMachineOperationRecord;

// Independent DATA inspection only; no credential, private authority or native grant is exposed.
const nativeIdentity = z.string().check(z.uuid());
const nativeDigest = z.string().regex(/^[a-f0-9]{64}$/);
const nativeGeneration = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const nativeRetirementEnvelope = { version: z.literal(1),
  profile: z.literal('gaia-owned-native-workspace-retirement-observation-v1'), workspaceId: nativeIdentity };
export const NativeWorkspaceRetirementObservationSchema = z.discriminatedUnion('state', [
  z.object({ ...nativeRetirementEnvelope, state: z.literal('pending') }).strict(),
  z.object({ ...nativeRetirementEnvelope, state: z.literal('observed'), parentRunId: nativeIdentity, computerId: nativeIdentity,
    workspaceGeneration: nativeGeneration, retainedGeneration: nativeGeneration,
    expectedRunnerId: z.string().regex(/^gaia-workspace-[a-f0-9-]{36}-[1-9][0-9]{0,15}$/).max(68),
    operation: ActiveCapacityRetirementOperationSchema,
    retirement: z.object({ semanticSha256: nativeDigest, targetsSha256: nativeDigest }).strict(),
    transport: z.object({ invocationId: nativeIdentity, targetId: nativeIdentity, action: z.literal('machine.operation'),
      idempotencyKey: nativeIdentity, requestHash: nativeDigest, resultHash: nativeDigest, ownerGeneration: nativeGeneration,
      deadlineAt: z.iso.datetime(), completedAt: z.iso.datetime() }).strict(),
    reservations: z.array(z.object({ reservationId: nativeIdentity, ensureOperationId: nativeIdentity,
      workspaceGeneration: nativeGeneration, specDigest: nativeDigest, retirementOperationId: nativeIdentity,
      retirementRequestDigest: nativeDigest, releasedAt: z.iso.datetime() }).strict()).max(64),
  }).strict(),
 ]).superRefine((value, context) => {
  if (value.state === 'pending') return;
  const operation = value.operation;
  const agrees = operation.kind === 'workspace.stop' && operation.binding.workspaceId === value.workspaceId
    && operation.binding.computerId === value.computerId && operation.binding.workspaceGeneration === value.retainedGeneration
    && value.retainedGeneration === value.workspaceGeneration + 1 && operation.fenceThroughGeneration === value.retainedGeneration
    && value.expectedRunnerId === `gaia-workspace-${value.workspaceId}-${value.workspaceGeneration}`
    && value.transport.invocationId === operation.id && value.transport.idempotencyKey === operation.id
    && value.transport.targetId === operation.binding.machineId
    && value.transport.requestHash === nativeWorkspaceRetirementRequestHash(operation)
    && value.transport.resultHash === nativeWorkspaceRetirementResultHash(operation)
    && value.retirement.targetsSha256 === activeCapacityValueDigest(operation.retirements)
    && value.reservations.length === operation.retirements.length
    && operation.retirements.some(target => target.workspaceGeneration === value.workspaceGeneration)
    && value.reservations.every((row, index) => {
      const target = operation.retirements[index];
      return row.reservationId === target.reservationId && row.ensureOperationId === target.ensureOperationId
        && row.workspaceGeneration === target.workspaceGeneration && row.workspaceGeneration <= value.workspaceGeneration
        && row.specDigest === target.specDigest && row.retirementOperationId === operation.id
        && row.retirementRequestDigest === operation.requestDigest
        && Date.parse(row.releasedAt) <= Date.parse(value.transport.completedAt);
    }) && Date.parse(value.transport.completedAt) <= Date.parse(value.transport.deadlineAt);
  if (!agrees) context.addIssue({ code: 'custom', message: 'Complete original native retirement/transport associations differ' });
});
/** Exact historical LocalSocketInvocationRouter recipes; these hashes grant no authority. */
export function nativeWorkspaceRetirementRequestHash(operation: ActiveCapacityRetirementOperation): string {
  return createHash('sha256').update(JSON.stringify({ targetId: operation.binding.machineId, action: 'machine.operation',
    payload: { operationId: operation.id } })).digest('hex');
}

export function nativeWorkspaceRetirementResultHash(operation: ActiveCapacityRetirementOperation): string {
  return createHash('sha256').update(JSON.stringify({ operationId: operation.id, requestDigest: operation.requestDigest,
    state: 'stopped', code: 'ok' })).digest('hex');
}


export type NativeWorkspaceRetirementObservation = z.infer<typeof NativeWorkspaceRetirementObservationSchema>;
