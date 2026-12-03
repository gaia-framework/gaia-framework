import { inject, injectable } from "inversify";
import type { BlobLocation } from "../../../domain/models/files/BlobLocation.js";
import type { BlobStorageService } from "../../../domain/ports/services/storage/BlobStorageService.js";
import type {
  ObjectStoragePutOptions,
  ObjectStorageService,
} from "../../../domain/ports/services/storage/ObjectStorageService.js";
import CoreTypes from "../../di/types.js";

@injectable()
export class ObjectStorageServiceAdapter implements ObjectStorageService {
  constructor(
    @inject(CoreTypes.BlobStorageService)
    private readonly legacyStorage: BlobStorageService,
  ) {}

  resolveObjectLocation(options: ObjectStoragePutOptions): BlobLocation {
    return this.legacyStorage.resolveBufferLocation(options);
  }

  ensureObject(
    location: BlobLocation,
    data: Buffer,
    options: ObjectStoragePutOptions,
  ): Promise<void> {
    return this.legacyStorage.ensureBufferAtLocation(data, location, options);
  }

  ensureFile(
    location: BlobLocation,
    filePath: string,
    fileSize: number,
    options: ObjectStoragePutOptions,
  ): Promise<void> {
    return this.legacyStorage.ensureFileAtLocation(filePath, fileSize, location, options);
  }

  getObject(location: BlobLocation, options?: { maxBytes: number; abortSignal?: AbortSignal }): Promise<Buffer> {
    return this.legacyStorage.downloadBlob(location.key, location.bucket, options);
  }

  objectExists(location: BlobLocation, options?: { abortSignal?: AbortSignal }): Promise<boolean> {
    return this.legacyStorage.blobExists(location.key, location.bucket, options);
  }

  appendObject(location: BlobLocation, chunk: Buffer): Promise<void> {
    return this.legacyStorage.appendToBlob(location.key, chunk);
  }

  deleteObject(location: BlobLocation, options?: { abortSignal?: AbortSignal }): Promise<void> {
    return this.legacyStorage.deleteBlob(location.key, location.bucket, options);
  }

  async createSignedReadUrl(location: BlobLocation, ttlSeconds: number) {
    const expiresAt = new Date(Date.now() + ttlSeconds * 1_000);
    return {
      url: await this.legacyStorage.generateBlobSasUrl(location.key, location.bucket, { expiresAt, ttlSeconds }),
      expiresAt,
    };
  }
}
