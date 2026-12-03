import "reflect-metadata";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { BlobServiceClient, StorageSharedKeyCredential, type ContainerClient } from "@azure/storage-blob";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import type { BlobLocation } from "../../../src/core/domain/models/files/BlobLocation.js";
import type { LoggerService } from "../../../src/core/domain/ports/services/LoggerService.js";
import { BlobType } from "../../../src/core/domain/types/BlobType.js";
import { AzureBlobStorageService } from "../../../src/core/infrastructure/services/storage/azure/AzureBlobStorageService.js";

const describeAzure = process.env.GAIA_RUN_AZURE_STORAGE_TESTS === "true" ? describe : describe.skip;

describeAzure("Azure upload success requires remotely readable bytes", function () {
  this.timeout(60_000);

  const identity = randomUUID();
  const prefix = `acceptance/blob-upload/${identity}`;
  const webhookProvider = `gaia-blob-acceptance-${identity}`;
  const fixtureUser = `gaia-blob-acceptance-${identity}`;
  const ownedPrefixes = [`${prefix}/`, `webhooks/${webhookProvider}/`, `users/${fixtureUser}/`];
  let sandbox: sinon.SinonSandbox;
  let service: AzureBlobStorageService;
  let container: ContainerClient;
  let temporaryDirectory: string;
  let accountName: string;
  let accountKey: string;
  let containerName: string;

  before(async () => {
    accountName = required("GAIA_TEST_AZURE_ACCOUNT_NAME");
    accountKey = required("GAIA_TEST_AZURE_ACCOUNT_KEY");
    containerName = required("GAIA_TEST_AZURE_CONTAINER");
    sandbox = sinon.createSandbox();
    service = createService(accountKey);
    container = new BlobServiceClient(
      `https://${accountName}.blob.core.windows.net`,
      new StorageSharedKeyCredential(accountName, accountKey),
    ).getContainerClient(containerName);

    assert.equal(await container.exists(), true, "Acceptance requires an existing container");
    temporaryDirectory = await mkdtemp(path.join(tmpdir(), "gaia-azure-upload-"));
  });

  after(async () => {
    try {
      if (container) {
        for (const ownedPrefix of ownedPrefixes) {
          for await (const blob of container.listBlobsFlat({ prefix: ownedPrefix })) {
            assert.equal(blob.name.startsWith(ownedPrefix), true);
            const client = container.getBlobClient(blob.name);
            await client.deleteIfExists();
            assert.equal(await client.exists(), false, "Acceptance object cleanup failed");
          }
        }
      }
    } finally {
      if (temporaryDirectory) {
        const resolved = path.resolve(temporaryDirectory);
        assert.equal(path.dirname(resolved), path.resolve(tmpdir()));
        assert.equal(path.basename(resolved).startsWith("gaia-azure-upload-"), true);
        await rm(resolved, { recursive: true, force: true });
      }
      sandbox?.restore();
    }
  });

  for (const [label, text] of [
    ["ASCII", "gaia-upload-readback"],
    ["UTF-8", "GAIA caf\u00e9 \u6f22\u5b57 \u2705"],
  ]) {
    it(`stores the exact ${label} text before returning its delivery URL`, async () => {
      const url = await service.uploadToBlob(text, BlobType.File, "txt", prefix);
      await verifySignedRead(url, Buffer.from(text, "utf8"));
    });
  }

  it("stores legacy file, image and video buffers before returning their locations", async () => {
    const payload = randomBytes(8_193);
    const url = await service.uploadFileBufferToBlob(payload, "bin", prefix, "binary.bin");
    await verifySignedRead(url, payload);

    const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ioAAAAASUVORK5CYII=", "base64");
    const imageLocation = await service.uploadImageToBlob(image.toString("base64"), BlobType.Image, undefined, prefix, "pixel.png");
    await verifyLocation(imageLocation, image);

    const imageUrl = await service.uploadBase64ImageToBlob(image.toString("base64"), BlobType.Image, fixtureUser);
    await verifySignedRead(imageUrl, image);

    const videoLocation = await service.uploadVideoToBlob(payload, fixtureUser);
    await verifyLocation(videoLocation, payload);
    const videoUrl = await service.uploadVideoBufferToBlob(payload, fixtureUser);
    await verifySignedRead(videoUrl, payload);
  });

  it("stores an immutable buffer and streamed file, including safe retries", async () => {
    const payload = randomBytes(1_048_577);
    const options = {
      extension: "bin",
      path: prefix,
      fileName: "immutable-buffer",
      contentType: "application/octet-stream",
      contentHash: sha256(payload),
    };
    const location = service.resolveBufferLocation(options);

    await service.ensureBufferAtLocation(payload, location, options);
    await service.ensureBufferAtLocation(payload, location, options);
    const conflicting = Buffer.from("conflicting-content");
    await assert.rejects(service.ensureBufferAtLocation(conflicting, location, {
      ...options,
      contentHash: sha256(conflicting),
    }), /conflicting content/);
    await verifyLocation(location, payload);

    const filePath = path.join(temporaryDirectory, "fixture.bin");
    await writeFile(filePath, payload);
    const fileOptions = { ...options, fileName: "immutable-file" };
    const fileLocation = service.resolveBufferLocation(fileOptions);
    await service.ensureFileAtLocation(filePath, payload.length, fileLocation, fileOptions);
    await service.ensureFileAtLocation(filePath, payload.length, fileLocation, fileOptions);
    await verifyLocation(fileLocation, payload);

    const legacyFileUrl = await service.uploadFileToBlob(filePath, prefix);
    await verifySignedRead(legacyFileUrl, payload);
  });

  it("stores the exact UTF-8 webhook payload", async () => {
    const payload = { text: "GAIA caf\u00e9 \u6f22\u5b57 \u2705" };
    const key = await service.uploadWebhookPayload(webhookProvider, "fixture", payload);
    await verifyLocation({ bucket: containerName, key }, Buffer.from(JSON.stringify(payload)));
  });

  it("rejects invalid credentials without returning an upload success or creating a blob", async () => {
    const unauthorized = createService(Buffer.alloc(64, 1).toString("base64"));
    await assert.rejects(
      unauthorized.uploadFileBufferToBlob(Buffer.from("must-not-exist"), "bin", prefix, "denied.bin"),
      (error: unknown) => typeof error === "object" && error !== null
        && Reflect.get(error, "statusCode") === 403,
    );
    assert.equal(await container.getBlobClient(`${prefix}/denied.bin`).exists(), false);
  });

  function createService(key: string): AzureBlobStorageService {
    const config = sandbox.createStubInstance(ConfigService);
    const values: Record<string, string> = {
      "objectStorage.azure.mode": "cloud",
      "objectStorage.azure.accountName": accountName,
      "objectStorage.azure.accountKey": key,
      "objectStorage.azure.container": containerName,
    };
    config.getString.callsFake(configPath => {
      const name = typeof configPath === 'string' ? configPath : configPath.join('.');

      return values[name] ?? "";
    });
    const logger = {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
      debug: sandbox.stub(),
    } as sinon.SinonStubbedInstance<LoggerService>;

    return new AzureBlobStorageService(logger, config);
  }

  async function verifyLocation(location: BlobLocation, expected: Buffer): Promise<void> {
    assert.equal(location.bucket, containerName);
    assert.equal(ownedPrefixes.some(owned => location.key.startsWith(owned)), true);
    const client = container.getBlobClient(location.key);
    const properties = await client.getProperties();
    assert.equal(properties.contentLength, expected.length, "Stored length differs from submitted bytes");
    assert.equal(sha256(await client.downloadToBuffer()), sha256(expected), "Stored bytes differ from submitted bytes");

    await verifySignedRead(await service.generateBlobSasUrl(location.key, location.bucket, {
      expiresAt: new Date(Date.now() + 60_000), ttlSeconds: 60,
    }), expected);
  }

  async function verifySignedRead(url: string, expected: Buffer): Promise<void> {
    const signed = new URL(url);
    assert.equal(signed.origin, `https://${accountName}.blob.core.windows.net`);
    const objectPath = decodeURIComponent(signed.pathname);
    assert.equal(ownedPrefixes.some(owned => objectPath.startsWith(`/${containerName}/${owned}`)), true);

    const head = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(15_000) });
    assert.equal(head.status, 200, "Independent HTTP HEAD did not find the uploaded blob");
    assert.equal(Number(head.headers.get("content-length")), expected.length);

    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    assert.equal(response.status, 200, "Independent HTTP GET did not retrieve the uploaded blob");
    assert.equal(sha256(Buffer.from(await response.arrayBuffer())), sha256(expected), "HTTP delivery bytes differ from submitted bytes");
  }
});

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Set ${name} to run Azure storage acceptance`);
  return value;
}

function sha256(value: Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}
