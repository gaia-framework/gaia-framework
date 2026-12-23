import { z } from 'zod';

/** Match the existing service's structural rules. Repository authority and live
 * command/owner/generation validation remain in the application service. */
const request = z.object({
  runId: z.string(),
  commandId: z.string().regex(/^[a-f0-9]{64}$/),
  intent: z.object({
    repoUrl: z.string(),
    branch: z.string().min(1).max(255).optional(),
    directory: z.string().min(1).max(4096).regex(/^(?![\s\S]*[^/]{256})/).optional(),
  }).strict(),
});

export const WorkspaceGitCloneRequestSchema = z.discriminatedUnion('phase', [
  request.extend({ phase: z.literal('acquire') }).strict(),
  request.extend({ phase: z.literal('deliver'), parentRunId: z.string(), generation: z.number() }).strict(),
]);

const approval = z.object({
  runId: z.string(), parentRunId: z.string(), generation: z.number().int().positive(),
  commandId: z.string().regex(/^[a-f0-9]{64}$/), requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  repoUrl: z.string(), expiresAt: z.iso.datetime(),
});

/** Existing wire shape: acquisition has a token; delivery has no token or phase field. */
export const WorkspaceGitCloneApprovalSchema = z.union([
  approval.extend({ token: z.string().min(1) }).strict(), approval.strict(),
]);
