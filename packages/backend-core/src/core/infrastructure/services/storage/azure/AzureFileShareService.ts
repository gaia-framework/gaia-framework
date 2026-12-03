import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ShareDirectoryClient, ShareFileClient } from '@azure/storage-file-share';
import { RuntimeExecutionError } from '../../../../domain/models/runtime/RuntimeExecution.js';
import { inject, injectable } from "inversify";
import { FileSASPermissions, ShareServiceClient, StorageSharedKeyCredential, generateFileSASQueryParameters } from "@azure/storage-file-share";
import { ConfigService } from "@gaia-framework/config";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../di/types.js";

interface RuntimeFileLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
}

const maxOutputDepth = 8;

async function downloadBoundedFile(file: ShareFileClient, path: string, bytes: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, '', { flag: 'wx', mode: 0o600 });
  // A zero count in the Azure SDK requests an unbounded range.
  if (bytes > 0) await file.downloadToFile(path, 0, bytes, { abortSignal: signal });
}

export interface FileShareService {
  createFileShare(shareName: string, metadata?: Record<string, string>): Promise<void>;
  deleteFileShare(shareName: string): Promise<void>;
  listFilesFromShare(shareName: string): Promise<string[]>;
  generateFileSasUrl(shareName: string, filePath: string): Promise<string>;
  createDirectory(shareName: string, directory: string): Promise<void>;
  uploadFile(shareName: string, remotePath: string, localPath: string): Promise<void>;
  downloadNotebook(shareName: string, directory: string, maxBytes: number, signal?: AbortSignal): Promise<void>;
  downloadOutputs(shareName: string, directory: string, limits: RuntimeFileLimits, signal?: AbortSignal): Promise<void>;
  deleteExpiredRuntimeShares(now: Date): Promise<void>;
}

@injectable()
export class AzureFileShareService implements FileShareService {
  private shareServiceClient?: ShareServiceClient;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {}

  private getShareServiceClient(): ShareServiceClient {
    if (!this.shareServiceClient) {
      const connectionString = this.configService
        .getString('compute.azure.aci.fileShare.connectionString')
        .trim();
      this.shareServiceClient = connectionString
        ? ShareServiceClient.fromConnectionString(connectionString)
        : new ShareServiceClient(
            this.getFileServiceUrl(),
            this.getStorageSharedKeyCredential(),
          );
    }

    return this.shareServiceClient;
  }

  private getFileServiceUrl(): string {
    const accountName = this.configService
      .getString('compute.azure.aci.fileShare.accountName')
      .trim();
    return `https://${accountName}.file.core.windows.net`;
  }

  private getStorageSharedKeyCredential(): StorageSharedKeyCredential {
    return new StorageSharedKeyCredential(
      this.configService.getString('compute.azure.aci.fileShare.accountName').trim(),
      this.configService.getString('compute.azure.aci.fileShare.accountKey').trim(),
    );
  }

  async createFileShare(shareName: string, metadata?: Record<string, string>): Promise<void> {
    const shareClient = this.getShareServiceClient().getShareClient(shareName);
    await shareClient.create({ metadata });
  }

  async deleteExpiredRuntimeShares(now: Date): Promise<void> {
    for await (const share of this.getShareServiceClient().listShares({ includeMetadata: true })) {
      if (!share.name.startsWith('gaia-runtime-')) continue;
      const expiresAt = (share as typeof share & { metadata?: Record<string, string> }).metadata?.gaiaexecutionexpiresat;
      if (expiresAt && Date.parse(expiresAt) <= now.getTime()) {
        await this.deleteFileShare(share.name);
      }
    }
  }

  async deleteFileShare(shareName: string): Promise<void> {
    const shareClient = this.getShareServiceClient().getShareClient(shareName);
    await shareClient.deleteIfExists();
  }

  async createDirectory(shareName: string, directory: string): Promise<void> {
    const client = this.getShareServiceClient().getShareClient(shareName).getDirectoryClient(directory);
    await client.createIfNotExists();
  }

  async uploadFile(shareName: string, remotePath: string, localPath: string): Promise<void> {
    const separator = remotePath.lastIndexOf('/');
    const directory = separator < 0 ? '' : remotePath.slice(0, separator);
    const fileName = separator < 0 ? remotePath : remotePath.slice(separator + 1);
    const directoryClient = this.getShareServiceClient().getShareClient(shareName).getDirectoryClient(directory);
    await directoryClient.createIfNotExists();
    await directoryClient.getFileClient(fileName).uploadFile(localPath);
  }

  async downloadNotebook(shareName: string, directory: string, maxBytes: number, signal?: AbortSignal): Promise<void> {
    const share = this.getShareServiceClient().getShareClient(shareName);
    const file = share.getDirectoryClient('internal').getFileClient('executed.ipynb');
    const info = await file.getProperties({ abortSignal: signal }).catch((error: unknown) => {
      // nbconvert can terminate before it writes a notebook.
      if (error instanceof Error && 'statusCode' in error && error.statusCode === 404) return undefined;
      throw error;
    });
    if (!info) return;
    const bytes = info.contentLength;
    if (bytes === undefined || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > maxBytes) {
      throw new RuntimeExecutionError('runtime_resource_limit', 'Runtime notebook output exceeded its limit');
    }
    await downloadBoundedFile(file, join(directory, 'executed.ipynb'), bytes, signal);
  }

  async downloadOutputs(shareName: string, directory: string, limits: RuntimeFileLimits, signal?: AbortSignal): Promise<void> {
    const root = this.getShareServiceClient().getShareClient(shareName).getDirectoryClient('output');
    // Every allowed file can have its own complete directory chain.
    const maxDirectories = limits.maxFiles * maxOutputDepth;
    let directoryCount = 0;
    let fileCount = 0;
    let totalBytes = 0;

    async function visit(remote: ShareDirectoryClient, local: string, depth: number): Promise<void> {
      if (depth > maxOutputDepth) throw new RuntimeExecutionError('runtime_output_invalid', 'Runtime output nesting is too deep');
      for await (const entry of remote.listFilesAndDirectories({ abortSignal: signal })) {
        signal?.throwIfAborted();
        if (!entry.name || entry.name === '.' || entry.name === '..' || /[\\/:\0]/.test(entry.name)) {
          throw new RuntimeExecutionError('runtime_output_invalid', 'Invalid runtime output path');
        }
        const path = join(local, entry.name);
        if (entry.kind === 'directory') {
          if (++directoryCount > maxDirectories) {
            throw new RuntimeExecutionError('runtime_output_limit', 'Runtime produced too many output directories');
          }
          await visit(remote.getDirectoryClient(entry.name), path, depth + 1);
          continue;
        }

        if (++fileCount > limits.maxFiles) {
          throw new RuntimeExecutionError('runtime_output_limit', 'Runtime produced too many files');
        }
        const file = remote.getFileClient(entry.name);
        // Azure Files directory listings can lag the final file length after SMB writes.
        const { contentLength: bytes } = await file.getProperties({ abortSignal: signal });
        if (bytes === undefined || !Number.isSafeInteger(bytes) || bytes < 0 ||
            bytes > limits.maxFileBytes || totalBytes + bytes > limits.maxTotalBytes) {
          throw new RuntimeExecutionError('runtime_output_limit', 'Runtime outputs exceed the configured limits');
        }
        totalBytes += bytes;
        await downloadBoundedFile(file, path, bytes, signal);
      }
    }

    await visit(root, directory, 0);
  }

  async listFilesFromShare(shareName: string, directory: string = ''): Promise<string[]> {
    const shareClient = this.getShareServiceClient().getShareClient(shareName);
    const directoryClient = shareClient.getDirectoryClient(directory);
    const files = directoryClient.listFilesAndDirectories();
    
    let filenames: string[] = [];
    for await (const file of files) {
      if (file.kind === 'file') {
        filenames.push(file.name);
      }
    }

    return filenames;
  }

  async generateFileSasUrl(shareName: string, filePath: string): Promise<string> {
    const sharedKeyCredential = this.getStorageSharedKeyCredential();
    
    const serviceClient = new ShareServiceClient(
      this.getFileServiceUrl(),
      sharedKeyCredential
    );
  
    const shareClient = serviceClient.getShareClient(shareName);
    const fileClient = shareClient.rootDirectoryClient.getFileClient(filePath);
  
    const permissions = FileSASPermissions.parse("r"); // "r" for read
    const oneHourExpiry = new Date(Date.now() + 3600 * 1000);
    const expiresOn = new Date(oneHourExpiry);
    const sasQueryParameters = generateFileSASQueryParameters({
        shareName,
        filePath, // path within the share, excluding the share name
        permissions,
        expiresOn,
      },
      sharedKeyCredential // SharedKeyCredential containing storage account name and account key
    ).toString();
  
    return `${fileClient.url}?${sasQueryParameters}`;
  }
}
