import { createHash } from "node:crypto";
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { StorageSharedKeyCredential } from "@azure/storage-blob";
import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import type { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import { AzureBlobStorageService } from "./AzureBlobStorageService.js";

describe("AzureBlobStorageService immutable media", () => {
  let sandbox: sinon.SinonSandbox;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    configService = sandbox.createStubInstance(ConfigService);
    configService.getString.withArgs("objectStorage.azure.container").returns("private");
    configService.getString.withArgs("objectStorage.azure.mode").returns("cloud");
    loggerService = {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
      debug: sandbox.stub(),
    } as sinon.SinonStubbedInstance<LoggerService>;
  });

  afterEach(() => sandbox.restore());

  it('forwards cleanup cancellation and rejects pre-aborted operations without contacting storage', async () => {
    const service = new AzureBlobStorageService(loggerService, configService);
    const controller = new AbortController();
    const waitForAbort = (options: { abortSignal: AbortSignal }) => new Promise<never>((_resolve, reject) => {
      options.abortSignal.addEventListener('abort', () => reject(options.abortSignal.reason), { once: true });
    });
    const getProperties = sandbox.stub().callsFake(waitForAbort);
    const deleteIfExists = sandbox.stub().callsFake(waitForAbort);
    Reflect.set(service, 'connection', {
      mode: 'cloud',
      serviceClient: {
        getContainerClient: sandbox.stub().returns({
          getBlobClient: sandbox.stub().returns({ getProperties, deleteIfExists }),
        }),
      },
      sharedKeyCredential: {},
    });
    const options = { abortSignal: controller.signal };
    const exists = assert.rejects(service.blobExists('old', 'private', options), /Cleanup cancelled/);
    const deletion = assert.rejects(service.deleteBlob('old', 'private', options), /Cleanup cancelled/);

    controller.abort(new Error('Cleanup cancelled'));
    await Promise.all([exists, deletion]);
    await assert.rejects(service.blobExists('old', 'private', options), /Cleanup cancelled/);
    await assert.rejects(service.deleteBlob('old', 'private', options), /Cleanup cancelled/);

    sinon.assert.calledOnceWithExactly(getProperties, options);
    sinon.assert.calledOnceWithExactly(deleteIfExists, options);
  });

  it('destroys a bounded download stream when a chunk exceeds the byte limit', async () => {
    const service = new AzureBlobStorageService(loggerService, configService);
    const stream = new Readable({ highWaterMark: 1, read() { this.push(Buffer.alloc(8)); } });
    const destroy = sandbox.spy(stream, 'destroy');
    const download = sandbox.stub().resolves({ readableStreamBody: stream });
    Reflect.set(service, 'connection', { mode: 'cloud', serviceClient: {
      getContainerClient: sandbox.stub().returns({ getBlobClient: sandbox.stub().returns({ download }) }),
    }, sharedKeyCredential: {} });
    await assert.rejects(service.downloadBlob('oversized', 'private', { maxBytes: 4 }), /requested byte limit/);
    sinon.assert.calledOnce(destroy);
    expect(stream.destroyed).to.equal(true);
  });

  it('keeps ordinary and within-limit Azure downloads working', async () => {
    const service = new AzureBlobStorageService(loggerService, configService);
    const download = sandbox.stub().callsFake(async () => ({ readableStreamBody: Readable.from([Buffer.from('safe')]) }));
    Reflect.set(service, 'connection', { mode: 'cloud', serviceClient: {
      getContainerClient: sandbox.stub().returns({ getBlobClient: sandbox.stub().returns({ download }) }),
    }, sharedKeyCredential: {} });
    expect((await service.downloadBlob('image', 'private', { maxBytes: 4 })).toString()).to.equal('safe');
    expect((await service.downloadBlob('image', 'private')).toString()).to.equal('safe');
  });

  it("validates cloud containers without creating them", async () => {
    const service = new AzureBlobStorageService(loggerService, configService);
    const exists = sandbox.stub().resolves(true);
    const createIfNotExists = sandbox.stub();
    Reflect.set(service, "connection", {
      mode: "cloud",
      serviceClient: {
        getContainerClient: sandbox.stub().returns({ exists, createIfNotExists }),
      },
      sharedKeyCredential: {},
    });

    expect(await service.ensureTargetExists()).to.deep.equal({ created: false });
    sinon.assert.calledOnce(exists);
    sinon.assert.notCalled(createIfNotExists);
  });

  it("creates Azurite containers and applies the complete configured HTTP origin set", async () => {
    const service = new AzureBlobStorageService(loggerService, configService);
    configService.getOptionalString.withArgs("allowedOrigins")
      .returns("http://localhost:3000, https://gaia.example/");
    configService.getOptionalString.withArgs("apiBaseUrl")
      .returns("https://api.gaia.example/v1");
    configService.getOptionalString.withArgs("frontendBaseUrl")
      .returns("https://gaia.example");
    configService.getOptionalStringArray.withArgs("frontendAllowedUrls")
      .returns(["http://localhost:3001", "gaia://oauth-callback"]);
    const createIfNotExists = sandbox.stub().resolves({ succeeded: true });
    const setProperties = sandbox.stub().resolves();
    Reflect.set(service, "connection", {
      mode: "azurite",
      serviceClient: {
        getContainerClient: sandbox.stub().returns({ createIfNotExists }),
        setProperties,
      },
      sharedKeyCredential: {},
    });

    expect(await service.ensureTargetExists()).to.deep.equal({ created: true });
    sinon.assert.calledOnce(setProperties);
    expect(setProperties.firstCall.args[0].cors).to.deep.equal([{
      allowedOrigins: [
        "http://localhost:3000",
        "https://gaia.example",
        "https://api.gaia.example",
        "http://localhost:3001",
      ].join(","),
      allowedMethods: "GET,HEAD,OPTIONS",
      allowedHeaders: "range,x-ms-*",
      exposedHeaders: "accept-ranges,content-length,content-range,content-type,etag,last-modified,x-ms-*",
      maxAgeInSeconds: 3600,
    }]);
  });

  it("conditionally creates a missing object and verifies the same immutable metadata", async () => {
    const service = new AzureBlobStorageService(loggerService, configService);
    const payload = Buffer.from("azure-immutable-media");
    const contentHash = createHash("sha256").update(payload).digest("hex");
    const blockBlobClient = {
      getProperties: sandbox.stub(),
      uploadData: sandbox.stub().resolves(),
    };
    blockBlobClient.getProperties.onFirstCall()
      .rejects(Object.assign(new Error("missing"), { statusCode: 404 }));
    blockBlobClient.getProperties.onSecondCall().resolves({
      contentLength: payload.length,
      contentType: "image/png",
      contentDisposition: "inline",
      metadata: { gaiacontentsha256: contentHash },
    });
    Reflect.set(service, "connection", {
      mode: "cloud",
      serviceClient: {
        getContainerClient: sandbox.stub().returns({
          getBlockBlobClient: sandbox.stub().returns(blockBlobClient),
        }),
      },
      sharedKeyCredential: {},
    });
    const options = {
      extension: "png",
      path: "users/user-1/runs/run-1",
      fileName: contentHash,
      contentType: "image/png",
      contentDisposition: "inline",
      contentHash,
    };
    const location = service.resolveBufferLocation(options);

    await service.ensureBufferAtLocation(payload, location, options);

    sinon.assert.calledOnce(blockBlobClient.uploadData);
    expect(blockBlobClient.uploadData.firstCall.args[1]).to.deep.include({
      conditions: { ifNoneMatch: "*" },
      metadata: { gaiaContentSha256: contentHash },
      blobHTTPHeaders: {
        blobContentType: "image/png",
        blobContentDisposition: "inline",
      },
    });
  });

  it("reuses matching objects and rejects a conflicting deterministic key", async () => {
    const service = new AzureBlobStorageService(loggerService, configService);
    const payload = Buffer.from("azure-immutable-media");
    const contentHash = createHash("sha256").update(payload).digest("hex");
    const blockBlobClient = {
      getProperties: sandbox.stub().resolves({
        contentLength: payload.length,
        contentType: "image/png",
        contentDisposition: "inline",
        metadata: { gaiaContentSha256: contentHash },
      }),
      uploadData: sandbox.stub(),
    };
    Reflect.set(service, "connection", {
      mode: "cloud",
      serviceClient: {
        getContainerClient: sandbox.stub().returns({
          getBlockBlobClient: sandbox.stub().returns(blockBlobClient),
        }),
      },
      sharedKeyCredential: {},
    });
    const options = {
      extension: "png",
      path: "users/user-1/runs/run-1",
      fileName: contentHash,
      contentType: "image/png",
      contentDisposition: "inline",
      contentHash,
    };
    const location = service.resolveBufferLocation(options);

    await service.ensureBufferAtLocation(payload, location, options);
    blockBlobClient.getProperties.resolves({
      contentLength: payload.length,
      contentType: "image/png",
      contentDisposition: "inline",
      metadata: { gaiaContentSha256: "f".repeat(64) },
    });

    let failure: unknown;
    try {
      await service.ensureBufferAtLocation(payload, location, options);
    } catch (error) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(Error);
    expect((failure as Error).message).to.include("conflicting content");
    sinon.assert.notCalled(blockBlobClient.uploadData);
  });

  it('verifies a metadata-free blob on the original client with a version-bound, size-limited read', async () => {
    const service = new AzureBlobStorageService(loggerService, configService);
    const payload = Buffer.from('private artifact');
    const options = { extension: 'txt', path: 'workspace/artifacts', fileName: 'marker',
      contentHash: createHash('sha256').update(payload).digest('hex'), abortSignal: new AbortController().signal };
    const blob = {
      getProperties: sandbox.stub().resolves({ contentLength: payload.length, etag: 'original-version' }),
      download: sandbox.stub(), uploadFile: sandbox.stub(),
    };
    const getBlockBlobClient = sandbox.stub().returns(blob);
    Reflect.set(service, 'connection', { mode: 'azurite', sharedKeyCredential: {},
      serviceClient: { getContainerClient: sandbox.stub().returns({ getBlockBlobClient }) } });
    const location = service.resolveBufferLocation(options);
    for (const bytes of [payload, Buffer.alloc(payload.length), Buffer.concat([payload, Buffer.from('extra')])]) {
      blob.download.resolves({ readableStreamBody: Readable.from([bytes]) });
      const verify = service.ensureFileAtLocation('source.txt', payload.length, location, options);
      if (bytes === payload) await verify;
      else await assert.rejects(verify, /conflicting content/);
    }
    sinon.assert.alwaysCalledWithExactly(blob.download, 0, undefined, {
      abortSignal: options.abortSignal, conditions: { ifMatch: 'original-version' },
    });
    sinon.assert.alwaysCalledWithExactly(getBlockBlobClient, location.key);
    sinon.assert.notCalled(blob.uploadFile);
  });

  for (const uploadKind of ["buffer", "file"] as const) {
    for (const uploadStatus of ["acknowledged", "precondition-failed"] as const) {
      it(`rejects ${uploadKind} upload ${uploadStatus} when no object was stored`, async () => {
        const service = new AzureBlobStorageService(loggerService, configService);
        const payload = Buffer.from("must-actually-be-stored");
        const options = {
          extension: "bin",
          path: "acceptance",
          fileName: "missing-object",
          contentHash: createHash("sha256").update(payload).digest("hex"),
        };
        const upload = sandbox.stub();
        if (uploadStatus === "acknowledged") {
          upload.resolves();
        } else {
          upload.rejects(Object.assign(new Error("condition failed"), { statusCode: 412 }));
        }

        const blockBlobClient = {
          getProperties: sandbox.stub().rejects(Object.assign(new Error("missing"), { statusCode: 404 })),
          uploadData: upload,
          uploadFile: upload,
        };
        Reflect.set(service, "connection", {
          mode: "cloud",
          serviceClient: {
            getContainerClient: sandbox.stub().returns({
              getBlockBlobClient: sandbox.stub().returns(blockBlobClient),
            }),
          },
          sharedKeyCredential: {},
        });
        const location = service.resolveBufferLocation(options);
        const attempt = uploadKind === "buffer"
          ? service.ensureBufferAtLocation(payload, location, options)
          : service.ensureFileAtLocation("fixture.bin", payload.length, location, options);

        await assert.rejects(attempt, /does not match the upload intent/);
        sinon.assert.calledOnce(upload);
        sinon.assert.calledTwice(blockBlobClient.getProperties);
      });
    }
  }

  it("uses the public Azurite origin for signed delivery without changing the object path", async () => {
    const service = new AzureBlobStorageService(loggerService, configService);
    const credential = new StorageSharedKeyCredential(
      "devstoreaccount1",
      "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==",
    );
    Reflect.set(service, "connection", {
      mode: "azurite",
      serviceClient: {
        getContainerClient: sandbox.stub().returns({
          getBlobClient: sandbox.stub().returns({
            url: "http://azurite:10000/devstoreaccount1/private/users/user-1/file.txt",
          }),
        }),
      },
      sharedKeyCredential: credential,
      publicBlobEndpoint: new URL("http://localhost:10000/devstoreaccount1"),
    });

    const signed = new URL(await service.generateBlobSasUrl("users/user-1/file.txt"));

    expect(signed.origin).to.equal("http://localhost:10000");
    expect(signed.pathname).to.equal("/devstoreaccount1/private/users/user-1/file.txt");
    expect(signed.searchParams.get("sig")).to.be.a("string").and.not.empty;
  });

  it("removes the internal Azurite port when the public HTTPS endpoint uses its default port", async () => {
    const service = new AzureBlobStorageService(loggerService, configService);
    const credential = new StorageSharedKeyCredential(
      "devstoreaccount1",
      "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==",
    );
    Reflect.set(service, "connection", {
      mode: "azurite",
      serviceClient: {
        getContainerClient: sandbox.stub().returns({
          getBlobClient: sandbox.stub().returns({
            url: "http://127.0.0.1:10010/devstoreaccount1/private/users/user-1/photo.jpg",
          }),
        }),
      },
      sharedKeyCredential: credential,
      publicBlobEndpoint: new URL("https://gaia.example.com/devstoreaccount1"),
    });

    const signed = new URL(await service.generateBlobSasUrl("users/user-1/photo.jpg"));

    expect(signed.origin).to.equal("https://gaia.example.com");
    expect(signed.port).to.equal("");
    expect(signed.pathname).to.equal("/devstoreaccount1/private/users/user-1/photo.jpg");
    expect(signed.searchParams.get("sig")).to.be.a("string").and.not.empty;
  });

  it("constructs a cloud service client from an account name and key", () => {
    const values: Record<string, string> = {
      "objectStorage.azure.mode": "cloud",
      "objectStorage.azure.accountName": "gaiaaccount",
      "objectStorage.azure.accountKey": "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==",
    };
    configService.getString.resetBehavior();
    configService.getString.callsFake(configPath => {
      const key = typeof configPath === 'string' ? configPath : configPath.join('.');

      return values[key] ?? "";
    });
    const service = new AzureBlobStorageService(loggerService, configService);

    const connection = Reflect.get(service, "getConnection").call(service);

    expect(connection.mode).to.equal("cloud");
    expect(connection.serviceClient.url).to.equal("https://gaiaaccount.blob.core.windows.net/");
  });

  it("constructs a cloud service client from a shared-key connection string", () => {
    const accountKey = "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==";
    configService.getString.withArgs("objectStorage.azure.mode").returns("cloud");
    configService.getOptionalString.withArgs("objectStorage.azure.connectionString").returns(
      `DefaultEndpointsProtocol=https;AccountName=gaiaaccount;AccountKey=${accountKey};EndpointSuffix=core.windows.net`,
    );
    const service = new AzureBlobStorageService(loggerService, configService);

    const connection = Reflect.get(service, "getConnection").call(service);

    expect(connection.mode).to.equal("cloud");
    expect(connection.serviceClient.url).to.equal("https://gaiaaccount.blob.core.windows.net/");
  });

  it("rejects mismatched Azurite account paths", () => {
    const values: Record<string, string> = {
      "objectStorage.azure.mode": "azurite",
      "objectStorage.azure.azurite.blobEndpoint": "http://azurite:10000/devstoreaccount1",
      "objectStorage.azure.azurite.publicBlobEndpoint": "http://localhost:10000/other-account",
    };
    configService.getString.resetBehavior();
    configService.getString.callsFake(configPath => {
      const key = typeof configPath === 'string' ? configPath : configPath.join('.');

      return values[key] ?? "";
    });
    const service = new AzureBlobStorageService(loggerService, configService);

    expect(() => Reflect.get(service, "getConnection").call(service)).to.throw(
      "same account path",
    );
  });
});
