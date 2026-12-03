export type MediaType = 'image' | 'audio' | 'video' | 'document' | 'file';
export type MediaOrigin = 'uploaded' | 'generated' | 'conversation_attachment' | 'connected_device' | 'tool_output' | 'realtime_audio' | 'workspace_artifact';
export type MediaStatus = 'ready' | 'deletion_pending';
export type MediaSortOrder = 'newest' | 'oldest';

export interface MediaDto {
  id: string;
  type: MediaType;
  mimeType: string;
  fileName: string;
  signedUrl: string;
  signedUrlExpiresAt: string;
  duration?: number | null;
  resolution?: { width: number; height: number } | null;
  fileSize: number;
  metadata?: Record<string, unknown> | null;
  origin: MediaOrigin;
  listedAt?: string | null;
  status: MediaStatus;
  createdAt: string;
  updatedAt: string;
  prompt?: string | null;
  generationModel?: string | null;
}

export interface MediaListParams {
  cursor?: string;
  limit?: number;
  type?: MediaType;
  origin?: MediaOrigin;
  query?: string;
  sort?: MediaSortOrder;
}

export interface MediaListResponse {
  items: MediaDto[];
  nextCursor: string | null;
}
