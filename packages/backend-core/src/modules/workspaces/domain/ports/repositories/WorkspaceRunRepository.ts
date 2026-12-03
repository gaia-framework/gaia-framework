import { WorkspaceArtifact, WorkspaceRun, WorkspaceRunPage, WorkspaceRunPageOptions, WorkspaceRunStatus } from "../../../../../shared/domain/models/workspaces/WorkspaceRun.js";

export interface WorkspaceRunRepository {
  create(run: Omit<WorkspaceRun, 'createdAt' | 'startedAt' | 'finishedAt'>): Promise<WorkspaceRun>;
  transitionStatus(id: string, expected: WorkspaceRunStatus[], status: WorkspaceRunStatus, updates?: Partial<WorkspaceRun>): Promise<WorkspaceRun | null>;
  findById(id: string): Promise<WorkspaceRun | null>;
  listForComputer(computerId: string, userId: string, options?: WorkspaceRunPageOptions): Promise<WorkspaceRunPage>;
  findByRunnerId(runnerId: string): Promise<WorkspaceRun | null>;
  findActiveRunsByUserId(userId: string): Promise<WorkspaceRun[]>;
  addArtifact(runId: string, userId: string, artifact: WorkspaceArtifact, limits: { maxFiles: number; maxTotalBytes: number }): Promise<WorkspaceRun>;
  findByParentRunId(parentRunId: string, userId: string): Promise<WorkspaceRun[]>;
}
