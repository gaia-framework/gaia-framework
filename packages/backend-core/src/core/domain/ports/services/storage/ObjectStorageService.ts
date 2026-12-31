import type { BlobLocation } from "../../../models/files/BlobLocation.js";

export interface ObjectStoragePutOptions {
  path: string;
  fileName: string;
  extension: string;
  contentType?: string;
  contentDisposition?: string;
  contentHash: string;
  abortSignal?: AbortSignal;
}

export interface SignedReadUrl {
  url: string;
  expiresAt: Date;
}

export interface ObjectStorageService {
  resolveObjectLocation(options: ObjectStoragePutOptions): BlobLocation;
  ensureObject(
    location: BlobLocation,
    data: Buffer,
    options: ObjectStoragePutOptions,
  ): Promise<void>;
  ensureFile(
    location: BlobLocation,
    filePath: string,
    fileSize: number,
    options: ObjectStoragePutOptions,
  ): Promise<void>;
  stageObject?(location: BlobLocation, path: string, size: number, signal?: AbortSignal): Promise<void>;
  getObject(location: BlobLocation, options?: { maxBytes: number; offset?: number; abortSignal?: AbortSignal }): Promise<Buffer>;
  objectExists(location: BlobLocation, options?: { abortSignal?: AbortSignal }): Promise<boolean>;
  appendObject(location: BlobLocation, chunk: Buffer): Promise<void>;
  deleteObject(location: BlobLocation, options?: { abortSignal?: AbortSignal }): Promise<void>;
  createSignedReadUrl(location: BlobLocation, ttlSeconds: number): Promise<SignedReadUrl>;
}
