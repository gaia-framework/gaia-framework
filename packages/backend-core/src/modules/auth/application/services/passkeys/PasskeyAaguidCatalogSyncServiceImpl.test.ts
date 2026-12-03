import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import { WinstonLoggerService } from '../../../../../core/infrastructure/services/logging/WinstonLoggerService.js';
import { PasskeyAaguidCatalogRepository } from '../../../domain/ports/repositories/PasskeyAaguidCatalogRepository.js';
import { PasskeyAaguidCatalogSyncServiceImpl } from './PasskeyAaguidCatalogSyncServiceImpl.js';

describe('PasskeyAaguidCatalogSyncServiceImpl', () => {
  let sandbox: sinon.SinonSandbox;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let repository: sinon.SinonStubbedInstance<PasskeyAaguidCatalogRepository>;
  let fetchStub: sinon.SinonStub;
  const originalFetch = global.fetch;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    configService = sandbox.createStubInstance(ConfigService);
    loggerService = sandbox.createStubInstance<LoggerService>(WinstonLoggerService);
    repository = {
      findByAaguid: sandbox.stub().resolves(null),
      findByAaguids: sandbox.stub().resolves([]),
      upsertMany: sandbox.stub().resolves(),
      getSyncState: sandbox.stub(),
      saveSyncState: sandbox.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<PasskeyAaguidCatalogRepository>;

    configService.getOptionalBoolean.callsFake((key) => {
      if (key === 'auth.webauthn.metadata.enabled') {
        return true;
      }

      return undefined;
    });
    configService.getOptionalString.callsFake((key) => {
      if (key === 'auth.webauthn.metadata.locale') {
        return 'en-US';
      }

      return undefined;
    });

    fetchStub = sandbox.stub();
    global.fetch = fetchStub as unknown as typeof fetch;
  });

  afterEach(() => {
    sandbox.restore();
    global.fetch = originalFetch;
  });

  it('syncs convenience metadata into the local catalog while preserving built-in fallback names', async () => {
    (repository.getSyncState as sinon.SinonStub)
      .onFirstCall()
      .resolves({
        sourceKey: 'fido-mds3',
        nextUpdateAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .onSecondCall()
      .resolves(null);

    fetchStub.resolves({
      status: 200,
      ok: true,
      headers: { get: (name: string) => (name.toLowerCase() === 'etag' ? 'W/"123"' : null) },
      json: async () => ({
        no: 85,
        '08987058-cadc-4b81-b6e1-30de50dcbe96': {
          friendlyNames: { 'en-US': 'Windows Hello' },
          icon: 'data:image/png;base64,QUJD',
          providerLogoLight: 'data:image/svg+xml;base64,QUJD',
        },
      }),
    });

    const service = new PasskeyAaguidCatalogSyncServiceImpl(configService, loggerService, repository);
    const result = await service.syncAll();

    expect(result.skippedMdsByNextUpdate).to.equal(true);
    expect(result.fetchedConvenience).to.equal(true);
    sinon.assert.calledOnce(repository.upsertMany as sinon.SinonStub);

    const [entries] = (repository.upsertMany as sinon.SinonStub).firstCall.args;
    const windowsHelloEntry = entries.find((entry: any) => entry.aaguid === '08987058-cadc-4b81-b6e1-30de50dcbe96');
    expect(windowsHelloEntry).to.include({
      vendorName: 'Microsoft',
      authenticatorName: 'Windows Hello',
      providerIcon: 'data:image/png;base64,QUJD',
      providerLogoLight: 'data:image/svg+xml;base64,QUJD',
    });
  });

  it('continues with built-in metadata when the convenience source fails', async () => {
    (repository.getSyncState as sinon.SinonStub)
      .onFirstCall()
      .resolves({
        sourceKey: 'fido-mds3',
        nextUpdateAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .onSecondCall()
      .resolves(null);

    fetchStub.rejects(new Error('network unavailable'));

    const service = new PasskeyAaguidCatalogSyncServiceImpl(configService, loggerService, repository);
    const result = await service.syncAll();

    expect(result.convenienceError).to.equal('network unavailable');
    sinon.assert.calledOnce(repository.upsertMany as sinon.SinonStub);

    const [entries] = (repository.upsertMany as sinon.SinonStub).firstCall.args;
    expect(entries.some((entry: any) => entry.aaguid === '08987058-cadc-4b81-b6e1-30de50dcbe96' && entry.vendorName === 'Microsoft')).to.equal(true);
  });

  it('skips sync when metadata ingestion is disabled while leaving runtime built-ins available elsewhere', async () => {
    configService.getOptionalBoolean.callsFake((key) => {
      if (key === 'auth.webauthn.metadata.enabled') {
        return false;
      }

      return undefined;
    });

    const service = new PasskeyAaguidCatalogSyncServiceImpl(configService, loggerService, repository);
    const result = await service.syncAll();

    expect(result.metadataEnabled).to.equal(false);
    sinon.assert.notCalled(fetchStub);
    sinon.assert.notCalled(repository.upsertMany as sinon.SinonStub);
  });
});