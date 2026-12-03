import { lstat, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import type { Media } from "../../../../domain/models/media/Media.js";
import type { MediaRepository } from "../../../../domain/ports/repositories/media/MediaRepository.js";
import {
  BlobRangeNotSatisfiableError,
  InvalidBlobDeliveryTokenError,
} from "../../../../domain/ports/services/storage/SignedBlobContentService.js";
import { FilesystemBlobStorageService } from "./FilesystemBlobStorageService.js";
import { BlobType } from "../../../../domain/types/BlobType.js";
import { createHash } from "node:crypto";

describe("FilesystemBlobStorageService", () => {
  const mediaId = "2dbe3f8f-26d7-4d43-bf80-f932b9b3a4e6";
  let sandbox: sinon.SinonSandbox;
  let rootDirectory: string;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let mediaRepository: sinon.SinonStubbedInstance<MediaRepository>;

  beforeEach(async () => {
    sandbox = sinon.createSandbox();
    rootDirectory = await mkdtemp(join(tmpdir(), "gaia-filesystem-storage-"));
    configService = sandbox.createStubInstance(ConfigService);
    configService.getString.callsFake(configPath => {
      const key = typeof configPath === 'string' ? configPath : configPath.join('.');

      const values: Record<string, string> = {
        "apiBaseUrl": "http://localhost:3001/",
        "apiBasePath": "/api/v1",
        "objectStorage.delivery.signingKey": "test-signing-key-with-enough-entropy",
        "objectStorage.filesystem.bucketName": "private",
        "objectStorage.filesystem.rootDirectory": rootDirectory,
      };
      return values[key] ?? "";
    });
    configService.getNumber.withArgs("objectStorage.delivery.signedUrlTtlSeconds").returns(3_600);
    configService.getOptionalString
      .withArgs("objectStorage.delivery.signingKey")
      .returns("test-signing-key-with-enough-entropy");
    mediaRepository = {
      findById: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<MediaRepository>;
  });

  afterEach(async () => {
    sandbox.restore();
    await rm(rootDirectory, { recursive: true, force: true });
  });

  it("preserves the original when cleanup is already cancelled", async () => {
    const storage = new FilesystemBlobStorageService(configService, mediaRepository);
    await storage.ensureTargetExists();
    const path = join(rootDirectory, "private", "original.txt");
    await writeFile(path, "Retained original");
    const controller = new AbortController();
    controller.abort(new Error("Cleanup cancelled"));
    const options = { abortSignal: controller.signal };

    await expectRejected(storage.blobExists("original.txt", "private", options), Error);
    await expectRejected(storage.deleteBlob("original.txt", "private", options), Error);

    expect(await readFile(path, "utf8")).to.equal("Retained original");
    expect(await storage.blobExists("original.txt", "private")).to.equal(true);
    await storage.deleteBlob("original.txt", "private");
    expect(await storage.blobExists("original.txt", "private")).to.equal(false);
  });

  it("rejects legacy URL-returning uploads before writing unregistered objects", async () => {
    const storage = new FilesystemBlobStorageService(configService, mediaRepository);
    await storage.ensureTargetExists();

    let failure: unknown;
    try {
      await storage.uploadToBlob("script", BlobType.Script, "js", "temp");
    } catch (error) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(Error);
    expect((failure as Error).message).to.include("Filesystem delivery requires media registration");
    expect(await readdir(join(rootDirectory, "private"))).to.deep.equal([]);
  });

  it('bounds image-edit reads and honors cancellation without changing ordinary downloads', async () => {
    const storage = new FilesystemBlobStorageService(configService, mediaRepository);
    const bytes = Buffer.alloc(8192, 7);
    const location = await storage.uploadBufferToBlobLocation(bytes, { extension: 'bin', path: 'bounded', fileName: 'fixture', contentType: 'application/octet-stream' });
    expect(await storage.downloadBlob(location.key, location.bucket, { maxBytes: bytes.length })).to.deep.equal(bytes);
    await expectRejected(storage.downloadBlob(location.key, location.bucket, { maxBytes: 1024 }), Error);
    const cancellation = new AbortController(); cancellation.abort();
    await expectRejected(storage.downloadBlob(location.key, location.bucket, { maxBytes: bytes.length, abortSignal: cancellation.signal }), Error);
    expect(await storage.downloadBlob(location.key, location.bucket)).to.deep.equal(bytes);
  });

  it("creates its target idempotently and persists objects across service instances", async () => {
    const first = new FilesystemBlobStorageService(configService, mediaRepository);
    expect(await first.ensureTargetExists()).to.deep.equal({ created: true });
    expect(await first.ensureTargetExists()).to.deep.equal({ created: false });

    const location = await first.uploadBufferToBlobLocation(Buffer.from("durable"), {
      extension: "txt",
      path: "users/user-1/runs/run-1",
      fileName: "content",
      contentType: "text/plain",
    });
    const second = new FilesystemBlobStorageService(configService, mediaRepository);

    expect(await second.checkTarget()).to.equal(true);
    expect(await second.downloadBlob(location.key, location.bucket)).to.deep.equal(Buffer.from("durable"));
  });

  it("generates signed delivery URLs and supports full and ranged reads", async () => {
    const service = new FilesystemBlobStorageService(configService, mediaRepository);
    await service.ensureTargetExists();
    await service.uploadBufferToBlobLocation(Buffer.from("0123456789"), {
      extension: "txt",
      path: "media",
      fileName: "sample",
    });
    mediaRepository.findById.resolves(media("media/sample.txt"));
    const delivery = await service.createSignedContentUrl(mediaId);
    const url = new URL(delivery.url);
    expect(url.origin).to.equal("http://localhost:3001");
    expect(url.pathname).to.match(/^\/api\/v1\/media\/content\//);
    const token = decodeURIComponent(url.pathname.split("/").at(-1)!);

    expect(delivery.expiresAt.getTime()).to.be.within(
      Date.now() + 3_599_000,
      Date.now() + 3_601_000,
    );
    expect(delivery.expiresAt.getMilliseconds()).to.equal(0);

    const full = await service.openSignedContent(token);
    expect(full.contentLength).to.equal(10);
    expect(full.contentType).to.equal("text/plain; charset=utf-8");
    expect(full.contentDisposition).to.equal(
      'attachment; filename="document.txt"',
    );
    expect(full.downloadContentDisposition).to.equal(
      'attachment; filename="document.txt"',
    );
    expect(await readStream(full.stream)).to.equal("0123456789");

    const ranged = await service.openSignedContent(token, "bytes=2-5");
    expect(ranged.range).to.deep.equal({ start: 2, end: 5 });
    expect(ranged.contentLength).to.equal(4);
    expect(await readStream(ranged.stream)).to.equal("2345");

    const suffix = await service.openSignedContent(token, "bytes=-3");
    expect(await readStream(suffix.stream)).to.equal("789");

    mediaRepository.findById.resolves({
      ...media("media/sample.txt"),
      type: "image",
      mimeType: "image/jpeg",
      fileName: "camera-snapshot.jpg",
    });
    const image = await service.openSignedContent(token);
    expect(image.contentDisposition).to.equal("inline");
    expect(image.downloadContentDisposition).to.equal(
      'attachment; filename="camera-snapshot.jpg"',
    );
    expect(await readStream(image.stream)).to.equal("0123456789");
  });

  it("rejects tampered, expired, and unsatisfiable delivery requests", async () => {
    const service = new FilesystemBlobStorageService(configService, mediaRepository);
    await service.ensureTargetExists();
    await service.uploadBufferToBlobLocation(Buffer.from("content"), {
      extension: "txt",
      path: "media",
      fileName: "sample",
    });
    mediaRepository.findById.resolves(media("media/sample.txt"));
    const url = new URL((await service.createSignedContentUrl(mediaId)).url);
    const token = decodeURIComponent(url.pathname.split("/").at(-1)!);

    const tamperedToken = `${token.slice(0, -1)}${token.endsWith("x") ? "y" : "x"}`;
    await expectRejected(service.openSignedContent(tamperedToken), InvalidBlobDeliveryTokenError);
    await expectRejected(
      service.openSignedContent(token, "bytes=100-200"),
      BlobRangeNotSatisfiableError,
    );

    const encodedPayload = token.split(".")[0];
    const tokenPayload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")) as {
      expiresAt: number;
    };
    const clock = sandbox.useFakeTimers({ now: tokenPayload.expiresAt * 1_000 + 1_000 });
    await expectRejected(service.openSignedContent(token), InvalidBlobDeliveryTokenError);
    clock.restore();
  });

  it("rejects traversal and symlink escapes", async function () {
    const service = new FilesystemBlobStorageService(configService, mediaRepository);
    await service.ensureTargetExists();
    await expectRejected(
      service.uploadBufferToBlobLocation(Buffer.from("bad"), {
        extension: "txt",
        path: "../outside",
        fileName: "escape",
      }),
      Error,
    );

    const outside = await mkdtemp(join(tmpdir(), "gaia-filesystem-outside-"));
    try {
      await writeFile(join(outside, "secret.txt"), "secret");
      const link = join(rootDirectory, "private", "link");
      try {
        await symlink(outside, link, "junction");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EPERM") this.skip();
        throw error;
      }
      await expectRejected(service.downloadBlob("link/secret.txt"), Error);
      await expectRejected(service.blobExists("link/secret.txt"), Error);
      await expectRejected(
        service.uploadBufferToBlobLocation(Buffer.from("bad"), {
          extension: "txt",
          path: "link/nested",
          fileName: "escape",
        }),
        Error,
      );
      expect(await lstat(join(outside, "nested")).then(() => true, () => false)).to.equal(false);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("serializes same-key appends and leaves no temporary files", async () => {
    const service = new FilesystemBlobStorageService(configService, mediaRepository);
    await service.ensureTargetExists();
    await Promise.all([
      service.appendToBlob("audio/stream.pcm", Buffer.from("first-")),
      service.appendToBlob("audio/stream.pcm", Buffer.from("second")),
    ]);

    expect(await service.downloadBlob("audio/stream.pcm")).to.deep.equal(Buffer.from("first-second"));
    const directory = join(rootDirectory, "private", "audio");
    const entries = await readdir(directory);
    expect(entries).to.deep.equal(["stream.pcm"]);
  });

  it("uses atomic replacement for concurrent deterministic writes", async () => {
    const service = new FilesystemBlobStorageService(configService, mediaRepository);
    await service.ensureTargetExists();
    await Promise.all(Array.from({ length: 8 }, () => service.uploadBufferToBlobLocation(
      Buffer.from("same-content"),
      { extension: "bin", path: "runs/run-1", fileName: "content-hash" },
    )));

    expect(await readFile(join(rootDirectory, "private", "runs", "run-1", "content-hash.bin")))
      .to.deep.equal(Buffer.from("same-content"));
  });

  it("streams staged files into their deterministic immutable location", async () => {
    const service = new FilesystemBlobStorageService(configService, mediaRepository);
    await service.ensureTargetExists();
    const stagedFile = join(rootDirectory, "staged-project.zip");
    const content = Buffer.from("workspace-artifact");
    await writeFile(stagedFile, content, { mode: 0o600 });
    const options = {
      extension: "zip",
      path: "users/user-1/workspace-runs/run-1/artifacts",
      fileName: "content-hash",
      contentType: "application/zip",
      contentDisposition: 'attachment; filename="project.zip"',
      contentHash: createHash("sha256").update(content).digest("hex"),
    };
    const location = service.resolveBufferLocation(options);

    await service.ensureFileAtLocation(stagedFile, content.length, location, options);
    await service.ensureFileAtLocation(stagedFile, content.length, location, options);

    expect(await service.downloadBlob(location.key, location.bucket)).to.deep.equal(content);
  });

  it("never replaces different content at an existing deterministic key", async () => {
    const service = new FilesystemBlobStorageService(configService, mediaRepository);
    await service.ensureTargetExists();
    const options = { extension: "bin", path: "runs/run-1", fileName: "content-hash" };
    await service.uploadBufferToBlobLocation(Buffer.from("original"), options);

    await expectRejected(
      service.uploadBufferToBlobLocation(Buffer.from("different"), options),
      Error,
    );

    expect(await readFile(join(rootDirectory, "private", "runs", "run-1", "content-hash.bin")))
      .to.deep.equal(Buffer.from("original"));
  });
});

function media(key: string): Media {
  return {
    id: "2dbe3f8f-26d7-4d43-bf80-f932b9b3a4e6",
    userId: "user-1",
    type: "document",
    mimeType: "text/plain; charset=utf-8",
    fileName: "document.txt",
    bucket: "private",
    key,
    contentHash: "hash",
    fileSize: 10,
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
}

async function readStream(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

async function expectRejected(
  promise: Promise<unknown>,
  expected: new (...args: never[]) => Error,
): Promise<void> {
  let thrown: unknown;
  try {
    await promise;
  } catch (error) {
    thrown = error;
  }
  expect(thrown).to.be.instanceOf(expected);
}
