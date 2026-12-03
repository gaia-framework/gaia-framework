import type { WorkspaceArtifact } from '../../../../shared/domain/models/workspaces/WorkspaceRun.js';

export interface PublishWorkspaceArtifactInput {
  runToken: string;
  assertedRunId: string;
  artifactPath: string;
  displayName?: string;
  declaredMimeType: string;
  declaredLength: number;
  declaredHash: string;
  stagedFilePath: string;
  abortSignal?: AbortSignal;
}

export interface WorkspaceArtifactAppService {
  authorizeUpload(runToken: string, assertedRunId: string): Promise<void>;
  publish(input: PublishWorkspaceArtifactInput): Promise<WorkspaceArtifact>;
}

export class WorkspaceArtifactError extends Error {
  constructor(
    public readonly code: string,
    public readonly statusCode: number,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'WorkspaceArtifactError';
  }
}
