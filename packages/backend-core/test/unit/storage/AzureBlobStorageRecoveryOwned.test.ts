import 'reflect-metadata';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { BlobServiceClient } from '@azure/storage-blob';
import sinon from 'sinon';
import type { LoggerService } from '../../../src/core/domain/ports/services/LoggerService.js';
import { createConfigService } from '../../../src/config/config.js';
import { AzureBlobStorageService } from '../../../src/core/infrastructure/services/storage/azure/AzureBlobStorageService.js';
import { RecoveryOwnedAzureBlobHttpClient, coldAzureResponseHeaders, parseOriginalAzureBlobRequest } from '../../../src/core/infrastructure/services/storage/azure/RecoveryOwnedAzureBlobHttpClient.js';
import { preparedSourceConfigurationFixture } from '../workspaces/machines/RecoverySourceConfigurationClient.test.fixture.js';

describe("AzureBlobStorageService recovery-owned SDK composition", () => {
  const originals: Array<() => void> = [];
  afterEach(() => { try { while (originals.length) originals.pop()!(); } finally { sinon.restore(); } });
  const recoveryInput = () => ({
    port: 57461, objectStorage: {
      enabled: true, provider: 'azure', azure: {
        mode: 'recovery-owned', accountName: 'syntheticsource', accountKey: Buffer.alloc(32, 7).toString('base64'), container: 'private',
        recoveryOwned: {
          sourceAccount: 'syntheticsource', recipientAccount: 'syntheticrecipient', role: 'source',
          enrollmentId: '11111111-1111-4111-8111-111111111111', generation: '1', writerOrigin: 'https://writer.example.test',
          readOrigin: 'https://read.example.test', containers: 'private', allowedReadOrigins: 'https://app.example.test',
          serverCertificateSha256: 'a'.repeat(64), tlsCa: 'SYNTHETIC_TEST_CA\n', tlsCertificate: 'SYNTHETIC_TEST_CERT\n', tlsPrivateKey: 'SYNTHETIC_TEST_KEY\n'
        }
      }
    }
  });
  async function prepared(input = recoveryInput()) {
    const original = await preparedSourceConfigurationFixture(input);
    originals.push(original.restore);
    return original.config;
  }
  it('requires the SAME authenticated configuration task before constructing the SDK/client', async () => {
    const config = createConfigService(recoveryInput());
    const service = new AzureBlobStorageService({} as LoggerService, config);
    await assert.rejects(service.generateBlobSasUrl('object'), /SAME genuine/);
    assert.equal(Reflect.get(service, 'connection'), undefined);
  });
  it('uses the retained bounded HTTP client, one SDK attempt and enrolled read-delivery origin', async () => {
    const config = await prepared();
    const service = new AzureBlobStorageService({} as LoggerService, config);
    const url = new URL(await service.generateBlobSasUrl('object'));
    assert.equal(url.origin, 'https://read.example.test');
    assert.equal(url.pathname, '/private/object');
    const connection = Reflect.get(service, 'connection') as { mode: string; serviceClient: BlobServiceClient };
    const pipeline = Reflect.get(connection.serviceClient, 'pipeline') as { options: { httpClient?: unknown; retryOptions?: { maxTries?: number } } };
    assert.equal(connection.mode, 'recovery-owned');
    assert(pipeline.options.httpClient instanceof RecoveryOwnedAzureBlobHttpClient);
    assert.equal(pipeline.options.retryOptions?.maxTries, 1);
    assert.equal(pipeline.options.httpClient.custodyObservation().directAzureFallback, false);
    pipeline.options.httpClient.closeObservations();
  });
  it('passes a real SDK read through the retained client and never retries a rejected dispatch', async () => {
    const config = await prepared(), service = new AzureBlobStorageService({} as LoggerService, config);
    const sending = sinon.stub(RecoveryOwnedAzureBlobHttpClient.prototype, 'sendRequest');
    sending.callsFake(async request => {
      const url = new URL(request.url);
      parseOriginalAzureBlobRequest({
        sourceAccount: 'syntheticsource', recipientAccount: 'syntheticrecipient',
        containers: ['private'], allowedReadOrigins: ['https://app.example.test']
      }, request.method,
        url.pathname + url.search, request.headers.rawHeaders(), 'source');
      return {
        request, status: 200,
        headers: coldAzureResponseHeaders({
          'content-length': '4', 'content-type': 'application/octet-stream',
          etag: '"synthetic-original-etag"', 'last-modified': 'Tue, 01 Jan 2030 00:00:00 GMT'
        }),
        readableStreamBody: Readable.from([Buffer.from('safe')])
      };
    });
    assert.equal((await service.downloadBlob('object')).toString(), 'safe');
    assert.equal(new URL(sending.firstCall.args[0].url).origin, 'https://syntheticsource.blob.core.windows.net');
    assert.equal(sending.firstCall.args[0].method, 'GET');
    sending.resetHistory();
    sending.rejects(new Error('SYNTHETIC_ORIGINAL_DISPATCH_REFUSED'));
    await assert.rejects(service.downloadBlob('object'), /SYNTHETIC_ORIGINAL_DISPATCH_REFUSED/);
    sinon.assert.calledOnce(sending);
    const connection = Reflect.get(service, 'connection') as { serviceClient: BlobServiceClient };
    const pipeline = Reflect.get(connection.serviceClient, 'pipeline') as { options: { httpClient: RecoveryOwnedAzureBlobHttpClient } };
    pipeline.options.httpClient.closeObservations();
  });
  for (const changed of ['account', 'container', 'origin', 'missing-tls', 'connection-string'] as const) {
    it(`refuses ${changed} before storing a recovery SDK connection`, async () => {
      const input = recoveryInput();
      if (changed === 'account') input.objectStorage.azure.accountName = 'foreignaccount';
      if (changed === 'container') input.objectStorage.azure.container = 'foreign';
      if (changed === 'origin') input.objectStorage.azure.recoveryOwned.readOrigin = 'http://read.example.test';
      if (changed === 'missing-tls') input.objectStorage.azure.recoveryOwned.tlsPrivateKey = '';
      const value = changed === 'connection-string' ? {
        ...input, objectStorage: {
          ...input.objectStorage,
          azure: { ...input.objectStorage.azure, connectionString: 'SYNTHETIC_MUST_NOT_USE' }
        }
      } : input;
      let service: AzureBlobStorageService | undefined;
      await assert.rejects(async () => {
        const config = await prepared(value);
        service = new AzureBlobStorageService({} as LoggerService, config);
        await service.generateBlobSasUrl('object');
      });
      if (service) assert.equal(Reflect.get(service, 'connection'), undefined);
    });
  }
});
