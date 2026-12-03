import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { BlobServiceClient, StorageSharedKeyCredential } from "@azure/storage-blob";
import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import type { LoggerService } from "../../../src/core/domain/ports/services/LoggerService.js";
import { AzureBlobStorageService } from "../../../src/core/infrastructure/services/storage/azure/AzureBlobStorageService.js";

const AZURITE_ACCOUNT_NAME = "devstoreaccount1";
const AZURITE_ACCOUNT_KEY = "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==";
const describeAzurite = process.env.GAIA_RUN_AZURITE_STORAGE_TESTS === "true"
  ? describe
  : describe.skip;

describeAzurite("Azure object storage through Azurite", () => {
  const internalEndpoint = process.env.GAIA_TEST_AZURITE_BLOB_ENDPOINT
    ?? "http://127.0.0.1:10000/devstoreaccount1";
  const publicEndpoint = process.env.GAIA_TEST_AZURITE_PUBLIC_BLOB_ENDPOINT
    ?? internalEndpoint;
  let sandbox: sinon.SinonSandbox;
  let service: AzureBlobStorageService;
  let containerName: string;
  let blobServiceClient: BlobServiceClient;
  let temporaryDirectory: string;

  beforeEach(async () => {
    sandbox = sinon.createSandbox();
    containerName = `gaia-storage-${randomUUID().replaceAll("-", "").slice(0, 20)}`;
    temporaryDirectory = await mkdtemp(path.join(tmpdir(), "gaia-azurite-"));
    const configService = sandbox.createStubInstance(ConfigService);
    const values: Record<string, string> = {
      "objectStorage.azure.mode": "azurite",
      "objectStorage.azure.container": containerName,
      "objectStorage.azure.azurite.blobEndpoint": internalEndpoint,
      "objectStorage.azure.azurite.publicBlobEndpoint": publicEndpoint,
    };
    configService.getString.callsFake(configPath => {
      const key = typeof configPath === 'string' ? configPath : configPath.join('.');

      return values[key] ?? "";
    });
    const loggerService = {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
      debug: sandbox.stub(),
    } as sinon.SinonStubbedInstance<LoggerService>;
    service = new AzureBlobStorageService(loggerService, configService);
    blobServiceClient = new BlobServiceClient(
      internalEndpoint,
      new StorageSharedKeyCredential(AZURITE_ACCOUNT_NAME, AZURITE_ACCOUNT_KEY),
    );
  });

  afterEach(async () => {
    await blobServiceClient.getContainerClient(containerName).deleteIfExists();
    await rm(temporaryDirectory, { recursive: true, force: true });
    sandbox.restore();
  });

  it("provisions idempotently and supports immutable upload, delivery, append, and deletion", async () => {
    expect(await service.ensureTargetExists()).to.deep.equal({ created: true });
    expect(await service.ensureTargetExists()).to.deep.equal({ created: false });
    expect(await service.checkTarget()).to.equal(true);

    const payload = Buffer.from("gaia-azurite-integration");
    const contentHash = createHash("sha256").update(payload).digest("hex");
    const options = {
      extension: "txt",
      path: "users/user-1/runs/run-1",
      fileName: contentHash,
      contentType: "text/plain",
      contentDisposition: 'attachment; filename="artifact.txt"',
      contentHash,
    };
    const location = service.resolveBufferLocation(options);

    await service.ensureBufferAtLocation(payload, location, options);
    await service.ensureBufferAtLocation(payload, location, options);
    expect(await service.downloadBlob(location.key)).to.deep.equal(payload);
    expect(await service.blobExists(location.key)).to.equal(true);

    let conflict: unknown;
    try {
      await service.ensureBufferAtLocation(Buffer.from("different"), location, {
        ...options,
        contentHash: createHash("sha256").update("different").digest("hex"),
      });
    } catch (error) {
      conflict = error;
    }
    expect(conflict).to.be.instanceOf(Error);

    const filePath = path.join(temporaryDirectory, "streamed.txt");
    await writeFile(filePath, payload);
    const fileLocation = service.resolveBufferLocation({
      ...options,
      path: "users/user-1/runs/run-2",
    });
    await service.ensureFileAtLocation(filePath, payload.length, fileLocation, {
      ...options,
      path: "users/user-1/runs/run-2",
    });
    expect(await service.downloadBlob(fileLocation.key)).to.deep.equal(payload);

    const signedUrl = await service.generateBlobSasUrl(location.key, location.bucket, {
      expiresAt: new Date(Date.now() + 60_000),
      ttlSeconds: 60,
    });
    const signed = new URL(signedUrl);
    expect(signed.origin).to.equal(new URL(publicEndpoint).origin);
    expect(signed.hostname).not.to.equal("azurite");

    const response = await fetch(signed);
    expect(response.status).to.equal(200);
    expect(Buffer.from(await response.arrayBuffer())).to.deep.equal(payload);
    expect(response.headers.get("content-disposition")).to.equal(options.contentDisposition);

    const head = await fetch(signed, { method: "HEAD" });
    expect(head.status).to.equal(200);
    expect(head.headers.get("content-length")).to.equal(String(payload.length));

    const range = await fetch(signed, { headers: { range: "bytes=0-3" } });
    expect(range.status).to.equal(206);
    expect(Buffer.from(await range.arrayBuffer())).to.deep.equal(payload.subarray(0, 4));

    const tampered = new URL(signed);
    tampered.searchParams.set("sig", "tampered");
    expect((await fetch(tampered)).status).to.equal(403);

    await service.appendToBlob("audio/session.pcm", Buffer.from("first-"), "audio/pcm");
    await service.appendToBlob("audio/session.pcm", Buffer.from("second"), "audio/pcm");
    expect((await service.downloadBlob("audio/session.pcm")).toString()).to.equal("first-second");

    await service.deleteBlob(location.key);
    expect(await service.blobExists(location.key)).to.equal(false);
  });
});
