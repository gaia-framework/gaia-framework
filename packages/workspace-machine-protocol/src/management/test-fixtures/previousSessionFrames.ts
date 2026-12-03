import { z } from 'zod';
import { IdentitySchema, MachineAssignmentSchema } from '../bindings.js';
import { WorkspaceConnectionAuthoritySchema } from '../session/workspaceAuthority.js';
import {
  MachineFrameError, MAX_MACHINE_FRAME_BYTES, MachineOperationSchema,
  MachineOperationObservationSchema, WorkspacePerformanceSamplesSchema,
} from '../session/messages.js';

const envelope = { version: z.literal(1), id: IdentitySchema };
const nonce = z.string().regex(/^[a-f0-9]{64}$/);
const publicKey = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const signature = z.string().regex(/^[A-Za-z0-9_-]{86}$/);
const token = z.string().min(32).max(2048);

export const AgentToServerSchema = z.discriminatedUnion('kind', [
  z.object({ ...envelope, kind: z.literal('machine.enroll'), machineId: IdentitySchema, enrollmentToken: token, publicKey, nonce, signature,
    architecture: z.enum(['linux/amd64', 'linux/arm64']), agentVersion: z.string().min(1).max(80) }).strict(),
  z.object({ ...envelope, kind: z.literal('machine.authenticate'), machineId: IdentitySchema, publicKey, nonce, signature }).strict(),
  z.object({ ...envelope, kind: z.literal('machine.rotate'), machineId: IdentitySchema, publicKey, nonce, signature, newPublicKey: publicKey, newSignature: signature }).strict(),
  z.object({ ...envelope, kind: z.literal('machine.heartbeat'), assignment: MachineAssignmentSchema,
    credential: token, availableCpuMillis: z.number().int().nonnegative().max(64_000),
    availableMemoryBytes: z.number().int().nonnegative().max(274_877_906_944), storageReady: z.boolean(), workspacePerformance: WorkspacePerformanceSamplesSchema.optional() }).strict(),
  z.object({ ...envelope, kind: z.literal('operation.observed'), assignment: MachineAssignmentSchema,
    credential: token, ...MachineOperationObservationSchema.shape,
  }).strict(),
]);
export const ServerToAgentSchema = z.discriminatedUnion('kind', [
  z.object({ ...envelope, kind: z.literal('machine.challenge'), nonce, expiresAt: z.string().datetime(), serverAudience: z.string().url().max(2048) }).strict(),
  z.object({ ...envelope, kind: z.literal('machine.authorized'), workspacePerformance: z.literal(1).optional(), assignment: MachineAssignmentSchema,
    credential: token, expiresAt: z.string().datetime(), credentialEpoch: z.number().int().positive() }).strict(),
  z.object({ ...envelope, kind: z.literal('machine.rejected'), code: z.enum(['unauthorized', 'expired', 'revoked', 'unsupported_protocol', 'invalid_message', 'unavailable']) }).strict(),
  z.object({ ...envelope, kind: z.literal('operation.dispatch'), credentialEpoch: z.number().int().positive(),
    operation: MachineOperationSchema, authority: WorkspaceConnectionAuthoritySchema.optional(),
  }).strict().superRefine((frame, context) => {
    if (frame.authority && (frame.operation.kind !== 'workspace.ensure'
      || frame.authority.workspaceId !== frame.operation.binding.workspaceId
      || frame.authority.generation !== frame.operation.binding.workspaceGeneration)) {
      context.addIssue({ code: 'custom', message: 'Supervisor authority does not match its operation' });
    }
  }),
]);
export type AgentToServer = z.infer<typeof AgentToServerSchema>;
export type ServerToAgent = z.infer<typeof ServerToAgentSchema>;

/** Bound size before JSON parsing. Unknown keys and unsupported protocol versions fail closed. */
export function parseAgentFrame(text: string): AgentToServer {
  return parseFrame(text, AgentToServerSchema);
}

export function parseServerFrame(text: string): ServerToAgent {
  return parseFrame(text, ServerToAgentSchema);
}

function parseFrame<T>(text: string, schema: z.ZodType<T>): T {
  if (Buffer.byteLength(text, 'utf8') > MAX_MACHINE_FRAME_BYTES) throw new MachineFrameError('Machine frame exceeds limit');
  try { return schema.parse(JSON.parse(text) as unknown); }
  catch { throw new MachineFrameError('Invalid machine frame'); }
}
