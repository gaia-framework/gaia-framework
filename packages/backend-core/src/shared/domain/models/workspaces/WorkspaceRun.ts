import type { WorkspaceExecutionPlacement } from './WorkspaceExecutionPlacement.js';

export type WorkspaceRunStatus = 'queued' | 'starting' | 'running' | 'retained' | 'deleting' | 'deleted' | 'completed' | 'failed' | 'cancelled' | 'timeout';

export const WORKSPACE_RUNNER_PROVIDERS = ['docker', 'kubernetes'] as const;

export type WorkspaceRunnerProvider = typeof WORKSPACE_RUNNER_PROVIDERS[number];

export function parseWorkspaceRunnerProvider(value: unknown): WorkspaceRunnerProvider {
  if (value === 'docker' || value === 'kubernetes') return value;
  throw new Error('Unsupported workspace runner provider');
}

const WORKSPACE_RUN_TRANSITIONS: Readonly<Record<WorkspaceRunStatus, readonly WorkspaceRunStatus[]>> = {
  queued: ['starting', 'failed', 'cancelled', 'timeout'],
  starting: ['running', 'retained', 'failed', 'cancelled', 'timeout'],
  running: ['retained', 'completed', 'failed', 'cancelled', 'timeout'],
  retained: ['starting', 'deleting'],
  deleting: ['deleted'],
  deleted: [],
  completed: [],
  failed: [],
  cancelled: [],
  timeout: [],
};

export function canTransitionWorkspaceRun(
  from: WorkspaceRunStatus,
  to: WorkspaceRunStatus,
): boolean {
  return WORKSPACE_RUN_TRANSITIONS[from].includes(to);
}

export function hasWorkspaceExecutionExpired(run: WorkspaceRun, now = Date.now()): boolean {
  if (run.expiresAt && run.expiresAt.getTime() <= now) return true;
  return Boolean(run.durable && run.maxDurationMs && run.createdAt.getTime() + run.maxDurationMs <= now);
}

export interface WorkspaceArtifact {
  mediaId: string;
  path: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  contentHash: string;
  publishedAt: Date;
  lastPublishedForRunId?: string;
}

export interface WorkspaceRunOutputs {
  artifacts: WorkspaceArtifact[];
}

export interface WorkspaceRunPageOptions {
  cursor?: string;
  limit?: number;
  /** Filter before selecting a page or computing its continuation cursor. */
  runnerProviders?: readonly WorkspaceRunnerProvider[];
}

export interface WorkspaceRunPage {
  workspaces: WorkspaceRun[];
  nextCursor?: string;
}

export interface WorkspaceRun {
  id: string;
  userId: string;
  conversationId?: string;
  parentRunId?: string;
  status: WorkspaceRunStatus;
  runnerImage: string; // e.g., 'gaia-workspace-executor:latest' or a specific image tag
  runnerProvider: WorkspaceRunnerProvider;
  placement?: WorkspaceExecutionPlacement;
  computerId?: string;
  runnerId?: string; // containerId, podId, etc.
  durable?: boolean;
  generation?: number;
  storageId?: string;
  stateStorageId?: string;
  /** Native pool confirmed its original claim. Other providers omit this observation. */
  storageProvisioned?: boolean;
  lastActivityAt?: Date;
  gui?: boolean;
  vncHostPort?: string;
  createdAt: Date;
  startedAt?: Date;
  finishedAt?: Date;
  lastError?: string;
  outputs?: WorkspaceRunOutputs;
  metadata?: any; // for extensibility (env vars, custom config, etc.)
  expiresAt?: Date; // for auto-cleanup of old runs
  maxDurationMs?: number; // for auto-timeout of long-running runs
  idleTimeoutMs?: number; // for auto-timeout of idle runs
}
