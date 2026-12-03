import { expect } from 'chai';
import sinon from 'sinon';
import { PasskeyAaguidCatalogRepository } from '../../../domain/ports/repositories/PasskeyAaguidCatalogRepository.js';
import { PasskeyAaguidCatalogServiceImpl } from './PasskeyAaguidCatalogServiceImpl.js';
import { listBuiltinPasskeyAaguidCatalogEntries } from './PasskeyAaguidCatalogBuiltins.js';

describe('PasskeyAaguidCatalogServiceImpl', () => {
  let sandbox: sinon.SinonSandbox;
  let repository: sinon.SinonStubbedInstance<PasskeyAaguidCatalogRepository>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    repository = {
      findByAaguid: sandbox.stub().resolves(null),
      findByAaguids: sandbox.stub().resolves([]),
      upsertMany: sandbox.stub().resolves(),
      getSyncState: sandbox.stub().resolves(null),
      saveSyncState: sandbox.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<PasskeyAaguidCatalogRepository>;
  });

  afterEach(() => {
    sandbox.restore();
  });

  it('resolves built-in Windows Hello metadata', async () => {
    const service = new PasskeyAaguidCatalogServiceImpl(repository);
    const windowsHello = listBuiltinPasskeyAaguidCatalogEntries().find((entry) => entry.authenticatorName === 'Windows Hello');

    expect(await service.resolve(windowsHello?.aaguid)).to.deep.equal({
      vendorName: 'Microsoft',
      authenticatorName: 'Windows Hello',
      providerIcon: undefined,
      providerLogoLight: undefined,
      providerLogoDark: undefined,
    });
  });

  it('returns stored metadata when the catalog contains an entry', async () => {
    repository.findByAaguid.resolves({
      aaguid: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      vendorName: 'Acme',
      authenticatorName: 'Acme Key',
      providerLogoLight: 'data:image/svg+xml;base64,QUJD',
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any);
    const service = new PasskeyAaguidCatalogServiceImpl(repository);

    expect(await service.resolve('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')).to.deep.equal({
      vendorName: 'Acme',
      authenticatorName: 'Acme Key',
      providerIcon: undefined,
      providerLogoLight: 'data:image/svg+xml;base64,QUJD',
      providerLogoDark: undefined,
    });
  });

  it('returns undefined for unknown aaguid values', async () => {
    const service = new PasskeyAaguidCatalogServiceImpl(repository);

    expect(await service.resolve('00000000-0000-0000-0000-000000000000')).to.be.undefined;
  });
});
