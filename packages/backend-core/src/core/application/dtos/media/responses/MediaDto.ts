import { MediaOrigin, MediaStatus, MediaType } from "../../../../domain/models/media/Media.js";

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

export interface MediaListResponseDto {
  items: MediaDto[];
  nextCursor: string | null;
}
