export interface RunArtifactAttachment {
  type: 'file';
  mediaId: string;
}

export interface RunArtifactAttachmentProvider {
  getPublishedAttachments(runId: string, userId: string): Promise<RunArtifactAttachment[]>;
}
