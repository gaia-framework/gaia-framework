import { z } from 'zod';
import { createHash } from 'node:crypto';
import { GenerationSchema, IdentitySchema } from '../bindings.js';
import { WorkspacePerformanceSamplesSchema, MachineFrameError, MachineOperationSchema, MachineOperationObservationSchema, MAX_MACHINE_FRAME_BYTES } from './messages.js';
import { operationDigest } from './signing.js';
import { WorkspaceConnectionAuthoritySchema } from './workspaceAuthority.js';
import { PendingMachineCapacityHandoffSchema, PendingMachineCapacityReceiptSchema } from '../capacity/pendingCapacityPolicy.js';
import { NativeInitialArmDispositionSchema, NativeInitialDispositionCompletionSchema } from '../capacity/nativeInitialArmDisposition.js';
import { MachineCapacityReportSchema } from '../capacity/capacity.js';
import { MACHINE_NATIVE_SUBPROTOCOL, MachineChannelAssignmentSchema, MachineChannelAudienceSchema, MachineChannelCapacityObservationSchema,
  MachineChannelConnectionFenceSchema, MachineChannelCredentialSchema, MachineChannelDateSchema, MachineChannelIdentitySchema,
  MachineChannelNonceSchema, MachineChannelPublicKeySchema, MachineChannelSignatureSchema, machineChannelCredentialFields,
  machineChannelEnvelope, machineChannelHandoverShape, refineMachineChannelHandover, sameMachineChannelAssignment,
  type MachineChannelAssignment, type MachineChannelConnectionFence } from './machineChannelFields.js';

const proof = { machineId: IdentitySchema, publicKey: MachineChannelPublicKeySchema,
  nonce: MachineChannelNonceSchema, signature: MachineChannelSignatureSchema };
// Sole admission keeps the exact existing v1 proof values/bytes, including its machineId spelling.
export const MachineChannelEnrollFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.enroll'), ...proof,
  enrollmentToken: MachineChannelCredentialSchema, architecture: z.enum(['linux/amd64', 'linux/arm64']), agentVersion: z.string().min(1).max(80),
}).strict();
export const MachineChannelAuthenticateFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.authenticate'), ...proof }).strict();
export const MachineChannelRotateFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.rotate'), ...proof,
  newPublicKey: MachineChannelPublicKeySchema, newSignature: MachineChannelSignatureSchema,
}).strict();
export const MachineChannelChallengeFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.challenge'),
  nonce: MachineChannelNonceSchema, expiresAt: MachineChannelDateSchema, serverAudience: MachineChannelAudienceSchema, connectionId: MachineChannelIdentitySchema,
}).strict();
export const MachineChannelAuthorizedFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.authorized'),
  ...machineChannelCredentialFields, workspacePerformance: z.literal(1).optional(), expiresAt: MachineChannelDateSchema,
}).strict().superRefine(refineCredentialBinding);
export const MachineChannelRejectedFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.rejected'),
  code: z.enum(['unauthorized', 'expired', 'revoked', 'unsupported_protocol', 'invalid_message', 'unavailable','host_reentry_required']),
}).strict();
export const MachineChannelHeartbeatFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.heartbeat'),
  ...machineChannelCredentialFields, availableCpuMillis: z.number().int().nonnegative().max(64_000),
  availableMemoryBytes: z.number().int().nonnegative().max(274_877_906_944), storageReady: z.boolean(), workspacePerformance: WorkspacePerformanceSamplesSchema.optional(),
}).strict().superRefine(refineCredentialBinding);
export const MachineChannelCapacityReportFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.capacity-report'),
  ...machineChannelCredentialFields, report: MachineCapacityReportSchema,
}).strict().superRefine((frame, context) => {
  refineCredentialBinding(frame, context);
  if (!sameMachineChannelAssignment(frame.assignment, frame.report.assignment)) issue(context, 'Capacity report assignment differs');
});
export const MachineChannelCapacityPolicyRequestFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.capacity-policy.request'),
  ...machineChannelCredentialFields,
}).strict().superRefine(refineCredentialBinding);
export const MachineChannelCapacityPolicyPendingFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.capacity-policy.pending'),
  connection: MachineChannelConnectionFenceSchema, credentialEpoch: GenerationSchema, handoff: PendingMachineCapacityHandoffSchema,
}).strict().superRefine((frame, context) => {
  if (frame.connection.machineId !== frame.handoff.policy.assignment.machineId.toLowerCase()) issue(context, 'Pending policy machine differs');
});
export const MachineChannelCapacityPolicyInstalledFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.capacity-policy.installed'),
  ...machineChannelCredentialFields, requestId: MachineChannelIdentitySchema, receipt: PendingMachineCapacityReceiptSchema,
}).strict().superRefine((frame, context) => {
  refineCredentialBinding(frame, context);
  if (!sameMachineChannelAssignment(frame.assignment, frame.receipt.assignment)) issue(context, 'Pending receipt assignment differs');
});
export const MachineChannelOperationDispatchFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('operation.dispatch'),
  connection: MachineChannelConnectionFenceSchema, credentialEpoch: GenerationSchema, commitId: MachineChannelIdentitySchema.nullable(),
  operation: MachineOperationSchema, authority: WorkspaceConnectionAuthoritySchema.optional(),
}).strict().superRefine((frame, context) => {
  if (frame.connection.machineId !== frame.operation.binding.machineId.toLowerCase()) issue(context, 'Dispatch machine differs');
  const { requestDigest, ...request } = frame.operation;
  if (operationDigest(request) !== requestDigest) issue(context, 'Dispatch request digest differs');
  if (frame.authority && (frame.operation.kind !== 'workspace.ensure'
    || frame.authority.workspaceId !== frame.operation.binding.workspaceId
    || frame.authority.generation !== frame.operation.binding.workspaceGeneration)) issue(context, 'Dispatch authority differs');
});
export const MachineChannelOperationObservedFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('operation.observed'),
  ...machineChannelCredentialFields, ...MachineOperationObservationSchema.shape,
}).strict().superRefine(refineCredentialBinding);

export const MachineChannelRenewalPrepareFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.renew.prepare'),
  handoverId: MachineChannelIdentitySchema, assignment: MachineChannelAssignmentSchema, credentialEpoch: GenerationSchema,
  predecessor: MachineChannelConnectionFenceSchema, candidateConnectionId: MachineChannelIdentitySchema,
  predecessorCredential: MachineChannelCredentialSchema, machineId: MachineChannelIdentitySchema,
  publicKey: MachineChannelPublicKeySchema, nonce: MachineChannelNonceSchema, signature: MachineChannelSignatureSchema,
}).strict().superRefine((frame, context) => {
  if (frame.machineId !== frame.assignment.machineId || frame.predecessor.machineId !== frame.machineId) issue(context, 'Renewal subject differs');
  if (frame.predecessor.connectionId === frame.candidateConnectionId || !Number.isSafeInteger(frame.predecessor.generation + 1)) issue(context, 'Renewal candidate differs');
});
export const MachineChannelRenewalPreparedFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.renew.prepared'),
  ...machineChannelHandoverShape, credential: MachineChannelCredentialSchema, expiresAt: MachineChannelDateSchema, prepareExpiresAt: MachineChannelDateSchema,
}).strict().superRefine((frame, context) => {
  refineMachineChannelHandover(frame, context);
  if (Date.parse(frame.prepareExpiresAt) > Date.parse(frame.expiresAt)) issue(context, 'Preparation exceeds credential expiry');
});
export const MachineChannelRenewalReadyFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.renew.ready'),
  ...machineChannelHandoverShape, credential: MachineChannelCredentialSchema,
}).strict().superRefine(refineMachineChannelHandover);
export const MachineChannelRenewalBarrierFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.renew.barrier'),
  ...machineChannelHandoverShape, barrierId: MachineChannelIdentitySchema,
}).strict().superRefine(refineMachineChannelHandover);
export const MachineChannelRenewalDrainedFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.renew.drained'),
  ...machineChannelHandoverShape, credential: MachineChannelCredentialSchema, barrierId: MachineChannelIdentitySchema,
}).strict().superRefine(refineMachineChannelHandover);
export const MachineChannelRenewalArmFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.renew.arm'),
  ...machineChannelHandoverShape, barrierId: MachineChannelIdentitySchema, drainReceiptId: MachineChannelIdentitySchema,
  observationNonce: MachineChannelNonceSchema, observationExpiresAt: MachineChannelDateSchema,
}).strict().superRefine(refineMachineChannelHandover);
export const MachineChannelRenewalArmedFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.renew.armed'),
  ...machineChannelHandoverShape, credential: MachineChannelCredentialSchema, barrierId: MachineChannelIdentitySchema,
  drainReceiptId: MachineChannelIdentitySchema, observationNonce: MachineChannelNonceSchema, observation: MachineChannelCapacityObservationSchema,
}).strict().superRefine((frame, context) => {
  refineMachineChannelHandover(frame, context);
  if (frame.observation.kind === 'closed-capacity' && !sameMachineChannelAssignment(frame.assignment, frame.observation.report.assignment)) {
    issue(context, 'Armed capacity assignment differs');
  }
});
export const MachineChannelRenewalPromotedFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.renew.promoted'),
  ...machineChannelHandoverShape, barrierId: MachineChannelIdentitySchema, commitId: MachineChannelIdentitySchema,
  committedAt: MachineChannelDateSchema, expiresAt: MachineChannelDateSchema,
}).strict().superRefine((frame, context) => {
  refineMachineChannelHandover(frame, context);
  if (Date.parse(frame.committedAt) >= Date.parse(frame.expiresAt)) issue(context, 'Promotion credential expired');
});
export const MachineChannelRenewalAckFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.renew.ack'),
  ...machineChannelHandoverShape, credential: MachineChannelCredentialSchema, commitId: MachineChannelIdentitySchema,
}).strict().superRefine(refineMachineChannelHandover);
export const MachineChannelRenewalReconcileFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.renew.reconcile'),
  ...machineChannelHandoverShape, credential: MachineChannelCredentialSchema, commitId: MachineChannelIdentitySchema.nullable(),
}).strict().superRefine(refineMachineChannelHandover);
export const MachineChannelRenewalResultSchema = z.discriminatedUnion('phase', [
  z.object({ phase: z.literal('promoted'), commitId: MachineChannelIdentitySchema, committedAt: MachineChannelDateSchema, expiresAt: MachineChannelDateSchema }).strict()
    .superRefine((state, context) => { if (Date.parse(state.committedAt) >= Date.parse(state.expiresAt)) issue(context, 'Committed credential expired'); }),
  z.object({ phase: z.enum(['prepared', 'quiescing', 'drained', 'armed']), prepareExpiresAt: MachineChannelDateSchema }).strict(),
  z.object({ phase: z.literal('aborted'), abortId: MachineChannelIdentitySchema }).strict(),
  z.object({ phase: z.literal('unavailable') }).strict(),
]);
export const MachineChannelRenewalStateFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.renew.state'),
  ...machineChannelHandoverShape, state: MachineChannelRenewalResultSchema,
}).strict().superRefine(refineMachineChannelHandover);
export const MachineChannelRenewalAbortedFrameSchema = z.object({ ...machineChannelEnvelope, kind: z.literal('machine.renew.aborted'),
  ...machineChannelHandoverShape, barrierId: MachineChannelIdentitySchema.nullable(), abortId: MachineChannelIdentitySchema,
}).strict().superRefine(refineMachineChannelHandover);

export const MachineChannelInitialDispositionRequestFrameSchema = z.object({ ...machineChannelEnvelope,
  kind: z.literal('machine.native-initial-disposition.request'), ...machineChannelCredentialFields,
  recoveryId: IdentitySchema,
}).strict().superRefine(refineCredentialBinding);
export const MachineChannelInitialDispositionCompleteFrameSchema = z.object({ ...machineChannelEnvelope,
  kind: z.literal('machine.native-initial-disposition.complete'), ...machineChannelCredentialFields,
  recoveryId: IdentitySchema, dispositionSha256: z.string().regex(/^[a-f0-9]{64}$/),
  completion: NativeInitialDispositionCompletionSchema,
}).strict().superRefine(refineCredentialBinding);
export const MachineChannelInitialDispositionFrameSchema = z.object({ ...machineChannelEnvelope,
  kind: z.literal('machine.native-initial-disposition'), requestId: MachineChannelIdentitySchema,
  connection: MachineChannelConnectionFenceSchema, credentialEpoch: GenerationSchema,
  disposition: NativeInitialArmDispositionSchema,
}).strict().superRefine((value, context) => {
  if (value.connection.machineId !== value.disposition.assignment.machineId.toLowerCase()
    || value.credentialEpoch !== value.disposition.machineIdentity.credentialEpoch) issue(context, 'Disposition machine differs');
});
export const MachineChannelInitialDispositionCompletedFrameSchema = z.object({ ...machineChannelEnvelope,
  kind: z.literal('machine.native-initial-disposition.completed'), requestId: MachineChannelIdentitySchema,
  connection: MachineChannelConnectionFenceSchema, credentialEpoch: GenerationSchema,
  recoveryId: IdentitySchema, dispositionSha256: z.string().regex(/^[a-f0-9]{64}$/),
  completion: NativeInitialDispositionCompletionSchema,
}).strict();
export const MachineChannelOrdinaryAgentFrameSchema = z.discriminatedUnion('kind', [
  MachineChannelInitialDispositionRequestFrameSchema, MachineChannelInitialDispositionCompleteFrameSchema,
  MachineChannelEnrollFrameSchema, MachineChannelAuthenticateFrameSchema, MachineChannelRotateFrameSchema, MachineChannelHeartbeatFrameSchema,
  MachineChannelCapacityReportFrameSchema, MachineChannelCapacityPolicyRequestFrameSchema, MachineChannelCapacityPolicyInstalledFrameSchema,
  MachineChannelOperationObservedFrameSchema, MachineChannelRenewalPrepareFrameSchema, MachineChannelRenewalReadyFrameSchema,
  MachineChannelRenewalDrainedFrameSchema, MachineChannelRenewalArmedFrameSchema, MachineChannelRenewalAckFrameSchema, MachineChannelRenewalReconcileFrameSchema,
]);
export const MachineChannelOrdinaryServerFrameSchema = z.discriminatedUnion('kind', [
  MachineChannelInitialDispositionFrameSchema, MachineChannelInitialDispositionCompletedFrameSchema,
  MachineChannelChallengeFrameSchema, MachineChannelAuthorizedFrameSchema, MachineChannelRejectedFrameSchema,
  MachineChannelCapacityPolicyPendingFrameSchema, MachineChannelOperationDispatchFrameSchema, MachineChannelRenewalPreparedFrameSchema,
  MachineChannelRenewalBarrierFrameSchema, MachineChannelRenewalArmFrameSchema, MachineChannelRenewalPromotedFrameSchema,
  MachineChannelRenewalStateFrameSchema, MachineChannelRenewalAbortedFrameSchema,
]);
/** First association records an A2-backed identity only; it carries no management credential or route. */
export const MachineChannelInitialAssociateFrameSchema = z.object({ ...machineChannelEnvelope,
  kind: z.literal('machine.initial-associate'), original: MachineChannelEnrollFrameSchema,
}).strict().superRefine((frame, context) => {
  if (frame.id !== frame.original.id) issue(context, 'Initial association request identity differs');
});
export const MachineChannelInitialAssociatedFrameSchema = z.object({ ...machineChannelEnvelope,
  kind: z.literal('machine.initial-associated'), requestId: MachineChannelIdentitySchema,
  requestSha256: z.string().regex(/^[a-f0-9]{64}$/), connectionId: MachineChannelIdentitySchema,
  assignment: MachineChannelAssignmentSchema, credentialEpoch: GenerationSchema, expiresAt: MachineChannelDateSchema,
}).strict();
export function initialHostedAssociationRequestDigest(original: z.infer<typeof MachineChannelEnrollFrameSchema>): string {
  return createHash('sha256').update(JSON.stringify(MachineChannelEnrollFrameSchema.parse(original)), 'utf8').digest('hex');
}
export type MachineChannelInitialAssociated = z.infer<typeof MachineChannelInitialAssociatedFrameSchema>;
export const MachineChannelAgentFrameSchema = z.union([MachineChannelOrdinaryAgentFrameSchema, MachineChannelInitialAssociateFrameSchema]);
export const MachineChannelServerFrameSchema = z.union([MachineChannelOrdinaryServerFrameSchema, MachineChannelInitialAssociatedFrameSchema]);
export type MachineChannelAgentFrame = z.infer<typeof MachineChannelAgentFrameSchema>;
export type MachineChannelServerFrame = z.infer<typeof MachineChannelServerFrameSchema>;
export type MachineChannelChallenge = z.infer<typeof MachineChannelChallengeFrameSchema>;
export type MachineChannelRenewalPrepare = z.infer<typeof MachineChannelRenewalPrepareFrameSchema>;
export type MachineChannelRenewalResult = z.infer<typeof MachineChannelRenewalResultSchema>;

/** Captured private agent session state, never a frame-supplied active/readiness assertion. */
export const MachineChannelSessionAuthoritySchema = z.object({
  phase: z.literal('active'), connection: MachineChannelConnectionFenceSchema, assignment: MachineChannelAssignmentSchema,
  credentialEpoch: GenerationSchema, commitId: MachineChannelIdentitySchema.nullable(), expiresAt: MachineChannelDateSchema,
}).strict().superRefine(refineCredentialBinding);
export type MachineChannelSessionAuthority = z.infer<typeof MachineChannelSessionAuthoritySchema>;
export type MachineChannelOperationDispatch = z.infer<typeof MachineChannelOperationDispatchFrameSchema>;

/** Checks the receiving session before journal/callback admission; it does not grant SQL authority. */
export function assertMachineChannelDispatchSession(input: MachineChannelOperationDispatch, current: MachineChannelSessionAuthority, now: number): void {
  const frame = MachineChannelOperationDispatchFrameSchema.safeParse(input), session = MachineChannelSessionAuthoritySchema.safeParse(current);
  if (!frame.success || !session.success || !Number.isSafeInteger(now)) throw new MachineFrameError('Machine dispatch session is unavailable');
  const accepted = frame.data, saved = session.data, connection = accepted.connection;
  if (Date.parse(saved.expiresAt) <= now || accepted.credentialEpoch !== saved.credentialEpoch || accepted.commitId !== saved.commitId
    || connection.machineId !== saved.connection.machineId || connection.connectionId !== saved.connection.connectionId
    || connection.generation !== saved.connection.generation || !sameMachineChannelAssignment(accepted.operation.binding, saved.assignment)) {
    throw new MachineFrameError('Machine dispatch session differs');
  }
}

export function parseMachineChannelAgentFrame(text: string): MachineChannelAgentFrame { return parse(text, MachineChannelAgentFrameSchema); }

export function parseMachineChannelServerFrame(text: string): MachineChannelServerFrame { return parse(text, MachineChannelServerFrameSchema); }

/** A peer echoing an unknown subprotocol but sending its old challenge has not negotiated v3. No fallback. */
export function parseMachineChannelInitialChallenge(selectedProtocol: string | undefined, text: string): MachineChannelChallenge {
  if (selectedProtocol !== MACHINE_NATIVE_SUBPROTOCOL) throw new MachineFrameError('Machine v3 was not selected');
  const frame = parseMachineChannelServerFrame(text);
  if (frame.kind !== 'machine.challenge') throw new MachineFrameError('Machine v3 challenge is required');
  return frame;
}

function parse<T>(text: string, schema: z.ZodType<T>): T {
  if (typeof text !== 'string') throw new MachineFrameError('Invalid machine v3 frame');
  if (Buffer.byteLength(text, 'utf8') > MAX_MACHINE_FRAME_BYTES) throw new MachineFrameError('Machine frame exceeds limit');
  try { return schema.parse(JSON.parse(text) as unknown); }
  catch { throw new MachineFrameError('Invalid machine v3 frame'); }
}

function refineCredentialBinding(frame: { connection: MachineChannelConnectionFence; assignment: MachineChannelAssignment }, context: z.RefinementCtx): void {
  if (frame.connection.machineId !== frame.assignment.machineId) issue(context, 'Credential machine binding differs');
}

function issue(context: z.RefinementCtx, message: string): void { context.addIssue({ code: 'custom', message }); }
