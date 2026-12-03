import { z } from 'zod';
import { WORKSPACE_RUNNER_PROVIDERS } from '../../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import { LEGACY_WORKSPACE_PROVIDERS } from '../WorkspaceReadRepresentation.js';

export const workspaceProviderResponseSchema = z.string().min(1).meta({
  description: 'Execution provider identifier. Clients must accept new provider identifiers.',
  'x-extensible-enum': [...WORKSPACE_RUNNER_PROVIDERS],
});

export const workspacePlacementSchema = z.object({
  profileId: z.string(), profileRevision: z.string(), provider: workspaceProviderResponseSchema,
}).meta({ id: 'WorkspaceExecutionPlacement' });
export const workspaceArtifactSchema = z.object({
  mediaId: z.string(),
  path: z.string(),
  fileName: z.string(),
  mimeType: z.string(),
  fileSize: z.number(),
  contentHash: z.string(),
  publishedAt: z.iso.datetime(),
  lastPublishedForRunId: z.string().nullish(),
}).meta({ id: 'WorkspacesArtifact' });

// Persistence preserves nullable scalar columns, while absent timestamps are omitted.
export const workspaceRunSchema = z.object({
  id: z.string(),
  userId: z.string(),
  conversationId: z.string().nullish(),
  parentRunId: z.string().nullish(),
  status: z.enum(['queued', 'starting', 'running', 'retained', 'deleting', 'deleted', 'completed', 'failed', 'cancelled', 'timeout']),
  runnerImage: z.string(),
  runnerProvider: z.enum(LEGACY_WORKSPACE_PROVIDERS),
  placement: workspacePlacementSchema.optional(),
  computerId: z.string().optional(),
  runnerId: z.string().nullish(),
  durable: z.boolean().optional(),
  generation: z.number().int().optional(),
  storageId: z.string().nullish(),
  storageProvisioned: z.boolean().optional().describe('Whether GAIA confirmed the retained claim for a pooled workspace.'),
  stateStorageId: z.string().nullish(),
  lastActivityAt: z.iso.datetime().optional(),
  gui: z.boolean().optional(),
  vncHostPort: z.string().nullish(),
  createdAt: z.iso.datetime(),
  startedAt: z.iso.datetime().optional(),
  finishedAt: z.iso.datetime().optional(),
  lastError: z.string().nullish(),
  outputs: z.object({ artifacts: z.array(workspaceArtifactSchema) }).nullish(),
  metadata: z.unknown().optional(),
  expiresAt: z.iso.datetime().optional(),
  maxDurationMs: z.number().nullish(),
  idleTimeoutMs: z.number().nullish(),
}).meta({ id: 'WorkspaceRun' });

export const workspaceRunPageSchema = z.object({
  workspaces: z.array(workspaceRunSchema),
  nextCursor: z.string().optional(),
}).meta({ id: 'WorkspaceRunPage' });

export const workspaceV2RunSchema = workspaceRunSchema.extend({
  runnerProvider: workspaceProviderResponseSchema,
}).meta({ id: 'WorkspaceRunV2' });

export const workspaceV2RunPageSchema = workspaceRunPageSchema.extend({
  workspaces: z.array(workspaceV2RunSchema),
}).meta({ id: 'WorkspaceRunPageV2' });

export const workspaceCredentialRenewalSchema = z.object({
  generation: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
});

export const workspaceRenewedCredentialSchema = z.object({
  runToken: z.string(),
  expiresAt: z.iso.datetime(),
  generation: z.number().int(),
});
