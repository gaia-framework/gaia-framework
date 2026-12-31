import { trimSlashes, trimTrailingSlashes } from "../../../../../shared/utils/trimSlashes.js";
import {
  constants as fsConstants,
  createReadStream,
} from "node:fs";
import {
  access,
  copyFile,
  link,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import type { BlobLocation } from "../../../../domain/models/files/BlobLocation.js";
import type {
  BlobStoragePutOptions,
  BlobStorageService,
} from "../../../../domain/ports/services/storage/BlobStorageService.js";
import {
  BlobContentNotFoundError,
  BlobRangeNotSatisfiableError,
  InvalidBlobDeliveryTokenError,
  type SignedBlobContentResult,
  type SignedBlobContentService,
} from "../../../../domain/ports/services/storage/SignedBlobContentService.js";
import { BlobType } from "../../../../domain/types/BlobType.js";
import CoreTypes from "../../../di/types.js";
import type {
  ObjectStorageLifecycleService,
  ObjectStorageTargetPreparationResult,
} from "../ObjectStorageLifecycleService.js";
import type { MediaRepository } from '../../../../domain/ports/repositories/media/MediaRepository.js';

interface DeliveryTokenPayload {
  readonly version: 1;
  readonly mediaId: string;
  readonly expiresAt: number;
}

interface ParsedRange {
  readonly start: number;
  readonly end: number;
}

const DELIVERY_PATH = "/media/content";
const MAX_TOKEN_LENGTH = 16_384;

@injectable()
export class FilesystemBlobStorageService implements
  BlobStorageService,
  ObjectStorageLifecycleService,
  SignedBlobContentService {
  private readonly rootDirectory: string;
  private readonly bucket: string;
  private readonly signingKey?: string;
  private readonly signedUrlTtlSeconds: number;
  private readonly publicApiBaseUrl: string;
  private readonly writeQueues = new Map<string, Promise<void>>();

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.MediaRepository) private readonly mediaRepository: MediaRepository,
  ) {
    const configuredRoot = this.configService.getString("objectStorage.filesystem.rootDirectory");
    const configBase = process.env.GAIA_FRAMEWORK_CONFIG_DIR?.trim() || process.cwd();
    this.rootDirectory = isAbsolute(configuredRoot)
      ? resolve(configuredRoot)
      : resolve(configBase, configuredRoot);
    this.bucket = this.validateBucket(
      this.configService.getString("objectStorage.filesystem.bucketName"),
    );
    this.signingKey = this.configService
      .getOptionalString("objectStorage.delivery.signingKey")
      ?.trim() || undefined;
    this.signedUrlTtlSeconds = this.configService.getNumber(
      "objectStorage.delivery.signedUrlTtlSeconds",
    );
    this.publicApiBaseUrl = this.resolvePublicApiBaseUrl();
  }

  async checkTarget(): Promise<boolean> {
    try {
      const target = this.resolveBucketPath(this.bucket);
      await this.assertSafeExistingPath(target, true);
      await this.probeTarget(target);
      return true;
    } catch {
      return false;
    }
  }

  async ensureTargetExists(): Promise<ObjectStorageTargetPreparationResult> {
    const target = this.resolveBucketPath(this.bucket);
    const existed = await this.directoryExists(target);
    await this.ensureDirectory(target);
    await this.assertSafeExistingPath(target, true);
    await this.probeTarget(target);
    return { created: !existed };
  }

  async appendToBlob(blobName: string, chunk: Buffer): Promise<void> {
    const queueKey = `${this.bucket}/${blobName}`;
    await this.enqueueWrite(queueKey, async () => {
      let current: Buffer<ArrayBufferLike> = Buffer.alloc(0);
      let exists = true;
      try {
        current = await this.downloadBlob(blobName);
      } catch (error) {
        if (!(error instanceof BlobContentNotFoundError)) throw error;
        exists = false;
      }
      const appended = Buffer.concat([current, chunk]);
      if (exists) {
        await this.replaceObjectNow(this.bucket, blobName, appended);
      } else {
        await this.writeObjectNow(this.bucket, blobName, appended);
      }
    });
  }

  async generateBlobSasUrl(
    blobName: string,
    bucketName?: string,
    delivery?: { expiresAt: Date; ttlSeconds: number },
  ): Promise<string> {
    void blobName;
    void bucketName;
    void delivery;
    return this.rejectLegacyUrlUpload();
  }

  async createSignedContentUrl(mediaId: string): Promise<{ url: string; expiresAt: Date }> {
    const media = await this.mediaRepository.findById(mediaId);
    if (!media || media.status !== 'ready') throw new BlobContentNotFoundError();
    const expiresAtSeconds = Math.floor(Date.now() / 1_000) + this.signedUrlTtlSeconds;
    const expiresAt = new Date(expiresAtSeconds * 1_000);
    const token = this.signDeliveryToken({
      version: 1,
      mediaId,
      expiresAt: expiresAtSeconds,
    });
    return {
      url: `${this.publicApiBaseUrl}${DELIVERY_PATH}/${encodeURIComponent(token)}`,
      expiresAt,
    };
  }

  async blobExists(blobName: string, bucketName?: string, options?: { abortSignal?: AbortSignal }): Promise<boolean> {
    options?.abortSignal?.throwIfAborted();
    try {
      const target = this.resolveObjectPath(bucketName ?? this.bucket, blobName);
      await this.assertSafeExistingPath(target, false);
      options?.abortSignal?.throwIfAborted();
      return true;
    } catch (error) {
      if (this.isMissingFileError(error)) return false;
      throw error;
    }
  }

  async openBlob(location: BlobLocation, signal?: AbortSignal): Promise<AsyncIterable<Uint8Array>> {
    const target = this.resolveObjectPath(location.bucket ?? this.bucket, location.key);
    await this.assertSafeExistingPath(target, false);
    return createReadStream(target, { signal });
  }

  async downloadBlob(blobName: string, bucketName?: string, options?: { maxBytes: number; offset?: number; abortSignal?: AbortSignal }): Promise<Buffer> {
    const target = this.resolveObjectPath(bucketName ?? this.bucket, blobName);
    try {
      await this.assertSafeExistingPath(target, false);
      if (options) {
        options.abortSignal?.throwIfAborted();
        const chunks: Buffer[] = [];
        let size = 0;
        const stream = createReadStream(target, {
          signal: options.abortSignal,
          ...(options.offset !== undefined && { start: options.offset, end: options.offset + options.maxBytes - 1 }),
        });
        for await (const chunk of stream) {
          size += (chunk as Buffer).length;
          if (size > options.maxBytes) throw new Error('Stored media exceeds the requested byte limit');
          chunks.push(chunk as Buffer);
        }
        return Buffer.concat(chunks);
      }
      return await readFile(target);
    } catch (error) {
      if (this.isMissingFileError(error)) throw new BlobContentNotFoundError();
      throw error;
    }
  }

  async uploadToBlob(
    data: string,
    type: BlobType,
    fileExtension: string,
    path = "temp",
  ): Promise<string> {
    void data;
    void type;
    void fileExtension;
    void path;
    return this.rejectLegacyUrlUpload();
  }

  async uploadBase64ImageToBlob(
    base64Data: string,
    type: BlobType,
    userId?: string,
  ): Promise<string> {
    void base64Data;
    void type;
    void userId;
    return this.rejectLegacyUrlUpload();
  }

  async uploadImageToBlob(
    base64Data: string,
    type: BlobType,
    userId?: string,
    blobPath?: string,
    customFileName?: string,
  ): Promise<BlobLocation> {
    const path = blobPath
      ? this.validateKey(blobPath)
      : userId
        ? `users/${this.safeSegment(userId)}/images`
        : "images";
    const fileName = customFileName
      ? this.validateFileName(customFileName)
      : `${type}-${Date.now()}.png`;
    const key = `${path}/${fileName}`;
    await this.writeObject(this.bucket, key, Buffer.from(base64Data, "base64"));
    return { bucket: this.bucket, key };
  }

  async uploadVideoToBlob(buffer: Buffer, userId?: string): Promise<BlobLocation> {
    const prefix = userId ? `users/${this.safeSegment(userId)}/videos` : "videos";
    const key = `${prefix}/${BlobType.Video}-${Date.now()}.mp4`;
    await this.writeObject(this.bucket, key, buffer);
    return { bucket: this.bucket, key };
  }

  async uploadVideoBufferToBlob(buffer: Buffer, userId?: string): Promise<string> {
    void buffer;
    void userId;
    return this.rejectLegacyUrlUpload();
  }

  async uploadFileToBlob(filePath: string, blobPath = "temp"): Promise<string> {
    void filePath;
    void blobPath;
    return this.rejectLegacyUrlUpload();
  }

  async uploadFileBufferToBlob(
    buffer: Buffer,
    fileExtension = "bin",
    path = "temp",
    customFileName?: string,
  ): Promise<string> {
    void buffer;
    void fileExtension;
    void path;
    void customFileName;
    return this.rejectLegacyUrlUpload();
  }

  async uploadBufferToBlobLocation(
    buffer: Buffer,
    options: {
      extension: string;
      path: string;
      fileName: string;
      contentType?: string;
      contentDisposition?: string;
    },
  ): Promise<BlobLocation> {
    const location = this.resolveBufferLocation({ ...options, contentHash: createHash('sha256').update(buffer).digest('hex') });
    const key = location.key;
    await this.writeObject(this.bucket, key, buffer);
    return { bucket: this.bucket, key };
  }

  resolveBufferLocation(options: BlobStoragePutOptions): BlobLocation {
    return {
      bucket: this.bucket,
      key: `${this.validateKey(options.path)}/${this.validateFileName(options.fileName)}.${this.safeExtension(options.extension)}`,
    };
  }

  async ensureBufferAtLocation(
    buffer: Buffer,
    location: BlobLocation,
    options: BlobStoragePutOptions,
  ): Promise<void> {
    options.abortSignal?.throwIfAborted();
    const expected = this.resolveBufferLocation(options);
    if (location.bucket !== expected.bucket || location.key !== expected.key) {
      throw new Error('Filesystem object location does not match the upload intent');
    }
    const actualHash = createHash('sha256').update(buffer).digest('hex');
    if (actualHash !== options.contentHash) {
      throw new Error('Filesystem object content hash does not match the upload intent');
    }
    await this.writeObject(location.bucket, location.key, buffer);
    options.abortSignal?.throwIfAborted();
  }

  async ensureFileAtLocation(
    filePath: string,
    fileSize: number,
    location: BlobLocation,
    options: BlobStoragePutOptions,
  ): Promise<void> {
    options.abortSignal?.throwIfAborted();
    const expected = this.resolveBufferLocation(options);
    if (location.bucket !== expected.bucket || location.key !== expected.key) {
      throw new Error('Filesystem object location does not match the upload intent');
    }
    const source = await stat(filePath);
    if (!source.isFile() || source.size !== fileSize || await this.hashFile(filePath) !== options.contentHash) {
      throw new Error('Filesystem staged file does not match the upload intent');
    }
    await this.writeFileObject(location.bucket, location.key, filePath, fileSize, options.contentHash);
    options.abortSignal?.throwIfAborted();
  }

  async deleteBlob(blobName: string, bucketName?: string, options?: { abortSignal?: AbortSignal }): Promise<void> {
    options?.abortSignal?.throwIfAborted();
    const target = this.resolveObjectPath(bucketName ?? this.bucket, blobName);
    try {
      await this.assertSafeExistingPath(target, false);
      options?.abortSignal?.throwIfAborted();
      await rm(target);
    } catch (error) {
      if (this.isMissingFileError(error)) return;
      throw error;
    }
  }

  async uploadWebhookPayload(provider: string, externalId: string, payload: unknown): Promise<string> {
    const now = new Date();
    const datePath = [
      now.getUTCFullYear(),
      String(now.getUTCMonth() + 1).padStart(2, "0"),
      String(now.getUTCDate()).padStart(2, "0"),
    ].join("/");
    const key = `webhooks/${this.safeSegment(provider)}/${datePath}/${this.safeSegment(externalId)}.json`;
    await this.writeObject(this.bucket, key, Buffer.from(JSON.stringify(payload)));
    return key;
  }

  async openSignedContent(token: string, rangeHeader?: string): Promise<SignedBlobContentResult> {
    const payload = this.verifyDeliveryToken(token);
    const media = await this.mediaRepository.findById(payload.mediaId);
    if (!media || media.status !== 'ready') throw new BlobContentNotFoundError();
    const target = this.resolveObjectPath(media.bucket, media.key);
    try {
      await this.assertSafeExistingPath(target, false);
      const metadata = await stat(target);
      if (!metadata.isFile()) throw new BlobContentNotFoundError();
      const range = this.parseRange(rangeHeader, metadata.size);
      const downloadContentDisposition = `attachment; filename="${this.safeDeliveryFileName(media.fileName, media.id, media.mimeType)}"`;
      return {
        stream: createReadStream(target, range),
        contentType: media.mimeType,
        contentDisposition: media.type === "document" || media.type === 'file'
          ? downloadContentDisposition
          : "inline",
        downloadContentDisposition,
        contentLength: range ? range.end - range.start + 1 : metadata.size,
        totalLength: metadata.size,
        etag: `W/"${metadata.size.toString(16)}-${Math.trunc(metadata.mtimeMs).toString(16)}"`,
        lastModified: metadata.mtime,
        range,
      };
    } catch (error) {
      if (error instanceof BlobRangeNotSatisfiableError) throw error;
      if (error instanceof BlobContentNotFoundError || this.isMissingFileError(error)) {
        throw new BlobContentNotFoundError();
      }
      throw error;
    }
  }

  private resolvePublicApiBaseUrl(): string {
    const explicit = this.configService.getOptionalString('publicApiBaseUrl')?.trim();
    if (explicit) return trimTrailingSlashes(explicit);
    const baseUrl = trimTrailingSlashes(this.configService.getString('apiBaseUrl').trim());
    const basePathValue = this.configService.getString('apiBasePath').trim();
    const basePath = basePathValue === '/'
      ? ''
      : `/${trimSlashes(basePathValue)}`;
    return `${baseUrl}${basePath}`;
  }

  private safeDeliveryExtension(mimeType: string): string {
    const extensions: Record<string, string> = {
      "application/pdf": "pdf",
      "text/plain": "txt",
      "text/markdown": "md",
    };
    const normalizedMimeType = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
    return extensions[normalizedMimeType] ?? "bin";
  }

  private safeDeliveryFileName(fileName: string | undefined, mediaId: string, mimeType: string): string {
    const safe = fileName && this.replaceUnsafeFileNameCharacters(fileName.trim()).slice(0, 180);
    return safe || `gaia-file-${mediaId}.${this.safeDeliveryExtension(mimeType)}`;
  }

  private replaceUnsafeFileNameCharacters(value: string): string {
    return Array.from(value, character => {
      const code = character.charCodeAt(0);
      return code <= 31 || code === 127 || '"\\/'.includes(character) ? '-' : character;
    }).join('');
  }

  private async writeObject(bucket: string, key: string, data: Buffer): Promise<void> {
    const queueKey = `${bucket}/${key}`;
    await this.enqueueWrite(queueKey, () => this.writeObjectNow(bucket, key, data));
  }

  private async writeFileObject(
    bucket: string,
    key: string,
    sourcePath: string,
    expectedSize: number,
    expectedHash: string,
  ): Promise<void> {
    const queueKey = `${bucket}/${key}`;
    await this.enqueueWrite(queueKey, async () => {
      const target = this.resolveObjectPath(bucket, key);
      const parent = dirname(target);
      await this.ensureDirectory(parent);
      await this.assertSafeExistingPath(parent, true);
      const temporary = `${target}.tmp-${randomUUID()}`;
      try {
        await copyFile(sourcePath, temporary, fsConstants.COPYFILE_EXCL);
        try {
          await link(temporary, target);
        } catch (error) {
          const code = this.errorCode(error);
          if (code !== 'EEXIST' && code !== 'EPERM') throw error;
          await this.assertExistingFileMatches(target, expectedSize, expectedHash);
        }
      } finally {
        await rm(temporary, { force: true }).catch(() => undefined);
      }
    });
  }

  private async assertExistingFileMatches(
    target: string,
    expectedSize: number,
    expectedHash: string,
  ): Promise<void> {
    await this.assertSafeExistingPath(target, false);
    const existing = await stat(target);
    if (existing.size !== expectedSize || await this.hashFile(target) !== expectedHash) {
      throw new Error('Filesystem object key already contains different content');
    }
  }

  private async hashFile(filePath: string): Promise<string> {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
    return hash.digest('hex');
  }

  private async enqueueWrite(queueKey: string, write: () => Promise<void>): Promise<void> {
    const previous = this.writeQueues.get(queueKey) ?? Promise.resolve();
    const operation = previous
      .catch(() => undefined)
      .then(write);
    this.writeQueues.set(queueKey, operation);
    try {
      await operation;
    } finally {
      if (this.writeQueues.get(queueKey) === operation) this.writeQueues.delete(queueKey);
    }
  }

  private async replaceObjectNow(bucket: string, key: string, data: Buffer): Promise<void> {
    const target = this.resolveObjectPath(bucket, key);
    const parent = dirname(target);
    await this.ensureDirectory(parent);
    await this.assertSafeExistingPath(parent, true);
    await this.assertSafeExistingPath(target, false);
    const temporary = `${target}.tmp-${randomUUID()}`;
    try {
      await writeFile(temporary, data, { flag: "wx", mode: 0o600 });
      await rename(temporary, target);
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  private async writeObjectNow(bucket: string, key: string, data: Buffer): Promise<void> {
    const target = this.resolveObjectPath(bucket, key);
    const parent = dirname(target);
    await this.ensureDirectory(parent);
    await this.assertSafeExistingPath(parent, true);
    const temporary = `${target}.tmp-${randomUUID()}`;
    try {
      await writeFile(temporary, data, { flag: "wx", mode: 0o600 });
      try {
        await link(temporary, target);
      } catch (error) {
        const code = this.errorCode(error);
        if (code !== "EEXIST" && code !== "EPERM") throw error;
        await this.assertExistingObjectMatches(target, data);
      }
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  private async assertExistingObjectMatches(target: string, expected: Buffer): Promise<void> {
    await this.assertSafeExistingPath(target, false);
    const existing = await readFile(target);
    if (!existing.equals(expected)) {
      throw new Error("Filesystem object key already contains different content");
    }
  }

  private resolveBucketPath(bucket: string): string {
    return this.assertContained(resolve(this.rootDirectory, this.validateBucket(bucket)));
  }

  private resolveObjectPath(bucket: string, key: string): string {
    const segments = this.validateKey(key).split("/");
    return this.assertContained(resolve(this.resolveBucketPath(bucket), ...segments));
  }

  private assertContained(target: string): string {
    const pathFromRoot = relative(this.rootDirectory, target);
    if (!pathFromRoot || (!pathFromRoot.startsWith(`..${sep}`) && pathFromRoot !== ".." && !isAbsolute(pathFromRoot))) {
      return target;
    }
    throw new Error("Invalid filesystem object path");
  }

  private async ensureDirectory(target: string): Promise<void> {
    const containedTarget = this.assertContained(target);
    await mkdir(this.rootDirectory, { recursive: true, mode: 0o700 });
    const rootStat = await lstat(this.rootDirectory);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      throw new Error("Filesystem storage root has an invalid type");
    }

    const pathFromRoot = relative(this.rootDirectory, containedTarget);
    if (!pathFromRoot) return;
    let current = this.rootDirectory;
    for (const segment of pathFromRoot.split(sep)) {
      current = resolve(current, segment);
      try {
        await this.assertDirectory(current);
      } catch (error) {
        if (!this.isMissingFileError(error)) throw error;
        try {
          await mkdir(current, { mode: 0o700 });
        } catch (mkdirError) {
          if (this.errorCode(mkdirError) !== "EEXIST") throw mkdirError;
        }
        await this.assertDirectory(current);
      }
    }
  }

  private async assertDirectory(target: string): Promise<void> {
    const targetStat = await lstat(target);
    if (!targetStat.isDirectory() || targetStat.isSymbolicLink()) {
      throw new Error("Filesystem storage directory has an invalid type");
    }
  }

  private async directoryExists(target: string): Promise<boolean> {
    try {
      const targetStat = await lstat(target);
      return targetStat.isDirectory() && !targetStat.isSymbolicLink();
    } catch (error) {
      if (this.isMissingFileError(error)) return false;
      throw error;
    }
  }

  private async probeTarget(target: string): Promise<void> {
    await access(target, fsConstants.R_OK | fsConstants.W_OK);
    const probe = resolve(target, `.gaia-storage-probe-${randomUUID()}`);
    try {
      await writeFile(probe, Buffer.from("ready"), { flag: "wx", mode: 0o600 });
    } finally {
      await rm(probe, { force: true }).catch(() => undefined);
    }
  }

  private async assertSafeExistingPath(target: string, allowDirectory: boolean): Promise<void> {
    const root = await realpath(this.rootDirectory);
    const actual = await realpath(target);
    const pathFromRoot = relative(root, actual);
    if (pathFromRoot === ".." || pathFromRoot.startsWith(`..${sep}`) || isAbsolute(pathFromRoot)) {
      throw new Error("Filesystem object path escapes the configured root");
    }
    const targetStat = await lstat(target);
    if (targetStat.isSymbolicLink() || (allowDirectory ? !targetStat.isDirectory() : !targetStat.isFile())) {
      throw new Error("Filesystem object path has an invalid type");
    }
  }

  private validateBucket(bucket: string): string {
    const value = bucket.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(value)) {
      throw new Error("Invalid filesystem storage bucket name");
    }
    return value;
  }

  private validateKey(key: string): string {
    const value = key.trim().replace(/\/{2,}/g, "/");
    if (!value || value.includes("\\") || value.includes("\0") || isAbsolute(value)) {
      throw new Error("Invalid filesystem object key");
    }
    const segments = value.split("/");
    if (segments.some(segment => !segment || segment === "." || segment === "..")) {
      throw new Error("Invalid filesystem object key");
    }
    return segments.join("/");
  }

  private safeSegment(value: string): string {
    const segment = value.trim().replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 160);
    if (!segment || segment === "." || segment === "..") throw new Error("Invalid storage path segment");
    return segment;
  }

  private validateFileName(value: string): string {
    if (value.includes("/") || value.includes("\\")) throw new Error("Invalid storage file name");
    return this.safeSegment(value);
  }

  private safeExtension(value: string): string {
    const extension = value.trim().replace(/^\./, "").toLowerCase();
    if (!/^[a-z0-9]{1,12}$/.test(extension)) throw new Error("Invalid storage file extension");
    return extension;
  }

  private signDeliveryToken(payload: DeliveryTokenPayload): string {
    const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const signature = createHmac("sha256", this.requireSigningKey()).update(encoded).digest("base64url");
    return `${encoded}.${signature}`;
  }

  private verifyDeliveryToken(token: string): DeliveryTokenPayload {
    if (!token || token.length > MAX_TOKEN_LENGTH) throw new InvalidBlobDeliveryTokenError();
    const [encoded, suppliedSignature, extra] = token.split(".");
    if (!encoded || !suppliedSignature || extra) throw new InvalidBlobDeliveryTokenError();
    const expectedSignature = createHmac("sha256", this.requireSigningKey()).update(encoded).digest();
    let supplied: Buffer;
    try {
      supplied = Buffer.from(suppliedSignature, "base64url");
    } catch {
      throw new InvalidBlobDeliveryTokenError();
    }
    if (supplied.toString("base64url") !== suppliedSignature
      || supplied.length !== expectedSignature.length
      || !timingSafeEqual(supplied, expectedSignature)) {
      throw new InvalidBlobDeliveryTokenError();
    }
    try {
      const candidate = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Partial<DeliveryTokenPayload>;
      if (
        candidate.version !== 1
        || typeof candidate.mediaId !== "string"
        || !/^[0-9a-f-]{36}$/i.test(candidate.mediaId)
        || typeof candidate.expiresAt !== "number"
        || !Number.isSafeInteger(candidate.expiresAt)
        || candidate.expiresAt <= Math.floor(Date.now() / 1000)
      ) {
        throw new InvalidBlobDeliveryTokenError();
      }
      return {
        version: 1,
        mediaId: candidate.mediaId,
        expiresAt: candidate.expiresAt,
      };
    } catch (error) {
      if (error instanceof InvalidBlobDeliveryTokenError) throw error;
      throw new InvalidBlobDeliveryTokenError();
    }
  }

  private requireSigningKey(): string {
    if (!this.signingKey) {
      throw new Error("Filesystem signed delivery is not configured");
    }
    return this.signingKey;
  }

  private parseRange(rangeHeader: string | undefined, totalLength: number): ParsedRange | undefined {
    if (!rangeHeader) return undefined;
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match || (!match[1] && !match[2]) || totalLength <= 0) {
      throw new BlobRangeNotSatisfiableError(totalLength);
    }
    let start: number;
    let end: number;
    if (!match[1]) {
      const suffixLength = Number(match[2]);
      if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
        throw new BlobRangeNotSatisfiableError(totalLength);
      }
      start = Math.max(0, totalLength - suffixLength);
      end = totalLength - 1;
    } else {
      start = Number(match[1]);
      end = match[2] ? Number(match[2]) : totalLength - 1;
    }
    if (
      !Number.isSafeInteger(start)
      || !Number.isSafeInteger(end)
      || start < 0
      || end < start
      || start >= totalLength
    ) {
      throw new BlobRangeNotSatisfiableError(totalLength);
    }
    return { start, end: Math.min(end, totalLength - 1) };
  }

  private contentTypeForKey(key: string): string {
    const extension = extname(key).toLowerCase();
    const types: Record<string, string> = {
      ".aac": "audio/aac",
      ".gif": "image/gif",
      ".jpeg": "image/jpeg",
      ".jpg": "image/jpeg",
      ".json": "application/json",
      ".m4a": "audio/mp4",
      ".mp3": "audio/mpeg",
      ".mp4": "video/mp4",
      ".pdf": "application/pdf",
      ".png": "image/png",
      ".txt": "text/plain; charset=utf-8",
      ".wav": "audio/wav",
      ".webm": "video/webm",
      ".webp": "image/webp",
    };
    return types[extension] ?? "application/octet-stream";
  }

  private isMissingFileError(error: unknown): boolean {
    return this.errorCode(error) === "ENOENT";
  }

  private errorCode(error: unknown): string {
    return error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code)
      : "";
  }

  private rejectLegacyUrlUpload(): never {
    throw new Error(
      "Filesystem delivery requires media registration; use ObjectStorageService and ContentMediaService",
    );
  }
}
