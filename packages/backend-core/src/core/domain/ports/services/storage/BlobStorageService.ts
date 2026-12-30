import { BlobLocation } from "../../../models/files/BlobLocation.js";
import { BlobType } from "../../../types/BlobType.js";

export interface BlobStoragePutOptions {
  extension: string;
  path: string;
  fileName: string;
  contentType?: string;
  contentDisposition?: string;
  contentHash: string;
  abortSignal?: AbortSignal;
}

export interface BlobStorageService {
  resolveBufferLocation(options: BlobStoragePutOptions): BlobLocation;
  ensureBufferAtLocation(
    buffer: Buffer,
    location: BlobLocation,
    options: BlobStoragePutOptions,
  ): Promise<void>;
  ensureFileAtLocation(
    filePath: string,
    fileSize: number,
    location: BlobLocation,
    options: BlobStoragePutOptions,
  ): Promise<void>;
  appendToBlob(blobName: string, chunk: Buffer, contentType?: string): Promise<void>;
  generateBlobSasUrl(
    blobName: string,
    bucketName?: string,
    delivery?: { expiresAt: Date; ttlSeconds: number },
  ): Promise<string>;
  blobExists(blobName: string, bucketName?: string, options?: { abortSignal?: AbortSignal }): Promise<boolean>;
  uploadVideoBufferToBlob(
    buffer: Buffer,
    userId?: string
  ): Promise<string>;
  openBlob?(location: BlobLocation, signal?: AbortSignal): Promise<AsyncIterable<Uint8Array>>;
  downloadBlob(blobName: string, bucketName?: string, options?: { maxBytes: number; offset?: number; abortSignal?: AbortSignal }): Promise<Buffer>;
  uploadToBlob(
    data: string,
    type: BlobType,
    fileExtension: string,
    path?: string
  ): Promise<string>;
  deleteBlob(blobName: string, bucketName?: string, options?: { abortSignal?: AbortSignal }): Promise<void>;
  uploadBase64ImageToBlob(base64Data: string, type: BlobType, userId?: string): Promise<string>;
  uploadImageToBlob(base64Data: string, type: BlobType, userId?: string, blobPath?: string, customFileName?: string): Promise<BlobLocation>;
  uploadVideoToBlob(buffer: Buffer, userId?: string): Promise<BlobLocation>;
  uploadFileToBlob(filePath: string, blobPath?: string): Promise<string>;
  uploadFileBufferToBlob(buffer: Buffer, fileExtension?: string, path?: string, customFileName?: string): Promise<string>;
  uploadBufferToBlobLocation(buffer: Buffer, options: {
    extension: string;
    path: string;
    fileName: string;
    contentType?: string;
    contentDisposition?: string;
  }): Promise<BlobLocation>;
  uploadWebhookPayload(provider: string, externalId: string, payload: any): Promise<string>;
}
