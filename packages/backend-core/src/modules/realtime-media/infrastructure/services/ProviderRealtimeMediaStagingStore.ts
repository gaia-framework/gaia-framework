import { createWriteStream, readFileSync } from "node:fs";
import { Agent as HttpsAgent } from "node:https";
import { stat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { BlobServiceClient, StorageSharedKeyCredential } from "@azure/storage-blob";
import { GetObjectCommand, DeleteObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { NodeHttpHandler } from "@smithy/node-http-handler";
import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import type { RealtimeMediaStagingStore } from "../../application/ports/RealtimeMediaStagingStore.js";

@injectable()
export class ProviderRealtimeMediaStagingStore implements RealtimeMediaStagingStore {
  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}

  async downloadToFile(objectKey: string, destinationPath: string, maximumBytes: number, signal?: AbortSignal): Promise<number> {
    this.assertKey(objectKey);
    if (this.config.getString("realtimeMedia.stagingProvider") === "azure") {
      const blob = this.azureContainer().getBlockBlobClient(objectKey);
      const properties = await blob.getProperties({ abortSignal: signal });
      const size = properties.contentLength ?? 0;
      if (size <= 0 || size > maximumBytes) throw new Error("realtime_media_recording_size_invalid");
      await blob.downloadToFile(destinationPath, 0, undefined, { abortSignal: signal });
      return await this.verifyDownloadedSize(destinationPath, size, maximumBytes);
    }
    const response = await this.s3().send(new GetObjectCommand({
      Bucket: this.config.getString("realtimeMedia.staging.bucketOrContainer"),
      Key: objectKey,
    }), { abortSignal: signal });
    const size = response.ContentLength ?? 0;
    if (size <= 0 || size > maximumBytes || !response.Body) throw new Error("realtime_media_recording_size_invalid");
    await pipeline(response.Body as NodeJS.ReadableStream, createWriteStream(destinationPath, { mode: 0o600 }), { signal });
    return await this.verifyDownloadedSize(destinationPath, size, maximumBytes);
  }

  async delete(objectKey: string): Promise<void> {
    this.assertKey(objectKey);
    if (this.config.getString("realtimeMedia.stagingProvider") === "azure") {
      await this.azureContainer().deleteBlob(objectKey, { deleteSnapshots: "include" });
      return;
    }
    await this.s3().send(new DeleteObjectCommand({
      Bucket: this.config.getString("realtimeMedia.staging.bucketOrContainer"),
      Key: objectKey,
    }));
  }

  private s3(): S3Client {
    const tlsCaPath = this.config.getOptionalString("realtimeMedia.staging.tlsCaPath")?.trim();
    return new S3Client({
      region: this.config.getString("realtimeMedia.staging.region"),
      endpoint: this.config.getString("realtimeMedia.staging.endpoint") || undefined,
      forcePathStyle: this.config.getOptionalBoolean("realtimeMedia.staging.forcePathStyle") ?? false,
      credentials: {
        accessKeyId: this.config.getString("realtimeMedia.staging.accessKey"),
        secretAccessKey: this.config.getString("realtimeMedia.staging.secretKey"),
      },
      ...(tlsCaPath ? {
        requestHandler: new NodeHttpHandler({
          httpsAgent: new HttpsAgent({ ca: readFileSync(tlsCaPath, "utf8"), rejectUnauthorized: true }),
        }),
      } : {}),
    });
  }

  private azureContainer() {
    const accountName = this.config.getString("realtimeMedia.staging.accountName");
    const accountKey = this.config.getString("realtimeMedia.staging.accountKey");
    const endpoint = this.config.getString("realtimeMedia.staging.endpoint") || `https://${accountName}.blob.core.windows.net`;
    return new BlobServiceClient(endpoint, new StorageSharedKeyCredential(accountName, accountKey))
      .getContainerClient(this.config.getString("realtimeMedia.staging.bucketOrContainer"));
  }

  private assertKey(value: string): void {
    if (!isValidRealtimeMediaStagingKey(value)) {
      throw new Error("realtime_media_staging_key_invalid");
    }
  }

  private async verifyDownloadedSize(destinationPath: string, expectedSize: number, maximumBytes: number): Promise<number> {
    const downloadedSize = (await stat(destinationPath)).size;
    if (downloadedSize !== expectedSize || downloadedSize <= 0 || downloadedSize > maximumBytes) {
      throw new Error("realtime_media_recording_size_invalid");
    }
    return downloadedSize;
  }
}

export function isValidRealtimeMediaStagingKey(value: string): boolean {
  return /^realtime\/[A-Za-z0-9/_-]+\.(?:mp4|jpe?g)$/.test(value)
    && !value.includes("..")
    && value.length <= 512;
}
