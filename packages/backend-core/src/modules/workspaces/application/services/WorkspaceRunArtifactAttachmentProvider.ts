import { inject, injectable } from 'inversify';
import type { RunArtifactAttachmentProvider } from '../../../../shared/application/services/runs/RunArtifactAttachmentProvider.js';
import type { WorkspaceRunRepository } from '../../domain/ports/repositories/WorkspaceRunRepository.js';
import { WorkspaceTypes } from '../../infrastructure/di/types.js';

@injectable()
export class WorkspaceRunArtifactAttachmentProvider implements RunArtifactAttachmentProvider {
  constructor(
    @inject(WorkspaceTypes.WorkspaceRunRepository) private readonly runs: WorkspaceRunRepository,
  ) {}

  async getPublishedAttachments(runId: string, userId: string) {
    const workspaceRuns = await this.runs.findByParentRunId(runId, userId);
    const mediaIds = new Set<string>();
    for (const workspaceRun of workspaceRuns) {
      for (const artifact of workspaceRun.outputs?.artifacts ?? []) {
        if (artifact.lastPublishedForRunId === runId || (!workspaceRun.durable && !artifact.lastPublishedForRunId)) {
          mediaIds.add(artifact.mediaId);
        }
      }
    }

    return [...mediaIds].map(mediaId => ({ type: 'file' as const, mediaId }));
  }
}
