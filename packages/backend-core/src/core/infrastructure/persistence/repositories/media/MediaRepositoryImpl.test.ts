import { expect } from "chai";
import sinon from "sinon";
import type { Media } from "../../../../domain/models/media/Media.js";
import type { MediaDao } from "../../dao/MediaDao.js";
import { MediaRepositoryImpl } from "./MediaRepositoryImpl.js";

describe("MediaRepositoryImpl", () => {
  const media: Media = {
    id: "media-1", userId: "user-1", type: "image", mimeType: "image/png", fileName: "image.png",
    bucket: "private", key: "image.png", contentHash: "hash", fileSize: 1,
    origin: "uploaded", status: "ready", referenceState: "independent",
    uploadLeaseToken: null, uploadLeaseExpiresAt: null, uploadAttempts: 1, lastUploadError: null,
    createdAt: new Date(), updatedAt: new Date(),
  };

  it("delegates registry, ownership, paging, and deletion operations to the DAO", async () => {
    const sandbox = sinon.createSandbox();
    const dao = {
      createOrClaimMediaUpload: sandbox.stub().resolves({ state: "ready", media }),
      renewMediaUploadLease: sandbox.stub().resolves(true),
      completeMediaUpload: sandbox.stub().resolves(media),
      recordMediaUploadFailure: sandbox.stub().resolves(true),
      getMediaByIds: sandbox.stub().resolves([media]),
      getMediaForUser: sandbox.stub().resolves(media),
      getMediaByIdsForUser: sandbox.stub().resolves([media]),
      listMedia: sandbox.stub().resolves({ items: [media], hasMore: false }),
      updateMediaGenerationDetails: sandbox.stub().resolves(media),
      setMediaListed: sandbox.stub().resolves(media),
      claimMediaDeletion: sandbox.stub().resolves(media),
      completeMediaDeletion: sandbox.stub().resolves(),
      countMediaReferences: sandbox.stub().resolves(0),
    } as unknown as sinon.SinonStubbedInstance<MediaDao>;
    const repository = new MediaRepositoryImpl(dao);

    const claim = await repository.createOrClaimUpload({
      media,
      leaseToken: "lease-1",
      now: new Date(),
      leaseDurationMs: 1_000,
    });
    expect(claim).to.deep.equal({ state: "ready", media });
    expect(await repository.renewUploadLease("media-1", "lease-1", new Date())).to.equal(true);
    expect(await repository.completeUpload("media-1", "lease-1")).to.equal(media);
    expect(await repository.recordUploadFailure("media-1", "lease-1", "storage_unavailable"))
      .to.equal(true);
    expect(await repository.findByIds(["media-1"])).to.deep.equal([media]);
    expect(await repository.findByIdForUser("media-1", "user-1")).to.equal(media);
    expect(await repository.findByIdsForUser(["media-1"], "user-1")).to.deep.equal([media]);
    expect(await repository.list({ userId: "user-1", sort: "newest", limit: 10 })).to.deep.equal({
      items: [media], hasMore: false,
    });
    expect(await repository.updateGenerationDetails("media-1", {
      prompt: "prompt",
      generationModel: "model",
    })).to.equal(media);
    expect(await repository.setListed("media-1", "user-1", true)).to.equal(media);
    expect(await repository.claimDeletion("media-1", "user-1")).to.equal(media);
    await repository.completeDeletion("media-1");
    expect(await repository.countReferences("media-1")).to.equal(0);
    sandbox.restore();
  });
});
