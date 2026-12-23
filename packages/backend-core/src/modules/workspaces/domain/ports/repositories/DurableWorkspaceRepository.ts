import type { WorkspaceRun, WorkspaceRunPage, WorkspaceRunPageOptions } from '../../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type { MachineOperation } from '@gaia-framework/workspace-machine-protocol';
import type { WorkspacePoolLimits } from '../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';

export interface WorkspacePoolAdmission {
  poolId: string;
  workspaceId: string;
  userId: string;
  leaseOwner: string;
  currentGeneration: number;
  limits: WorkspacePoolLimits & { maxActive: number };
}

export { poolHeldCapacityMessage } from '../../../../../shared/domain/errors/WorkspaceCapacityFullError.js';
export type WorkspacePoolDecision =
  | { state: 'admitted'; prepareStorage: boolean }
  | { state: 'waiting' }
  | { state: 'full' }
  | { state: 'held_capacity' }
  | { state: 'retained' };
export interface WorkspacePoolRunner {
  runnerId: string;
  renewalTokenHash: string;
}
export const poolWaitMessage = 'Waiting for Kubernetes workspace capacity';

export interface DurableWorkspaceCandidateOptions extends WorkspaceRunPageOptions {
  userId?: string;
  reconciliationOnly?: boolean;
  createdThroughWorkspaceId?: string;
}

export interface DurableWorkspaceUpdate {
  status?: WorkspaceRun['status'];
  parentRunId?: string;
  generation?: number;
  runnerId?: string | null;
  renewalTokenHash?: string | null;
  lastError?: string | null;
  startedAt?: Date;
  finishedAt?: Date | null;
  lastActivityAt?: Date;
  vncHostPort?: string | null;
}

/** Lifecycle changes are fenced by a database lease, independently of socket ownership. */
export interface DurableWorkspaceRepository {
  upgradeLocalStorage?(run: WorkspaceRun, owner: string, image: string, privateState: string): Promise<void>;
  admitToPool?(request: WorkspacePoolAdmission): Promise<WorkspacePoolDecision>;
  confirmPoolStorage?(request: WorkspacePoolAdmission): Promise<void>;
  issuePoolRunner?(request: WorkspacePoolAdmission, runner: WorkspacePoolRunner): Promise<boolean>;
  acquire(runId: string, generation: number, owner: string, leaseMs: number): Promise<boolean>;
  renew(runId: string, owner: string, leaseMs: number): Promise<boolean>;
  release(runId: string, owner: string): Promise<void>;
  update(runId: string, owner: string, update: DurableWorkspaceUpdate): Promise<void>;
  verifyCredential(runId: string, generation: number, tokenHash: string): Promise<boolean>;
  verifyStartingGuiTransport?(run: WorkspaceRun, expectedSpec: Extract<MachineOperation, { kind: 'workspace.ensure' }>['spec']): Promise<boolean>;
  findCandidates(options?: DurableWorkspaceCandidateOptions): Promise<WorkspaceRunPage>;
  findReconciliationBoundary(): Promise<string | undefined>;
  countRetained(): Promise<number>;
}
