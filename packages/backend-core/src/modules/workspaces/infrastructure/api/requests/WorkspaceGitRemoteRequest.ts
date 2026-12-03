import { z } from 'zod';

const invalidBranchComponent = /\.\.|\/\/|\/\.|\.lock(?:\/|$)|[./]$/;
const branch = z.string().min(1).max(255).regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/)
  .refine(value => !invalidBranchComponent.test(value), 'One branch name required')
  .meta({ override: { not: { pattern: invalidBranchComponent.source } } });

const action = z.enum(['git_fetch', 'git_push']);
const binding = {
  parentRunId: z.string().min(1).max(512),
  generation: z.number().int().positive().safe(),
};

const request = z.strictObject({
  runId: z.string().min(1).max(512),
  commandId: z.string().regex(/^[a-f0-9]{64}$/),
  intent: z.strictObject({
    // eslint-disable-next-line no-control-regex -- Reject control bytes and whitespace in repository URLs.
    repoUrl: z.string().min(1).max(2048).regex(/^[^\x00-\x20\x7f]+$/),
    branch: branch.optional(),
    // eslint-disable-next-line no-control-regex -- Reject control bytes in working-directory paths.
    cwd: z.string().min(1).max(4096).regex(/^[^\x00-\x1f\x7f]+$/).optional(),
  }),
});

// The first read obtains a binding. Later phases must present the complete original binding.
const readRequest = request.extend({ action, phase: z.literal('read') });
export const WorkspaceGitRemoteRequestSchema = z.union([
  readRequest,
  readRequest.extend(binding),
  request.extend({ ...binding, action: z.literal('git_push'), phase: z.literal('write') }),
  request.extend({ ...binding, action, phase: z.literal('deliver') }),
]);

const approval = z.strictObject({
  runId: z.string(),
  parentRunId: z.string(),
  generation: z.number().int().positive(),
  commandId: z.string().regex(/^[a-f0-9]{64}$/),
  requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  repoUrl: z.string(),
  expiresAt: z.iso.datetime(),
});

export const WorkspaceGitRemoteApprovalSchema = z.discriminatedUnion('phase', [
  approval.extend({ action, phase: z.literal('read'), token: z.string().min(1) }),
  approval.extend({ action: z.literal('git_push'), phase: z.literal('write'), token: z.string().min(1) }),
  approval.extend({ action, phase: z.literal('deliver') }),
]);
