import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import type { Media } from "../../../domain/models/media/Media.js";
import type { MediaRepository } from "../../../domain/ports/repositories/media/MediaRepository.js";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import type { RemoteMediaFetcher } from "../../../domain/ports/services/media/RemoteMediaFetcher.js";
import type { MediaFormatPolicy } from "../../../domain/ports/services/media/MediaFormatPolicy.js";
import { FilesystemBlobStorageService } from "../../../infrastructure/services/storage/filesystem/FilesystemBlobStorageService.js";
import { ObjectStorageServiceAdapter } from "../../../infrastructure/services/storage/ObjectStorageServiceAdapter.js";
import { DefaultContentMediaService } from "./DefaultContentMediaService.js";
import { MediaDeliveryServiceImpl } from "./MediaDeliveryServiceImpl.js";
import { MediaUploadServiceImpl } from "./MediaUploadServiceImpl.js";

describe("DefaultContentMediaService with filesystem storage", () => {
  let sandbox: sinon.SinonSandbox;
  let rootDirectory: string;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let mediaById: Map<string, Media>;
  let mediaRepository: sinon.SinonStubbedInstance<MediaRepository>;

  beforeEach(async () => {
    sandbox = sinon.createSandbox();
    rootDirectory = await mkdtemp(join(tmpdir(), "gaia-content-media-filesystem-"));
    mediaById = new Map();
    config = sandbox.createStubInstance(ConfigService);
    config.getString.callsFake(configPath => {
      const key = typeof configPath === 'string' ? configPath : configPath.join('.');

      return ({
        apiBaseUrl: "http://localhost:3001",
        apiBasePath: "/api/v1",
        publicApiBaseUrl: "",
        "objectStorage.provider": "filesystem",
        "objectStorage.delivery.signingKey": "content-media-test-signing-key",
        "objectStorage.filesystem.bucketName": "private",
        "objectStorage.filesystem.rootDirectory": rootDirectory,
      } as Record<string, string>)[key] ?? "";
    });
    config.getNumber.withArgs("objectStorage.delivery.signedUrlTtlSeconds").returns(3_600);
    config.getBoolean.withArgs("objectStorage.enabled").returns(true);
    config.getOptionalNumber.withArgs("objectStorage.maxInputMediaBytes").returns(1024 * 1024);
    config.getOptionalNumber.withArgs("objectStorage.mediaFetchTimeoutMs").returns(5_000);
    mediaRepository = {
      createOrClaimUpload: sandbox.stub().callsFake(async ({ media, leaseToken, now, leaseDurationMs }) => {
        const existing = [...mediaById.values()].find(candidate => candidate.bucket === media.bucket && candidate.key === media.key);
        if (existing?.status === "ready") return { state: "ready" as const, media: existing };
        const selected: Media = existing ?? {
          ...media,
          status: "upload_pending",
          uploadLeaseToken: leaseToken,
          uploadLeaseExpiresAt: new Date(now.getTime() + leaseDurationMs),
          uploadAttempts: 1,
          lastUploadError: null,
        };
        mediaById.set(selected.id, selected);
        return { state: "claimed" as const, media: selected, leaseToken };
      }),
      renewUploadLease: sandbox.stub().resolves(true),
      completeUpload: sandbox.stub().callsFake(async (id: string) => {
        const media = mediaById.get(id);
        if (!media) return null;
        const completed: Media = {
          ...media,
          status: "ready",
          uploadLeaseToken: null,
          uploadLeaseExpiresAt: null,
          lastUploadError: null,
        };
        mediaById.set(id, completed);
        return completed;
      }),
      recordUploadFailure: sandbox.stub().resolves(true),
      findById: sandbox.stub().callsFake(async (id: string) => mediaById.get(id) ?? null),
      findByIds: sandbox.stub().callsFake(async (ids: string[]) =>
        ids.flatMap(id => mediaById.get(id) ? [mediaById.get(id)!] : [])),
      findByIdForUser: sandbox.stub().callsFake(async (id: string, userId: string) => {
        const media = mediaById.get(id);
        return media?.userId === userId ? media : null;
      }),
      findByIdsForUser: sandbox.stub().callsFake(async (ids: string[], userId: string) =>
        ids.flatMap(id => {
          const media = mediaById.get(id);
          return media?.userId === userId ? [media] : [];
        })),
    } as unknown as sinon.SinonStubbedInstance<MediaRepository>;
  });

  afterEach(async () => {
    sandbox.restore();
    await rm(rootDirectory, { recursive: true, force: true });
  });

  it("stores media IDs and resolves filesystem delivery and model-input representations", async () => {
    const storage = new FilesystemBlobStorageService(config, mediaRepository);
    const objectStorage = new ObjectStorageServiceAdapter(storage);
    await storage.ensureTargetExists();
    const logger: LoggerService = {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
      debug: sandbox.stub(),
    };
    const delivery = new MediaDeliveryServiceImpl(config, objectStorage, storage);
    const remoteMediaFetcher: RemoteMediaFetcher = {
      fetch: async () => { throw new Error("Unexpected remote media fetch"); },
    };
    const mediaFormatPolicy: MediaFormatPolicy = {
      validate: async (expectedType, declaredMimeType) => ({
        mimeType: declaredMimeType,
        extension: expectedType === "image" ? "png" : expectedType,
      }),
    };
    const uploadService = new MediaUploadServiceImpl(
      mediaRepository,
      objectStorage,
      config,
      logger,
    );
    const service = new DefaultContentMediaService(
      objectStorage,
      mediaRepository,
      delivery,
      config,
      logger,
      remoteMediaFetcher,
      mediaFormatPolicy,
      uploadService,
    );
    const original = [
      { type: "image" as const, url: "data:image/png;base64,aW1hZ2U=" },
      { type: "audio" as const, url: "data:audio/wav;base64,YXVkaW8=" },
      { type: "video" as const, url: new Uint8Array(Buffer.from("video")) },
    ];

    const stored = await service.storeContentMedia(original, {
      userId: "user-1",
      conversationId: "conversation-1",
      runId: "run-1",
      scope: "trigger",
    });
    expect(stored.map(item => item.type)).to.deep.equal(["image", "audio", "video"]);
    expect(stored.every(item => "mediaId" in item && !("url" in item))).to.equal(true);
    expect(JSON.stringify(stored)).not.to.include(rootDirectory);

    const deliveryContent = await service.resolveContentMedia(stored, "delivery");
    expect(deliveryContent.every(item => "url" in item && String(item.url).startsWith("http://localhost:3001/api/v1/media/content/")))
      .to.equal(true);

    const modelInput = await service.resolveContentMedia(stored, "model_input");
    expect(modelInput.map(item => "url" in item ? item.url : null)).to.deep.equal([
      "data:image/png;base64,aW1hZ2U=",
      "data:audio/wav;base64,YXVkaW8=",
      "data:video/mp4;base64,dmlkZW8=",
    ]);
  });
});
