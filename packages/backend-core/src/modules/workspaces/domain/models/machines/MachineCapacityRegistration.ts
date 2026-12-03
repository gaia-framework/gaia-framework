import { z } from 'zod';
import { DigestSchema, GenerationSchema, IdentitySchema, MachineCapacityBudgetSchema, MachineCapacityPolicySchema,
  MachineOperationSchema, machineCapacityPolicyDigest, machineCapacitySpecDigest } from '@gaia-framework/workspace-machine-protocol';
import type { Computer } from '../../../../../shared/domain/models/workspaces/Computer.js';
import type { WorkspaceExecutionProfile } from '../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';

/** Explicit owner approval only; no report, inventory, activation or dispatch authority is accepted. */
export const MachineCapacityApprovalRequestSchema = z.object({
  policyId: IdentitySchema, computerId: IdentitySchema, machineId: IdentitySchema,
  assignmentGeneration: GenerationSchema, expectedComputerRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  configDigest: DigestSchema, total: MachineCapacityBudgetSchema,
}).strict();
export type MachineCapacityApprovalRequest = z.infer<typeof MachineCapacityApprovalRequestSchema>;
export const PendingMachineCapacityApprovalSchema = z.object({
  version: z.literal(1), kind: z.literal('owner-approved-pending-capacity-policy'),
  approvedBy: z.string().min(1).max(255), computerRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  provider: z.literal('docker'), policy: MachineCapacityPolicySchema, policyDigest: DigestSchema,
}).strict().superRefine((approval, context) => {
  if (approval.approvedBy !== approval.policy.assignment.userId || approval.policy.revision !== 1
    || approval.policyDigest !== machineCapacityPolicyDigest(approval.policy)) {
    context.addIssue({ code: 'custom', message: 'Pending capacity approval binding differs' });
  }
});
export type PendingMachineCapacityApproval = z.infer<typeof PendingMachineCapacityApprovalSchema>;
export interface PendingMachineCapacityRegistration {
  id: string; phase: 'pending'; admission: 'closed-prerequisites'; inventoryVerified: false;
  approval: PendingMachineCapacityApproval; createdAt: Date;
}
export const PENDING_CAPACITY_INVENTORY = Object.freeze({ version: 1, status: 'awaiting-protected-reconciliation' });

export function approvePendingMachineCapacity(actor: string, computer: Computer, profile: WorkspaceExecutionProfile,
  input: MachineCapacityApprovalRequest): PendingMachineCapacityApproval {
  const request = MachineCapacityApprovalRequestSchema.parse(input);
  assertSavedApproval(actor, computer, profile, request);
  const spec = machineWorkspaceSpec(profile);
  if (request.total.cpuMillis < spec.cpuMillis || request.total.memoryBytes < spec.memoryBytes) throw pendingCapacityUnavailable();
  const policy = MachineCapacityPolicySchema.parse({ version: 1, id: request.policyId, revision: 1,
    assignment: { computerId: computer.id, machineId: request.machineId, userId: actor, assignmentGeneration: computer.assignmentGeneration },
    configDigest: request.configDigest, total: request.total,
    placement: { profileId: profile.id, profileRevision: profile.revision }, approvedSpecDigest: machineCapacitySpecDigest(spec) });

  return PendingMachineCapacityApprovalSchema.parse({ version: 1, kind: 'owner-approved-pending-capacity-policy',
    approvedBy: actor, computerRevision: computer.revision, provider: profile.provider, policy, policyDigest: machineCapacityPolicyDigest(policy) });
}

function assertSavedApproval(actor: string, computer: Computer, profile: WorkspaceExecutionProfile, request: MachineCapacityApprovalRequest): void {
  const actual = [computer.id, computer.userId, computer.revision, computer.assignmentGeneration];
  const expected = [request.computerId, actor, request.expectedComputerRevision, request.assignmentGeneration];
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw pendingCapacityUnavailable();
  if (!profile.machine || profile.provider !== 'docker' || profile.machine.guiProfile === 'gui-v1') throw pendingCapacityUnavailable();
  const saved = computer.placement;
  if (saved.profileId !== profile.id || saved.profileRevision !== profile.revision || saved.provider !== profile.provider) throw pendingCapacityUnavailable();
}

export function pendingCapacityRegistrationReference(approval: PendingMachineCapacityApproval) {
  return { version: 1, kind: 'pending-owner-approval', registrationId: approval.policy.id, policyDigest: approval.policyDigest };
}

export class PendingMachineCapacityUnavailableError extends Error {
  constructor(message = 'Pending machine capacity registration is unavailable') { super(message); }
}

export function pendingCapacityUnavailable(message?: string): Error { return new PendingMachineCapacityUnavailableError(message); }

/** The immutable operator policy is the only source of machine workspace GUI selection. */
export function machineWorkspaceSpec(profile: WorkspaceExecutionProfile, requestedGui = true) {
  const machine = profile.machine;
  if (!machine || profile.provider !== 'docker' || profile.capabilities.gui !== (machine.guiProfile === 'gui-v1')) {
    throw new Error('Machine workspace GUI policy conflicts');
  }
  return MachineOperationSchema.options[0].shape.spec.parse({ supervisorImage: machine.supervisorImage,
    workloadImage: machine.workloadImage, gui: machine.guiProfile === 'gui-v1' && (!profile.hosted || requestedGui),
    cpuMillis: machine.cpuMillis, memoryBytes: machine.memoryBytes });
}
