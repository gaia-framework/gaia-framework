import { z } from 'zod';
import { CapacityEnsureOperationSchema, MachineCapacityPolicySchema, MachineOperationSchema, IdentitySchema, GenerationSchema,
  WorkspaceConnectionAuthoritySchema, capacityOperationDigest, capacityPolicyReference,
  machineCapacitySpecDigest, type CapacityEnsureOperation, type MachineCapacityPolicy, type MachineOperation,
  type WorkspaceConnectionAuthority } from '@gaia-framework/workspace-machine-protocol';
import type { WorkspaceLifecycleLease } from '../WorkspaceLifecycleLease.js';
import { pendingCapacityUnavailable } from './MachineCapacityRegistration.js';

export interface PendingCapacityEnsureDraft {
  operationId: string; computerId: string; workspaceId: string; userId: string; workspaceGeneration: number;
  profileId: string; profileRevision: string; spec: Extract<MachineOperation, { kind: 'workspace.ensure' }>['spec'];
  lease: WorkspaceLifecycleLease; authority: WorkspaceConnectionAuthority;
}
/** Parse once before any await; no caller-owned object can substitute authority while SQL locks wait. */
export const PendingCapacityEnsureDraftSchema = z.object({
  operationId: IdentitySchema, computerId: IdentitySchema, workspaceId: IdentitySchema, userId: z.string().min(1).max(255),
  workspaceGeneration: GenerationSchema, profileId: z.string().min(1).max(80), profileRevision: z.string().min(1).max(200),
  spec: MachineOperationSchema.options[0].shape.spec,
  lease: z.object({ workspaceId: IdentitySchema, owner: IdentitySchema, generation: z.number().int().min(0).safe() }).strict(),
  authority: WorkspaceConnectionAuthoritySchema,
}).strict();
/** A durable SQL charge and final ciphertext, explicitly not executable admission authority. */
export interface PreparedPendingCapacityIntent {
  operation: CapacityEnsureOperation; state: 'prepared'; admission: 'closed-prerequisites';
  reconciliation: 'protected-all-writer-reconciliation-required'; activation: 'unavailable';
}

export function pendingCapacityOperation(draft: PendingCapacityEnsureDraft, input: MachineCapacityPolicy,
  reservationId: string): CapacityEnsureOperation {
  const policy = MachineCapacityPolicySchema.parse(input);
  assertDemand(draft.spec);
  const assignment = policy.assignment;
  if (draft.computerId !== assignment.computerId || draft.userId !== assignment.userId
    || draft.profileId !== policy.placement.profileId || draft.profileRevision !== policy.placement.profileRevision
    || machineCapacitySpecDigest(draft.spec) !== policy.approvedSpecDigest) throw pendingCapacityUnavailable();
  const request = { version: 2 as const, id: draft.operationId, kind: 'workspace.ensure' as const,
    binding: { ...assignment, workspaceId: draft.workspaceId, workspaceGeneration: draft.workspaceGeneration },
    policy: capacityPolicyReference(policy), reservation: { id: reservationId, ensureOperationId: draft.operationId },
    specDigest: policy.approvedSpecDigest, spec: draft.spec };

  return CapacityEnsureOperationSchema.parse({ ...request, requestDigest: capacityOperationDigest(request) });
}

function assertDemand(spec: PendingCapacityEnsureDraft['spec']): void {
  if (!Number.isSafeInteger(spec.cpuMillis) || spec.cpuMillis <= 0
    || !Number.isSafeInteger(spec.memoryBytes) || spec.memoryBytes <= 0) throw pendingCapacityUnavailable('Capacity demand must be exact positive integers');
}

export function fitsMachineCapacityBudget(total: MachineCapacityPolicy['total'], held: { cpuMillis: bigint; memoryBytes: bigint },
  demand: PendingCapacityEnsureDraft['spec']): boolean {
  return held.cpuMillis + BigInt(demand.cpuMillis) <= BigInt(total.cpuMillis)
    && held.memoryBytes + BigInt(demand.memoryBytes) <= BigInt(total.memoryBytes);
}

export function assertPendingCapacityBudget(total: MachineCapacityPolicy['total'], held: { cpuMillis: bigint; memoryBytes: bigint },
  demand: PendingCapacityEnsureDraft['spec']): void {
  if (!fitsMachineCapacityBudget(total, held, demand)) {
    throw pendingCapacityUnavailable('Machine TOTAL capacity is already held');
  }
}

export const ActiveCapacityRetirementDraftSchema = PendingCapacityEnsureDraftSchema.pick({ operationId: true, computerId: true,
  workspaceId: true, userId: true, workspaceGeneration: true, lease: true }).extend({
    kind: z.enum(['workspace.stop', 'workspace.delete']), fenceThroughGeneration: GenerationSchema,
  }).strict();
export type ActiveCapacityRetirementDraft = z.infer<typeof ActiveCapacityRetirementDraftSchema>;
