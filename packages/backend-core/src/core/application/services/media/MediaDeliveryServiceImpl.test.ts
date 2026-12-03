import { expect } from "chai";
import sinon from "sinon";
import type { ConfigService } from "@gaia-framework/config";
import type { Media } from "../../../domain/models/media/Media.js";
import type { ObjectStorageService } from "../../../domain/ports/services/storage/ObjectStorageService.js";
import type { SignedBlobContentService } from "../../../domain/ports/services/storage/SignedBlobContentService.js";
import { MediaDeliveryServiceImpl } from "./MediaDeliveryServiceImpl.js";

describe("MediaDeliveryServiceImpl", () => {
  const media: Media = {
    id: "2dbe3f8f-26d7-4d43-bf80-f932b9b3a4e6",
    userId: "user-1",
    type: "image",
    mimeType: "image/png",
    fileName: "media.png",
    bucket: "private",
    key: "users/user-1/media.png",
    contentHash: "a".repeat(64),
    fileSize: 42,
    origin: "uploaded",
    status: "ready",
    referenceState: "independent",
    uploadLeaseToken: null,
    uploadLeaseExpiresAt: null,
    uploadAttempts: 1,
    lastUploadError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it("returns the object-storage provider's authoritative expiration", async () => {
    const expiresAt = new Date("2026-08-10T13:37:00.000Z");
    const config = {
      getString: sinon.stub().withArgs("objectStorage.provider").returns("azure"),
      getNumber: sinon.stub().withArgs("objectStorage.delivery.signedUrlTtlSeconds").returns(137),
    } as unknown as ConfigService;
    const createSignedReadUrl = sinon.stub().resolves({
      url: "https://storage.example/object?signature=redacted",
      expiresAt,
    });
    const objectStorage = { createSignedReadUrl } as unknown as ObjectStorageService;
    const service = new MediaDeliveryServiceImpl(config, objectStorage);

    expect(await service.createDeliveryUrl(media)).to.deep.equal({
      url: "https://storage.example/object?signature=redacted",
      expiresAt,
    });
    sinon.assert.calledOnceWithExactly(createSignedReadUrl, {
      key: media.key,
      bucket: media.bucket,
    }, 137);
  });

  it("returns the filesystem capability service's authoritative expiration", async () => {
    const expiresAt = new Date("2026-08-10T13:37:00.000Z");
    const config = {
      getString: sinon.stub().withArgs("objectStorage.provider").returns("filesystem"),
    } as unknown as ConfigService;
    const objectStorage = {} as ObjectStorageService;
    const createSignedContentUrl = sinon.stub().resolves({
      url: "https://api.example/v1/media/content/redacted",
      expiresAt,
    });
    const signedContent = { createSignedContentUrl } as unknown as SignedBlobContentService;
    const service = new MediaDeliveryServiceImpl(config, objectStorage, signedContent);

    expect(await service.createDeliveryUrl(media)).to.deep.equal({
      url: "https://api.example/v1/media/content/redacted",
      expiresAt,
    });
    sinon.assert.calledOnceWithExactly(createSignedContentUrl, media.id);
  });
});
