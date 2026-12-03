import { inject, injectable } from "inversify";
import { WorkspaceRunDao } from "../dao/WorkspaceRunDao.js";
import { WorkspaceArtifact, WorkspaceRun, WorkspaceRunPage, WorkspaceRunPageOptions, WorkspaceRunStatus } from "../../../../../shared/domain/models/workspaces/WorkspaceRun.js";
import { WorkspaceRunRepository } from "../../../domain/ports/repositories/WorkspaceRunRepository.js";
import { WorkspaceTypes } from "../../di/types.js";

@injectable()
export class WorkspaceRunRepositoryImpl implements WorkspaceRunRepository {
  constructor(@inject(WorkspaceTypes.WorkspaceRunDao) private readonly dao: WorkspaceRunDao) {}

  create(run: Omit<WorkspaceRun, 'createdAt' | 'startedAt' | 'finishedAt'>): Promise<WorkspaceRun> {
    return this.dao.create(run);
  }
  transitionStatus(id: string, expected: WorkspaceRunStatus[], status: WorkspaceRunStatus, updates?: Partial<WorkspaceRun>): Promise<WorkspaceRun | null> {
    return this.dao.transitionStatus(id, expected, status, updates);
  }
  findById(id: string): Promise<WorkspaceRun | null> {
    return this.dao.findById(id);
  }

  listForComputer(computerId: string, userId: string, options?: WorkspaceRunPageOptions): Promise<WorkspaceRunPage> {
    return this.dao.listForComputer(computerId, userId, options);
  }
  findByRunnerId(runnerId: string): Promise<WorkspaceRun | null> {
    return this.dao.findByRunnerId(runnerId);
  }
  findActiveRunsByUserId(userId: string): Promise<WorkspaceRun[]> {
    return this.dao.findActiveRunsByUserId(userId);
  }
  addArtifact(runId: string, userId: string, artifact: WorkspaceArtifact, limits: { maxFiles: number; maxTotalBytes: number }): Promise<WorkspaceRun> {
    return this.dao.addArtifact(runId, userId, artifact, limits);
  }
  findByParentRunId(parentRunId: string, userId: string): Promise<WorkspaceRun[]> {
    return this.dao.findByParentRunId(parentRunId, userId);
  }
}
