import { z } from 'zod';
import { DigestSchema, GenerationSchema, IdentitySchema, MachineAssignmentSchema, WorkspaceBindingSchema } from '../bindings.js';
import { MachineOperationSchema, MAX_MACHINE_FRAME_BYTES } from '../session/messages.js';
import { capacityOperationDigest, machineCapacityPolicyDigest, machineCapacitySpecDigest } from '../session/signing.js';
import { WorkspaceConnectionAuthoritySchema } from '../session/workspaceAuthority.js';

/** Separate from v1 NET-free observations. No field here is an approval by itself. */
export const MachineCapacityBudgetSchema = z.object({
  cpuMillis: z.number().int().min(100).max(64_000),
  memoryBytes: z.number().int().min(134_217_728).max(274_877_906_944),
}).strict();
const netFree = z.object({
  cpuMillis: z.number().int().nonnegative().max(64_000),
  memoryBytes: z.number().int().nonnegative().max(274_877_906_944),
}).strict();

export const MachineCapacityPolicySchema = z.object({
  version: z.literal(1), id: IdentitySchema, revision: GenerationSchema,
  assignment: MachineAssignmentSchema, configDigest: DigestSchema,
  total: MachineCapacityBudgetSchema,
  placement: z.object({ profileId: z.string().min(1).max(80), profileRevision: z.string().min(1).max(200) }).strict(),
  approvedSpecDigest: DigestSchema,
}).strict();
export type MachineCapacityPolicy = z.infer<typeof MachineCapacityPolicySchema>;

export const MachineCapacityPolicyReferenceSchema = z.object({
  id: IdentitySchema, revision: GenerationSchema, digest: DigestSchema, configDigest: DigestSchema,
}).strict();
export type MachineCapacityPolicyReference = z.infer<typeof MachineCapacityPolicyReferenceSchema>;

export const MachineCapacityReportSchema = z.object({
  version: z.literal(1), assignment: MachineAssignmentSchema, policy: MachineCapacityPolicyReferenceSchema,
  total: MachineCapacityBudgetSchema, netFree, inventoryWatermark: DigestSchema,
  phase: z.enum(['pending-reconciliation', 'active']),
  // No open-admission value exists until SQL registration/reservation authority is implemented.
  admission: z.literal('closed-prerequisites'),
}).strict().superRefine((report, context) => {
  requireIssue(report.netFree.cpuMillis <= report.total.cpuMillis, context, 'NET-free CPU exceeds total');
  requireIssue(report.netFree.memoryBytes <= report.total.memoryBytes, context, 'NET-free memory exceeds total');
});
export type MachineCapacityReport = z.infer<typeof MachineCapacityReportSchema>;

const envelope = { version: z.literal(2), id: IdentitySchema, binding: WorkspaceBindingSchema, requestDigest: DigestSchema };
const ensure = z.object({
  ...envelope, kind: z.literal('workspace.ensure'),
  policy: MachineCapacityPolicyReferenceSchema,
  // Original accepted ensure identity survives an independently authorized retry ID for the same hold.
  reservation: z.object({ id: IdentitySchema, ensureOperationId: IdentitySchema }).strict(),
  specDigest: DigestSchema, spec: MachineOperationSchema.options[0].shape.spec,
}).strict();
export const CapacityEnsureOperationSchema = ensure.superRefine((operation, context) => {
  requireIssue(operation.specDigest === machineCapacitySpecDigest(operation.spec), context, 'Ensure spec digest differs');
  requireIssue(operation.requestDigest === capacityOperationDigest(unsigned(operation)), context, 'Ensure request digest differs');
});
export type CapacityEnsureOperation = z.infer<typeof CapacityEnsureOperationSchema>;

export const MachineCapacityRetirementTargetSchema = z.object({
  reservationId: IdentitySchema, ensureOperationId: IdentitySchema,
  workspaceGeneration: GenerationSchema, specDigest: DigestSchema,
}).strict();
const targets = z.array(MachineCapacityRetirementTargetSchema).min(1).max(64);
const retire = z.object({
  ...envelope, kind: z.enum(['workspace.stop', 'workspace.delete']),
  policy: MachineCapacityPolicyReferenceSchema, fenceThroughGeneration: GenerationSchema, retirements: targets,
}).strict();
export const CapacityRetirementOperationSchema = retire.superRefine((operation, context) => {
  validateCoverage(operation, context);
  requireIssue(operation.requestDigest === capacityOperationDigest(unsigned(operation)), context, 'Retirement request digest differs');
});
export type CapacityRetirementOperation = z.infer<typeof CapacityRetirementOperationSchema>;
export const CapacityMachineOperationSchema = z.union([CapacityEnsureOperationSchema, CapacityRetirementOperationSchema]);
export type CapacityMachineOperation = z.infer<typeof CapacityMachineOperationSchema>;

const receipt = z.object({ binding: WorkspaceBindingSchema, digest: DigestSchema }).strict();
const retirementProof = z.object({
  version: z.literal(1), operationId: IdentitySchema, requestDigest: DigestSchema,
  action: z.enum(['workspace.stop', 'workspace.delete']), binding: WorkspaceBindingSchema,
  policy: MachineCapacityPolicyReferenceSchema, fenceThroughGeneration: GenerationSchema, retirements: targets,
  admissionReceipt: receipt,
  resourceReceipt: receipt.extend({
    coverage: z.literal('workspace-absence'), removed: z.array(z.object({
      id: z.string().regex(/^[a-f0-9]{64}$/), role: z.enum(['supervisor', 'workload']),
      pid: z.literal(0), exitCode: z.number().int().min(0).max(255),
    }).strict()).max(128)
  }).strict(),
}).strict();
export const MachineCapacityRetirementProofSchema = retirementProof.superRefine((proof, context) => {
  validateCoverage(proof, context);
  validateReceiptBindings(proof, context);
});
export type MachineCapacityRetirementProof = z.infer<typeof retirementProof>;

/** Current lifecycle lease generation is deliberately not substituted for retired writer generation. */
export function assertMachineCapacityRetirementProof(input: CapacityRetirementOperation, inputProof: MachineCapacityRetirementProof): void {
  const operation = CapacityRetirementOperationSchema.parse(input), proof = MachineCapacityRetirementProofSchema.parse(inputProof);
  if (proof.operationId !== operation.id || proof.requestDigest !== operation.requestDigest || proof.action !== operation.kind
    || !equal(proof.binding, operation.binding) || !equal(proof.policy, operation.policy)
    || proof.fenceThroughGeneration !== operation.fenceThroughGeneration || !equal(proof.retirements, operation.retirements)) {
    throw new Error('Capacity retirement proof does not match its accepted operation');
  }
}

const observation = z.object({
  operationId: IdentitySchema, requestDigest: DigestSchema,
  state: z.enum(['accepted', 'running', 'stopped', 'deleted', 'outcome_unknown', 'rejected']),
  code: z.enum(['ok', 'stale_generation', 'binding_conflict', 'storage_unavailable', 'image_rejected',
    'operation_conflict', 'capacity_unavailable', 'internal_error']).optional(),
  retirementProof: MachineCapacityRetirementProofSchema.optional(),
}).strict();
export const CapacityOperationObservationSchema = observation.superRefine((value, context) => {
  const terminal = value.state === 'stopped' || value.state === 'deleted';
  requireIssue(terminal === Boolean(value.retirementProof), context, 'Only terminal retirement carries proof');
  if (value.retirementProof) validateObservationProof(value, context);
});

const credentials = z.string().min(32).max(2048);
const observationFrame = z.object({
  version: z.literal(2), id: IdentitySchema, kind: z.literal('operation.observed'),
  assignment: MachineAssignmentSchema, credential: credentials, observation: CapacityOperationObservationSchema,
}).strict().superRefine((frame, context) => {
  const proof = frame.observation.retirementProof;
  if (proof) requireIssue(sameAssignment(frame.assignment, proof.binding), context, 'Observation belongs to another assignment');
});
export const MachineCapacityReportFrameSchema = z.object({
  version: z.literal(2), id: IdentitySchema,
  kind: z.literal('machine.capacity-report'), credential: credentials, report: MachineCapacityReportSchema
}).strict();
export type MachineCapacityReportFrame = z.infer<typeof MachineCapacityReportFrameSchema>;
export const CapacityAgentFrameSchema = z.union([MachineCapacityReportFrameSchema, observationFrame]);
export const CapacityServerFrameSchema = z.object({
  version: z.literal(2), id: IdentitySchema,
  kind: z.literal('operation.dispatch'), credentialEpoch: GenerationSchema,
  operation: CapacityMachineOperationSchema, authority: WorkspaceConnectionAuthoritySchema.optional(),
}).strict().superRefine((frame, context) => {
  if (frame.operation.kind === 'workspace.ensure') {
    requireIssue(Boolean(frame.authority), context, 'Ensure requires supervisor authority');
    if (frame.authority) validateSupervisorAuthority(frame.operation, frame.authority, context);
  } else requireIssue(frame.authority === undefined, context, 'Retirement cannot carry supervisor authority');
});

export function parseCapacityAgentFrame(text: string): z.infer<typeof CapacityAgentFrameSchema> {
  return parseFrame(text, CapacityAgentFrameSchema);
}

export function parseCapacityServerFrame(text: string): z.infer<typeof CapacityServerFrameSchema> {
  return parseFrame(text, CapacityServerFrameSchema);
}

export function capacityPolicyReference(policy: MachineCapacityPolicy): MachineCapacityPolicyReference {
  const value = MachineCapacityPolicySchema.parse(policy);
  return { id: value.id, revision: value.revision, digest: machineCapacityPolicyDigest(value), configDigest: value.configDigest };
}

function parseFrame<T>(text: string, schema: z.ZodType<T>): T {
  if (Buffer.byteLength(text) > MAX_MACHINE_FRAME_BYTES) throw new Error('Capacity management frame exceeds limit');
  try { return schema.parse(JSON.parse(text) as unknown); }
  catch { throw new Error('Invalid capacity management frame'); }
}

function requireIssue(value: boolean, context: z.RefinementCtx, message: string): void {
  if (!value) context.addIssue({ code: 'custom', message });
}

function unsigned<T extends { requestDigest: string }>(value: T): Omit<T, 'requestDigest'> {
  const { requestDigest: _digest, ...request } = value;
  return request;
}

function equal(left: unknown, right: unknown): boolean { return JSON.stringify(left) === JSON.stringify(right); }

function sameAssignment(left: z.infer<typeof MachineAssignmentSchema>, right: z.infer<typeof MachineAssignmentSchema>): boolean {
  return left.machineId === right.machineId && left.computerId === right.computerId && left.userId === right.userId
    && left.assignmentGeneration === right.assignmentGeneration;
}

function sameWorkspace(left: z.infer<typeof WorkspaceBindingSchema>, right: z.infer<typeof WorkspaceBindingSchema>): boolean {
  return sameAssignment(left, right) && left.workspaceId === right.workspaceId;
}

function validateCoverage(value: {
  binding: z.infer<typeof WorkspaceBindingSchema>; fenceThroughGeneration: number;
  retirements: z.infer<typeof targets>
}, context: z.RefinementCtx): void {
  requireIssue(value.binding.workspaceGeneration <= value.fenceThroughGeneration, context, 'Requested writer exceeds admission fence');
  const ids = new Set<string>(), ensures = new Set<string>(), generations = new Set<number>();
  for (const target of value.retirements) {
    requireIssue(target.workspaceGeneration <= value.fenceThroughGeneration, context, 'Retired writer exceeds admission fence');
    requireIssue(!ids.has(target.reservationId) && !ensures.has(target.ensureOperationId) && !generations.has(target.workspaceGeneration),
      context, 'Retirement targets must be unique');
    ids.add(target.reservationId);
    ensures.add(target.ensureOperationId);
    generations.add(target.workspaceGeneration);
  }
}

function validateReceiptBindings(proof: MachineCapacityRetirementProof, context: z.RefinementCtx): void {
  requireIssue(sameWorkspace(proof.binding, proof.admissionReceipt.binding), context, 'Admission receipt belongs to another workspace');
  requireIssue(sameWorkspace(proof.binding, proof.resourceReceipt.binding), context, 'Resource receipt belongs to another workspace');
  requireIssue(proof.admissionReceipt.binding.workspaceGeneration === proof.fenceThroughGeneration, context, 'Admission coverage differs');
  requireIssue(proof.resourceReceipt.binding.workspaceGeneration <= proof.fenceThroughGeneration, context, 'Resource generation exceeds fence');
  const ids = proof.resourceReceipt.removed.map(item => item.id);
  requireIssue(new Set(ids).size === ids.length, context, 'Resource receipt contains duplicate container identity');
}

function validateObservationProof(value: z.infer<typeof observation>, context: z.RefinementCtx): void {
  const proof = value.retirementProof!;
  requireIssue(proof.operationId === value.operationId && proof.requestDigest === value.requestDigest, context, 'Observation proof identity differs');
  requireIssue((value.state === 'deleted') === (proof.action === 'workspace.delete'), context, 'Observation terminal action differs');
}

function validateSupervisorAuthority(operation: CapacityEnsureOperation, authority: z.infer<typeof WorkspaceConnectionAuthoritySchema>, context: z.RefinementCtx): void {
  requireIssue(authority.workspaceId === operation.binding.workspaceId && authority.generation === operation.binding.workspaceGeneration,
    context, 'Supervisor authority differs from capacity ensure');
}
