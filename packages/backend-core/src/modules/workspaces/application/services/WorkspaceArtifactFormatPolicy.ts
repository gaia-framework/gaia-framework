import { SafeMediaFileError, SafeMediaFilePolicy } from '../../../../core/application/services/media/SafeMediaFilePolicy.js';

export interface WorkspaceArtifactFormat {
  mediaType: 'file';
  mimeType: string;
  extension: string;
  fileName: string;
}

export class WorkspaceArtifactFormatPolicy {
  private readonly policy = new SafeMediaFilePolicy();

  async validate(filePath: string, requestedPath: string, declaredMimeType: string): Promise<WorkspaceArtifactFormat> {
    try {
      const format = await this.policy.validate(filePath, requestedPath, declaredMimeType);
      return { ...format, mediaType: 'file' };
    } catch (cause) {
      if (cause instanceof SafeMediaFileError) throw new WorkspaceArtifactFormatError(this.workspaceMessage(cause.message), cause);
      throw cause;
    }
  }

  private workspaceMessage(message: string): string {
    return message
      .replace('Unsupported file format', 'Unsupported artifact format')
      .replace('File MIME type', 'Artifact MIME type')
      .replace('Invalid PDF file', 'Invalid PDF artifact')
      .replace('Malformed archive', 'Malformed artifact archive')
      .replace('Archive ', 'Artifact archive ')
      .replace('Office file', 'Office artifact')
      .replace('Text files', 'Artifact text')
      .replace('Invalid JSON file', 'Invalid JSON artifact');
  }
}

export class WorkspaceArtifactFormatError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'WorkspaceArtifactFormatError';
  }
}
