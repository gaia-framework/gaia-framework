import { inject, injectable } from "inversify";
import {
  BlobServiceClient,
  BlockBlobClient,
  BlobSASPermissions,
  StorageSharedKeyCredential,
  generateBlobSASQueryParameters
} from "@azure/storage-blob";
import path from "node:path";
import { originalRecoveryOwnedConfigurationClient } from "../../../../../shared/runtime/RecoverySourceConfigurationClient.js";
import { RecoveryOwnedAzureBlobHttpClient, type RecoveryOwnedAzureBlobConnection } from "./RecoveryOwnedAzureBlobHttpClient.js";
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import {
  type BlobStoragePutOptions,
  type BlobStorageService,
} from "../../../../domain/ports/services/storage/BlobStorageService.js";
import { BlobType } from "../../../../domain/types/BlobType.js";
import CoreTypes from "../../../di/types.js";
import { BlobLocation } from "../../../../domain/models/files/BlobLocation.js";
import { ConfigService } from "@gaia-framework/config";
import { resolveConfiguredHttpOrigins } from "../../../../../config/resolveConfiguredOrigins.js";
import {
  ObjectStorageLifecycleService,
  ObjectStorageTargetPreparationResult,
} from "../ObjectStorageLifecycleService.js";

const AZURITE_ACCOUNT_NAME = "devstoreaccount1";
const AZURITE_ACCOUNT_KEY = "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==";

type AzureBlobStorageMode = "cloud" | "azurite" | "recovery-owned";

interface AzureBlobStorageConnection {
  readonly mode: AzureBlobStorageMode;
  readonly serviceClient: BlobServiceClient;
  readonly sharedKeyCredential: StorageSharedKeyCredential;
  readonly publicBlobEndpoint?: URL;
}

@injectable()
export class AzureBlobStorageService implements BlobStorageService, ObjectStorageLifecycleService {
  private connection?: AzureBlobStorageConnection;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {}

  private getBlobServiceClient(): BlobServiceClient {
    return this.getConnection().serviceClient;
  }

  private getContainerClient(containerName?: string) {
    return this.getBlobServiceClient().getContainerClient(
      containerName ?? this.configService.getString('objectStorage.azure.container'),
    );
  }

  private getSharedKeyCredential(): StorageSharedKeyCredential {
    return this.getConnection().sharedKeyCredential;
  }

  async checkTarget(): Promise<boolean> {
    return this.getContainerClient().exists();
  }

  async ensureTargetExists(): Promise<ObjectStorageTargetPreparationResult> {
    if (this.getConnection().mode !== "azurite") {
      if (!await this.getContainerClient().exists()) {
        throw new Error("Configured Azure Blob container does not exist");
      }
      return { created: false };
    }

    const result = await this.getContainerClient().createIfNotExists();
    await this.configureAzuriteCors();
    return { created: result.succeeded };
  }

  private async configureAzuriteCors(): Promise<void> {
    const allowedOrigins = resolveConfiguredHttpOrigins(this.configService);
    if (allowedOrigins.length === 0) return;

    await this.getBlobServiceClient().setProperties({
      cors: [{
        allowedOrigins: allowedOrigins.join(","),
        allowedMethods: "GET,HEAD,OPTIONS",
        allowedHeaders: "range,x-ms-*",
        exposedHeaders: "accept-ranges,content-length,content-range,content-type,etag,last-modified,x-ms-*",
        maxAgeInSeconds: 3600,
      }],
    });
  }

  async openBlob(location: BlobLocation, signal?: AbortSignal): Promise<AsyncIterable<Uint8Array>> {
    const blob = this.getContainerClient(location.bucket).getBlobClient(location.key);
    const stream = (await blob.download(0, undefined, { abortSignal: signal })).readableStreamBody;
    if (!stream) throw new Error('No media stream returned.');
    return stream as AsyncIterable<Uint8Array>;
  }

  async downloadBlob(blobName: string, bucketName?: string, options?: { maxBytes: number; offset?: number; abortSignal?: AbortSignal }): Promise<Buffer> {
    const containerClient = this.getContainerClient(bucketName);
    const blobClient = containerClient.getBlobClient(blobName);
    const count = options?.offset === undefined ? undefined : options.maxBytes;
    const downloadResponse = options
      ? await blobClient.download(options.offset ?? 0, count, {
          abortSignal: options.abortSignal,
        })
      : await blobClient.download();
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of downloadResponse.readableStreamBody!) {
      options?.abortSignal?.throwIfAborted();
      size += (chunk as Buffer).length;
      if (options && size > options.maxBytes) throw new Error('Stored media exceeds the requested byte limit');
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
  }

  async appendToBlob(blobName: string, chunk: Buffer, contentType: string = 'audio/webm'): Promise<void> {
    const containerClient = this.getContainerClient();
    const appendBlobClient = containerClient.getAppendBlobClient(blobName);

    const exists = await appendBlobClient.exists();
    if (!exists) {
      await appendBlobClient.create({
        blobHTTPHeaders: {
          blobContentType: contentType
        }
      });
    }

    await appendBlobClient.appendBlock(chunk, chunk.length);
  }

  async generateBlobSasUrl(
    blobName: string,
    bucketName?: string,
    delivery?: { expiresAt: Date; ttlSeconds: number },
  ): Promise<string> {
    const containerName = bucketName ?? this.configService.getString('objectStorage.azure.container');
    const containerClient = this.getContainerClient(containerName);
    const blobClient = containerClient.getBlobClient(blobName);

    const sasOptions = {
      containerName,
      blobName,
      permissions: BlobSASPermissions.parse("r"),
      startsOn: new Date(Date.now() - 5 * 60 * 1000),
      expiresOn: delivery?.expiresAt ?? new Date(Date.now() + 3600 * 1000),
    };

    const sharedKeyCredential = this.getSharedKeyCredential();

    const sasToken = generateBlobSASQueryParameters(sasOptions, sharedKeyCredential).toString();

    const signedUrl = new URL(blobClient.url);
    signedUrl.search = sasToken;
    const publicEndpoint = this.getConnection().publicBlobEndpoint;
    if (publicEndpoint) {
      signedUrl.protocol = publicEndpoint.protocol;
      signedUrl.hostname = publicEndpoint.hostname;
      signedUrl.port = publicEndpoint.port;
    }
    return signedUrl.toString();
  }

  async blobExists(blobName: string, bucketName?: string, options?: { abortSignal?: AbortSignal }): Promise<boolean> {
    options?.abortSignal?.throwIfAborted();
    const containerClient = this.getContainerClient(bucketName);
    const blobClient = containerClient.getBlobClient(blobName);

    try {
      await blobClient.getProperties(options);
      return true;
    } catch (error: any) {
      if (error?.statusCode === 404 || error?.code === "BlobNotFound") {
        return false;
      }
      throw error;
    }
  }

  async uploadToBlob(data: string, type: BlobType, fileExtension: string, path: string = "temp"): Promise<string> {
    const blobContainerClient = this.getContainerClient();
    const blobName = `${path}/${type}-${Date.now()}.${fileExtension}`;
    const blockBlobClient = blobContainerClient.getBlockBlobClient(blobName);

    this.loggerService.info("Uploading object to Azure Blob Storage", { objectType: type });

    await blockBlobClient.upload(data, data.length);

    return this.generateBlobSasUrl(blobName);
  }

  async uploadFileToBlob(filePath: string, blobPath: string = "temp"): Promise<string> {
    const blobType: BlobType = BlobType.File;
    const originalFileName = path.basename(filePath);
    const blobContainerClient = this.getContainerClient();
    const fileExtension = path.extname(filePath);
    const blobName = `${blobPath}/${blobType}-${originalFileName.split('.')[0]}-${Date.now()}${fileExtension}`;
    const blockBlobClient = blobContainerClient.getBlockBlobClient(blobName);

    this.loggerService.info("Uploading object to Azure Blob Storage", { objectType: blobType });

    // Read the file as a buffer to handle both text and binary files correctly
    const data = await fs.readFile(filePath);
    await blockBlobClient.upload(data, data.length);

    return this.generateBlobSasUrl(blobName);
  }

  async uploadFileBufferToBlob(
    buffer: Buffer,
    fileType?: string,
    path: string = "temp",
    customFileName?: string
  ): Promise<string> {
    const blobType: BlobType = BlobType.File;
    const blobContainerClient = this.getContainerClient();
    const blobName = customFileName
      ? `${path}/${customFileName}`
      : `${path}/${blobType}-${Date.now()}${fileType ? `.${fileType}` : '.txt'}`;
    const blockBlobClient = blobContainerClient.getBlockBlobClient(blobName);

    this.loggerService.info("Uploading object to Azure Blob Storage", { objectType: blobType });

    await blockBlobClient.upload(buffer, buffer.length);

    return this.generateBlobSasUrl(blobName);
  }

  async uploadBufferToBlobLocation(
    buffer: Buffer,
    options: { extension: string; path: string; fileName: string; contentType?: string; contentDisposition?: string }
  ): Promise<BlobLocation> {
    const contentHash = createHash('sha256').update(buffer).digest('hex');
    const location = this.resolveBufferLocation({ ...options, contentHash });
    await this.ensureBufferAtLocation(buffer, location, { ...options, contentHash });
    return location;
  }

  resolveBufferLocation(options: BlobStoragePutOptions): BlobLocation {
    const safeExtension = options.extension.replace(/^\./, "");
    return {
      bucket: this.configService.getString('objectStorage.azure.container'),
      key: `${options.path}/${options.fileName}.${safeExtension}`,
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
      throw new Error('Azure object location does not match the upload intent');
    }
    const actualHash = createHash('sha256').update(buffer).digest('hex');
    if (actualHash !== options.contentHash) {
      throw new Error('Azure object content hash does not match the upload intent');
    }

    const blockBlobClient = this.getContainerClient(location.bucket).getBlockBlobClient(location.key);
    if (await this.azureObjectMatchesIntent(blockBlobClient, buffer.length, options)) return;
    try {
      await blockBlobClient.uploadData(buffer, {
        abortSignal: options.abortSignal,
        conditions: { ifNoneMatch: '*' },
        metadata: { gaiaContentSha256: options.contentHash },
        blobHTTPHeaders: options.contentType || options.contentDisposition ? {
          blobContentType: options.contentType,
          blobContentDisposition: options.contentDisposition,
        } : undefined,
      });
    } catch (error: any) {
      if (error?.statusCode !== 409 && error?.statusCode !== 412) throw error;
    }
    options.abortSignal?.throwIfAborted();
    if (!await this.azureObjectMatchesIntent(blockBlobClient, buffer.length, options)) {
      throw new Error('Azure object does not match the upload intent');
    }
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
      throw new Error('Azure object location does not match the upload intent');
    }
    const blockBlobClient = this.getContainerClient(location.bucket).getBlockBlobClient(location.key);
    if (await this.azureObjectMatchesIntent(blockBlobClient, fileSize, options)) return;
    try {
      await blockBlobClient.uploadFile(filePath, {
        abortSignal: options.abortSignal,
        conditions: { ifNoneMatch: '*' },
        metadata: { gaiaContentSha256: options.contentHash },
        blobHTTPHeaders: options.contentType || options.contentDisposition ? {
          blobContentType: options.contentType,
          blobContentDisposition: options.contentDisposition,
        } : undefined,
      });
    } catch (error: any) {
      if (error?.statusCode !== 409 && error?.statusCode !== 412) throw error;
    }
    options.abortSignal?.throwIfAborted();
    if (!await this.azureObjectMatchesIntent(blockBlobClient, fileSize, options)) {
      throw new Error('Azure object does not match the upload intent');
    }
  }

  async deleteBlob(blobName: string, bucketName?: string, options?: { abortSignal?: AbortSignal }): Promise<void> {
    options?.abortSignal?.throwIfAborted();
    const blobClient = this.getContainerClient(bucketName).getBlobClient(blobName);
    await blobClient.deleteIfExists(options);
  }

  async uploadBase64ImageToBlob(base64Data: string, type: BlobType, userId?: string): Promise<string> {
    const data = Buffer.from(base64Data, 'base64');

    const blobContainerClient = this.getContainerClient();
    let blobName = `${type}-${Date.now()}.png`; // File name with PNG extension
    if (userId) {
      blobName = `users/${userId}/${blobName}`; // Store in user-specific directory
    }

    const blockBlobClient = blobContainerClient.getBlockBlobClient(blobName);

    this.loggerService.info("Uploading image to Azure Blob Storage", { objectType: type });

    await blockBlobClient.upload(data, data.length, {
      blobHTTPHeaders: { blobContentType: 'image/png' }
    });

    return this.generateBlobSasUrl(blobName, this.configService.getString('objectStorage.azure.container'));
  }

  async uploadImageToBlob(
    base64Data: string,
    type: BlobType,
    userId?: string,
    blobPath?: string,
    customFileName?: string
  ): Promise<BlobLocation> {
    const data = Buffer.from(base64Data, 'base64');

    const blobContainerClient = this.getContainerClient();
    let blobName = customFileName ? `${type}-${customFileName}` : `${type}-${Date.now()}.png`;
    if (blobPath) {
      blobName = `${blobPath}/${customFileName ?? `${type}-${Date.now()}.png`}`;
    } else if (userId) {
      blobName = `users/${userId}/images/${blobName}`; // Store in user-specific directory
    }

    const blockBlobClient = blobContainerClient.getBlockBlobClient(blobName);

    this.loggerService.info("Uploading image to Azure Blob Storage", { objectType: type });

    try {
      await blockBlobClient.upload(data, data.length, {
        blobHTTPHeaders: { blobContentType: 'image/png' } // Setting content type explicitly
      });
    } catch (error) {
      this.loggerService.error("Azure Blob Storage upload failed", { category: "storage_unavailable" });
      throw error;
    }

    return { bucket: this.configService.getString('objectStorage.azure.container'), key: blobName };
  }

  async uploadVideoToBlob(buffer: Buffer, userId?: string): Promise<BlobLocation> {
    const blobType: BlobType = BlobType.Video;
    const blobContainerClient = this.getContainerClient();

    let blobName = `${blobType}-${Date.now()}.mp4`;
    if (userId) {
      blobName = `users/${userId}/videos/${blobName}`;
    }

    const blockBlobClient = blobContainerClient.getBlockBlobClient(blobName);

    this.loggerService.info("Uploading video to Azure Blob Storage");

    try {
      await blockBlobClient.upload(buffer, buffer.length, {
        blobHTTPHeaders: { blobContentType: 'video/mp4' }
      });
    } catch (error) {
      this.loggerService.error("Azure Blob Storage upload failed", { category: "storage_unavailable" });
      throw error;
    }

    return { bucket: this.configService.getString('objectStorage.azure.container'), key: blobName };
  }

  async uploadVideoBufferToBlob(buffer: Buffer, userId?: string): Promise<string> {
    const blobType: BlobType = BlobType.Video;
    const blobContainerClient = this.getContainerClient();

    let blobName = `${blobType}-${Date.now()}.mp4`;
    if (userId) {
      blobName = `users/${userId}/videos/${blobName}`;
    }

    const blockBlobClient = blobContainerClient.getBlockBlobClient(blobName);

    this.loggerService.info("Uploading video to Azure Blob Storage");

    try {
      await blockBlobClient.upload(buffer, buffer.length, {
        blobHTTPHeaders: { blobContentType: 'video/mp4' }
      });
    } catch (error) {
      this.loggerService.error("Azure Blob Storage upload failed", { category: "storage_unavailable" });
      throw error;
    }

    return this.generateBlobSasUrl(blobName, this.configService.getString('objectStorage.azure.container'));
  }

  async uploadWebhookPayload(provider: string, externalId: string, payload: any): Promise<string> {
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    const day = String(now.getUTCDate()).padStart(2, '0');
    const blobName = `webhooks/${provider}/${year}/${month}/${day}/${externalId}.json`;
    const data = JSON.stringify(payload);
    const blobContainerClient = this.getContainerClient();
    const blockBlobClient = blobContainerClient.getBlockBlobClient(blobName);
    await blockBlobClient.upload(data, data.length);
    return blobName;
  }

  private async azureObjectMatchesIntent(
    blockBlobClient: BlockBlobClient,
    expectedSize: number,
    options: BlobStoragePutOptions,
  ): Promise<boolean> {
    try {
      const properties = await blockBlobClient.getProperties({ abortSignal: options.abortSignal });
      if (Number(properties.contentLength) !== expectedSize
        || (options.contentType && properties.contentType !== options.contentType)
        || (options.contentDisposition && properties.contentDisposition !== options.contentDisposition)) {
        throw new Error('Azure object key contains conflicting content');
      }
      // Azure metadata travels as HTTP headers; proxies and SDKs can lowercase their names.
      const storedHash = Object.entries(properties.metadata ?? {}).find(([key]) => key.toLowerCase() === 'gaiacontentsha256')?.[1];
      if (storedHash !== undefined) {
        if (storedHash !== options.contentHash) throw new Error('Azure object key contains conflicting content');
        return true;
      }
      // Keep the original client, including its exact path-style account endpoint, for older objects.
      const download = await blockBlobClient.download(0, undefined, {
        abortSignal: options.abortSignal, conditions: { ifMatch: properties.etag },
      });
      if (!download.readableStreamBody) throw new Error('Azure object data is unavailable');
      const hash = createHash('sha256');
      let length = 0;
      for await (const chunk of download.readableStreamBody) {
        length += chunk.length;
        if (length > expectedSize) throw new Error('Azure object key contains conflicting content');
        hash.update(chunk);
      }
      if (length !== expectedSize || hash.digest('hex') !== options.contentHash) throw new Error('Azure object key contains conflicting content');
      return true;
    } catch (error: any) {
      if (error?.statusCode === 404 || error?.code === 'BlobNotFound') return false;
      throw error;
    }
  }

  private getConnection(): AzureBlobStorageConnection {
    this.connection ??= this.createConnection();
    return this.connection;
  }

  private createConnection(): AzureBlobStorageConnection {
    const mode = this.configService.getString("objectStorage.azure.mode") as AzureBlobStorageMode;
    if (mode === "azurite") return this.createAzuriteConnection();
    if (mode === "recovery-owned") return this.createRecoveryOwnedConnection();
    if (mode !== "cloud") throw new Error("Unsupported Azure Blob Storage mode");

    const connectionString = this.configService
      .getOptionalString("objectStorage.azure.connectionString")
      ?.trim();
    if (connectionString) {
      const accountName = readConnectionStringValue(connectionString, "AccountName");
      const accountKey = readConnectionStringValue(connectionString, "AccountKey");
      if (!accountName || !accountKey) {
        throw new Error("Azure Blob Storage connection string must use shared-key credentials");
      }
      return {
        mode: "cloud",
        serviceClient: BlobServiceClient.fromConnectionString(connectionString),
        sharedKeyCredential: new StorageSharedKeyCredential(accountName, accountKey),
      };
    }

    const accountName = this.configService.getString("objectStorage.azure.accountName").trim();
    const accountKey = this.configService.getString("objectStorage.azure.accountKey").trim();
    const sharedKeyCredential = new StorageSharedKeyCredential(accountName, accountKey);
    return {
      mode: "cloud",
      serviceClient: new BlobServiceClient(
        `https://${accountName}.blob.core.windows.net`,
        sharedKeyCredential,
      ),
      sharedKeyCredential,
    };
  }

  /** Explicit cold profile: the actual immutable configuration must already have passed A.
   * The SDK still signs the original account request; only the retained bounded client sends it.
   * No connection string/default credential, direct Azure transport, or SDK retry is permitted. */
  private createRecoveryOwnedConnection(): AzureBlobStorageConnection {
    originalRecoveryOwnedConfigurationClient(this.configService);
    const required = (name: string, preserveBytes = false): string => {
      const value = this.configService.getOptionalString(name);
      if (typeof value !== "string" || value.trim().length === 0 || !preserveBytes && value.trim() !== value) {
        throw new Error("Complete exact recovery-owned Blob configuration required");
      }
      return value;
    };
    if (this.configService.getOptionalString("objectStorage.azure.connectionString")) {
      throw new Error("Recovery-owned Blob connection strings are forbidden");
    }
    const prefix = "objectStorage.azure.recoveryOwned.";
    const sourceAccount = required(prefix + "sourceAccount"), recipientAccount = required(prefix + "recipientAccount");
    const role = required(prefix + "role");
    if (role !== "source" && role !== "recipient") throw new Error("Exact recovery-owned Blob role required");
    const accountName = required("objectStorage.azure.accountName"), accountKey = required("objectStorage.azure.accountKey");
    if (accountName !== (role === "source" ? sourceAccount : recipientAccount)) {
      throw new Error("Recovery-owned Blob account and role differ");
    }
    const generationText = required(prefix + "generation");
    if (!/^[1-9]\d{0,14}$/.test(generationText) || !Number.isSafeInteger(Number(generationText))) {
      throw new Error("Exact recovery-owned Blob generation required");
    }
    const list = (name: string): string[] => required(prefix + name).split(",");
    const containers = list("containers"), allowedReadOrigins = list("allowedReadOrigins");
    const configuredContainer = required("objectStorage.azure.container");
    const readOrigin = required(prefix + "readOrigin"), publicBlobEndpoint = new URL(readOrigin);
    if (!containers.includes(configuredContainer) || publicBlobEndpoint.protocol !== "https:"
      || publicBlobEndpoint.origin !== readOrigin || publicBlobEndpoint.hostname.endsWith('.blob.core.windows.net')
      || readOrigin === required(prefix + "writerOrigin")) {
      throw new Error("Recovery-owned Blob container or delivery origin differs");
    }
    // Validate the entire private/public tuple before constructing either the retained HTTP client
    // or the SDK. Its constructor retains all original route, TLS and no-fallback checks.
    const input: RecoveryOwnedAzureBlobConnection = { route: { sourceAccount, recipientAccount, containers, allowedReadOrigins }, role,
      writerOrigin: required(prefix + "writerOrigin"), enrollmentId: required(prefix + "enrollmentId"),
      generation: Number(generationText), serverCertificateSha256: required(prefix + "serverCertificateSha256"),
      tls: { ca: required(prefix + "tlsCa", true), cert: required(prefix + "tlsCertificate", true), key: required(prefix + "tlsPrivateKey", true) } };
    const sharedKeyCredential = new StorageSharedKeyCredential(accountName, accountKey);
    const httpClient = new RecoveryOwnedAzureBlobHttpClient(input);

    return { mode: "recovery-owned", sharedKeyCredential, publicBlobEndpoint,
      serviceClient: new BlobServiceClient(`https://${accountName}.blob.core.windows.net`, sharedKeyCredential,
        { httpClient, retryOptions: { maxTries: 1 } }) };
  }

  private createAzuriteConnection(): AzureBlobStorageConnection {
    const blobEndpoint = normalizedEndpoint(
      this.configService.getString("objectStorage.azure.azurite.blobEndpoint"),
    );
    const publicBlobEndpoint = normalizedEndpoint(
      this.configService.getString("objectStorage.azure.azurite.publicBlobEndpoint"),
    );
    if (blobEndpoint.pathname !== publicBlobEndpoint.pathname) {
      throw new Error("Azurite internal and public Blob endpoints must use the same account path");
    }
    const sharedKeyCredential = new StorageSharedKeyCredential(
      AZURITE_ACCOUNT_NAME,
      AZURITE_ACCOUNT_KEY,
    );
    return {
      mode: "azurite",
      serviceClient: new BlobServiceClient(blobEndpoint.toString(), sharedKeyCredential),
      sharedKeyCredential,
      publicBlobEndpoint,
    };
  }
}

function readConnectionStringValue(connectionString: string, key: string): string | undefined {
  for (const segment of connectionString.split(";")) {
    const separator = segment.indexOf("=");
    if (separator < 1) continue;
    if (segment.slice(0, separator).trim().toLowerCase() !== key.toLowerCase()) continue;
    const value = segment.slice(separator + 1).trim();
    return value || undefined;
  }
  return undefined;
}

function normalizedEndpoint(value: string): URL {
  const endpoint = new URL(value.trim());
  endpoint.pathname = removeTrailingSlashes(endpoint.pathname);
  endpoint.search = "";
  endpoint.hash = "";
  return endpoint;
}

function removeTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 1 && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(0, end);
}
