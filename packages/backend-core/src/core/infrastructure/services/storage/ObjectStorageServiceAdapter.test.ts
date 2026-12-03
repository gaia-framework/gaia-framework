import { expect } from "chai";
import sinon from "sinon";
import type { BlobStorageService } from "../../../domain/ports/services/storage/BlobStorageService.js";
import { ObjectStorageServiceAdapter } from "./ObjectStorageServiceAdapter.js";

describe("ObjectStorageServiceAdapter signed delivery", () => {
  it("forwards optional cleanup cancellation to the storage provider", async () => {
    const blobExists = sinon.stub().resolves(true);
    const deleteBlob = sinon.stub().resolves();
    const adapter = new ObjectStorageServiceAdapter({ blobExists, deleteBlob } as unknown as BlobStorageService);
    const location = { bucket: "private", key: "knowledge/original.txt" };
    const options = { abortSignal: new AbortController().signal };

    expect(await adapter.objectExists(location, options)).to.equal(true);
    await adapter.deleteObject(location, options);

    sinon.assert.calledOnceWithExactly(blobExists, location.key, location.bucket, options);
    sinon.assert.calledOnceWithExactly(deleteBlob, location.key, location.bucket, options);
  });

  it("resolves an immutable location before delegating object creation", async () => {
    const location = { bucket: "private", key: "users/user-1/media.png" };
    const resolveBufferLocation = sinon.stub().returns(location);
    const ensureBufferAtLocation = sinon.stub().resolves();
    const storage = {
      resolveBufferLocation,
      ensureBufferAtLocation,
    } as unknown as BlobStorageService;
    const adapter = new ObjectStorageServiceAdapter(storage);
    const options = {
      path: "users/user-1",
      fileName: "media",
      extension: "png",
      contentType: "image/png",
      contentHash: "a".repeat(64),
    };

    expect(adapter.resolveObjectLocation(options)).to.equal(location);
    await adapter.ensureObject(location, Buffer.from("image"), options);

    sinon.assert.calledOnceWithExactly(resolveBufferLocation, options);
    sinon.assert.calledOnceWithExactly(
      ensureBufferAtLocation,
      Buffer.from("image"),
      location,
      options,
    );
  });

  it("uses one authoritative expiration for the provider URL and returned metadata", async () => {
    const generateBlobSasUrl = sinon.stub().resolves("https://storage.example/object?signature=redacted");
    const storage = {
      generateBlobSasUrl,
    } as unknown as BlobStorageService;
    const adapter = new ObjectStorageServiceAdapter(storage);
    const before = Date.now();

    const result = await adapter.createSignedReadUrl(
      { bucket: "private", key: "users/user-1/media.png" },
      137,
    );

    const delivery = generateBlobSasUrl.firstCall.args[2];
    expect(delivery.ttlSeconds).to.equal(137);
    expect(delivery.expiresAt).to.equal(result.expiresAt);
    expect(result.expiresAt.getTime()).to.be.within(before + 137_000, Date.now() + 137_000);
  });
});
