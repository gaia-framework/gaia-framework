import { createHash } from 'node:crypto';
import { basename, posix } from 'node:path';
import { inject, injectable } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import type { MediaUploadService } from '../../../../core/application/services/media/MediaUploadService.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import type { WorkspaceArtifact, WorkspaceRun } from '../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type { WorkspaceRunRepository } from '../../domain/ports/repositories/WorkspaceRunRepository.js';
import { WorkspaceTypes } from '../../infrastructure/di/types.js';
import type { WorkspaceRunAppService } from '../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import {
  type PublishWorkspaceArtifactInput,
  type WorkspaceArtifactAppService,
  WorkspaceArtifactError,
} from './WorkspaceArtifactAppService.js';
import { WorkspaceArtifactFormatError, WorkspaceArtifactFormatPolicy } from './WorkspaceArtifactFormatPolicy.js';
import { WorkspaceRunAuthenticationError } from '../../domain/errors/WorkspaceRunAuthenticationError.js';

@injectable()
export class WorkspaceArtifactAppServiceImpl implements WorkspaceArtifactAppService {
  private readonly formatPolicy = new WorkspaceArtifactFormatPolicy();

  constructor(
    @inject(WorkspaceTypes.WorkspaceRunRepository) private readonly runs: WorkspaceRunRepository,
    @inject(WorkspaceTypes.WorkspaceRunAppService) private readonly runAuthority: WorkspaceRunAppService,
    @inject(CoreTypes.MediaUploadService) private readonly mediaUploads: MediaUploadService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
  ) {}

  async authorizeUpload(runToken: string, assertedRunId: string): Promise<void> {
    await this.requireUploadAuthority(runToken, assertedRunId);
  }

  async publish(input: PublishWorkspaceArtifactInput): Promise<WorkspaceArtifact> {
    const artifactPath = this.normalizeArtifactPath(input.artifactPath);
    const run = await this.requireUploadAuthority(input.runToken, input.assertedRunId);
    const perform = async () => {
      this.validateLength(input.declaredLength);
      const artifacts = run.outputs?.artifacts ?? [];
      const existing = artifacts.find(artifact =>
        artifact.path === artifactPath && artifact.contentHash === input.declaredHash,
      );
      try {
        if (existing) return await this.recordPublication(run, existing);
        this.requireArtifactCapacity(artifacts, input.declaredLength);
        const format = await this.formatPolicy.validate(input.stagedFilePath, artifactPath, input.declaredMimeType);
        const downloadFileName = this.downloadFileName(input.displayName, artifactPath, format.extension);
        // Blob metadata includes the download name. Separate distinct publications of identical bytes.
        const publicationKey = createHash('sha256').update(JSON.stringify([artifactPath, downloadFileName])).digest('hex');
        const media = await this.mediaUploads.store({
          userId: run.userId,
          type: format.mediaType,
          mimeType: format.mimeType,
          stagedFile: { path: input.stagedFilePath, size: input.declaredLength },
          contentHash: input.declaredHash,
          extension: format.extension,
          path: `users/${run.userId}/workspace-runs/${run.id}/artifacts/${publicationKey}`,
          fileName: input.declaredHash,
          displayFileName: downloadFileName,
          contentDisposition: `attachment; filename="${downloadFileName}"`,
          origin: 'workspace_artifact',
          referenceState: 'pending_reference',
          listedAt: new Date(),
          metadata: { workspacePath: artifactPath },
          abortSignal: input.abortSignal,
        });
        const artifact: WorkspaceArtifact = {
          mediaId: media.id,
          path: artifactPath,
          fileName: downloadFileName,
          mimeType: media.mimeType,
          fileSize: media.fileSize,
          contentHash: media.contentHash,
          publishedAt: new Date(),
        };
        return await this.recordPublication(run, artifact);
      } catch (error) {
        throw this.toPublicationError(error);
      }
    };
    if (!run.gui || !run.durable || !run.computerId) return perform();
    if (!this.runAuthority.withPrivateGuiActivity) throw new Error('Workspace activity authority is unavailable');

    return this.runAuthority.withPrivateGuiActivity(run, 'artifact_publication', perform);
  }

  private toPublicationError(error: unknown): WorkspaceArtifactError {
    if (error instanceof WorkspaceArtifactError) return error;
    if (error instanceof WorkspaceArtifactFormatError) {
      return new WorkspaceArtifactError('invalid_workspace_artifact', 422, error.message, { cause: error });
    }
    if (error instanceof Error && /quota exceeded/i.test(error.message)) {
      return new WorkspaceArtifactError('workspace_artifact_quota_exceeded', 422, 'Workspace artifact quota exceeded', { cause: error });
    }
    if (error instanceof Error && /path already contains different content/i.test(error.message)) {
      return new WorkspaceArtifactError('workspace_artifact_conflict', 409, 'Workspace artifact path already contains different content', { cause: error });
    }
    if (error instanceof Error && error.message === 'Workspace artifact publication authority changed') {
      return new WorkspaceArtifactError('workspace_artifact_conflict', 409, error.message, { cause: error });
    }
    return new WorkspaceArtifactError('workspace_artifact_storage_unavailable', 503, 'Workspace artifact could not be stored', {
      cause: error instanceof Error ? error : undefined,
    });
  }

  private requireArtifactCapacity(artifacts: WorkspaceArtifact[], fileSize: number): void {
    if (!this.config.getBoolean('objectStorage.enabled')) {
      throw new WorkspaceArtifactError('workspace_artifact_storage_unavailable', 503, 'Workspace artifact storage is unavailable');
    }

    const total = artifacts.reduce((sum, artifact) => sum + artifact.fileSize, 0);
    if (artifacts.length >= this.maxArtifacts() || total + fileSize > this.maxTotalBytes()) {
      throw new WorkspaceArtifactError('workspace_artifact_quota_exceeded', 422, 'Workspace artifact quota exceeded');
    }
  }

  private async requireUploadAuthority(runToken: string, assertedRunId: string): Promise<WorkspaceRun> {
    let run: WorkspaceRun;
    try {
      run = await this.runAuthority.verifyRunTokenAndGetRun(runToken);
    } catch (error) {
      if (error instanceof WorkspaceRunAuthenticationError) {
        throw new WorkspaceArtifactError('workspace_run_unauthorized', 401, 'Workspace Run authentication failed', { cause: error });
      }
      throw new WorkspaceArtifactError('workspace_run_authorization_unavailable', 503,
        'Workspace Run authorization is temporarily unavailable', { cause: error });
    }
    if (run.id !== assertedRunId) throw new WorkspaceArtifactError('workspace_run_mismatch', 403, 'Workspace Run authority does not match');
    return run;
  }

  private async recordPublication(run: WorkspaceRun, artifact: WorkspaceArtifact): Promise<WorkspaceArtifact> {
    const publication = { ...artifact, lastPublishedForRunId: run.parentRunId };
    const updated = await this.runs.addArtifact(run.id, run.userId, publication, {
      maxFiles: this.maxArtifacts(), maxTotalBytes: this.maxTotalBytes(),
    });
    return updated.outputs!.artifacts.find(candidate =>
      candidate.path === artifact.path && candidate.contentHash === artifact.contentHash) ?? publication;
  }

  private normalizeArtifactPath(value: string): string {
    if (!value || value.includes('\\') || value.includes('\0') || value.startsWith('/')) {
      throw new WorkspaceArtifactError('invalid_workspace_artifact', 422, 'Artifact path must be relative to artifacts/');
    }
    const normalized = posix.normalize(value);
    if (!normalized.startsWith('artifacts/') || normalized === 'artifacts/' || normalized.includes('../')) {
      throw new WorkspaceArtifactError('invalid_workspace_artifact', 422, 'Artifact path must be relative to artifacts/');
    }
    return normalized;
  }

  private validateLength(value: number): void {
    if (!Number.isSafeInteger(value) || value <= 0 || value > this.maxFileBytes()) {
      throw new WorkspaceArtifactError('workspace_artifact_quota_exceeded', 422, 'Artifact size exceeds the configured limit');
    }
  }

  private safeDownloadName(value: string): string {
    const name = Array.from(value.trim(), character => {
      const code = character.charCodeAt(0);
      return code <= 31 || code === 127 || String.raw`"\/`.includes(character) ? '-' : character;
    }).join('').slice(0, 180);
    return name || 'workspace-artifact';
  }

  private downloadFileName(displayName: string | undefined, artifactPath: string, extension: string): string {
    const sourceName = this.safeDownloadName(displayName ?? basename(artifactPath));
    const suffix = `.${extension.toLowerCase()}`;
    if (sourceName.toLowerCase().endsWith(suffix)) return sourceName;
    return `${sourceName.slice(0, 180 - suffix.length)}${suffix}`;
  }

  private maxArtifacts(): number { return this.config.getOptionalNumber('workspace-executor.artifacts.maxFiles') ?? 20; }
  private maxFileBytes(): number { return this.config.getOptionalNumber('workspace-executor.artifacts.maxFileBytes') ?? 104_857_600; }
  private maxTotalBytes(): number { return this.config.getOptionalNumber('workspace-executor.artifacts.maxTotalBytes') ?? 262_144_000; }
}
