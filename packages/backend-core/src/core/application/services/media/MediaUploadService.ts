import type { Media, MediaOrigin, MediaReferenceState, MediaType } from '../../../domain/models/media/Media.js';

export interface StoreMediaUploadInput {
  userId: string;
  type: MediaType;
  mimeType: string;
  buffer?: Buffer;
  stagedFile?: { path: string; size: number };
  contentHash: string;
  extension: string;
  path: string;
  fileName: string;
  displayFileName?: string;
  contentDisposition?: string;
  origin: MediaOrigin;
  referenceState: MediaReferenceState;
  listedAt: Date | null;
  metadata?: Record<string, unknown> | null;
  duration?: number | null;
  resolution?: { width: number; height: number } | null;
  prompt?: string | null;
  generationModel?: string | null;
  abortSignal?: AbortSignal;
}

export interface MediaUploadService {
  store(input: StoreMediaUploadInput): Promise<Media>;
}
