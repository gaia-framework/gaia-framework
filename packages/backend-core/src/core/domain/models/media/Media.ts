export type MediaType = 'image' | 'audio' | 'video' | 'document' | 'file';
export type MediaOrigin =
  | 'uploaded'
  | 'generated'
  | 'conversation_attachment'
  | 'connected_device'
  | 'tool_output'
  | 'realtime_audio'
  | 'workspace_artifact';
export type MediaStatus = 'upload_pending' | 'ready' | 'deletion_pending';
export type MediaReferenceState = 'independent' | 'pending_reference' | 'referenced';

export interface Media {
  id: string;
  userId: string;
  type: MediaType;
  mimeType: string;
  fileName: string;
  bucket: string;
  key: string;
  contentHash: string;
  fileSize: number;
  origin: MediaOrigin;
  metadata?: Record<string, unknown> | null;
  duration?: number | null;
  resolution?: { width: number; height: number } | null;
  prompt?: string | null;
  generationModel?: string | null;
  listedAt?: Date | null;
  status: MediaStatus;
  referenceState: MediaReferenceState;
  uploadLeaseToken: string | null;
  uploadLeaseExpiresAt: Date | null;
  uploadAttempts: number;
  lastUploadError: string | null;
  createdAt: Date;
  updatedAt: Date;
}
