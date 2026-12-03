import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import type { Media } from '../../../domain/models/media/Media.js';
import type { MediaRepository } from '../../../domain/ports/repositories/media/MediaRepository.js';
import type { LoggerService } from '../../../domain/ports/services/LoggerService.js';
import type { ObjectStorageService } from '../../../domain/ports/services/storage/ObjectStorageService.js';
import { MediaUploadServiceImpl } from './MediaUploadServiceImpl.js';

chai.use(chaiAsPromised);
const { expect } = chai;

describe('MediaUploadServiceImpl', () => {
  let sandbox: sinon.SinonSandbox;
  let repository: sinon.SinonStubbedInstance<MediaRepository>;
  let storage: sinon.SinonStubbedInstance<ObjectStorageService>;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let logger: sinon.SinonStubbedInstance<LoggerService>;
  let service: MediaUploadServiceImpl;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    repository = {
      createOrClaimUpload: sandbox.stub(),
      renewUploadLease: sandbox.stub().resolves(true),
      completeUpload: sandbox.stub(),
      recordUploadFailure: sandbox.stub().resolves(true),
    } as sinon.SinonStubbedInstance<MediaRepository>;
    storage = {
      resolveObjectLocation: sandbox.stub().returns({ bucket: 'private', key: 'users/u/run/input/hash.png' }),
      ensureObject: sandbox.stub().resolves(),
    } as sinon.SinonStubbedInstance<ObjectStorageService>;
    config = sandbox.createStubInstance(ConfigService);
    config.getOptionalNumber.withArgs('objectStorage.upload.leaseDurationMs').returns(60_000);
    config.getOptionalNumber.withArgs('objectStorage.upload.contentionWaitMs').returns(1_000);
    config.getOptionalNumber.withArgs('objectStorage.upload.pollIntervalMs').returns(1);
    logger = {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
      debug: sandbox.stub(),
    } as sinon.SinonStubbedInstance<LoggerService>;
    service = new MediaUploadServiceImpl(repository, storage, config, logger);
  });

  afterEach(() => sandbox.restore());

  it('creates database authority before mutating object storage and completes by lease token', async () => {
    repository.createOrClaimUpload.callsFake(async input => ({
      state: 'claimed',
      media: pendingMedia(input.media, input.leaseToken, 1),
      leaseToken: input.leaseToken,
    }));
    repository.completeUpload.callsFake(async (id, token) => readyMedia(id, token));

    const result = await service.store(uploadInput());

    expect(result.status).to.equal('ready');
    sinon.assert.callOrder(
      repository.createOrClaimUpload,
      storage.ensureObject,
      repository.completeUpload,
    );
    expect(storage.ensureObject.firstCall.args[0]).to.deep.equal({
      bucket: 'private',
      key: 'users/u/run/input/hash.png',
    });
    expect(repository.completeUpload.firstCall.args[1]).to.equal(
      repository.createOrClaimUpload.firstCall.args[0].leaseToken,
    );
  });

  it('reuses an existing ready intent without touching storage', async () => {
    repository.createOrClaimUpload.resolves({ state: 'ready', media: readyMedia('media-1', null) });

    expect((await service.store(uploadInput())).id).to.equal('media-1');
    sinon.assert.notCalled(storage.ensureObject);
    sinon.assert.notCalled(repository.completeUpload);
  });

  it('waits for a contended upload and reloads the winning ready row', async () => {
    repository.createOrClaimUpload.onFirstCall().callsFake(async input => ({
      state: 'busy',
      media: pendingMedia(input.media, 'other-lease', 1),
      retryAt: new Date(Date.now() + 10_000),
    }));
    repository.createOrClaimUpload.onSecondCall().resolves({
      state: 'ready',
      media: readyMedia('media-1', null),
    });

    expect((await service.store(uploadInput())).status).to.equal('ready');
    sinon.assert.calledTwice(repository.createOrClaimUpload);
    sinon.assert.notCalled(storage.ensureObject);
  });

  it('records a sanitized category and leaves a failed upload intent recoverable', async () => {
    repository.createOrClaimUpload.callsFake(async input => ({
      state: 'claimed',
      media: pendingMedia(input.media, input.leaseToken, 1),
      leaseToken: input.leaseToken,
    }));
    storage.ensureObject.rejects(new Error('secret endpoint and object key'));

    await expect(service.store(uploadInput())).to.be.rejectedWith('Required content media could not be stored');

    sinon.assert.notCalled(repository.completeUpload);
    sinon.assert.calledOnceWithExactly(
      repository.recordUploadFailure,
      sinon.match.string,
      sinon.match.string,
      'storage_unavailable',
    );
    expect(repository.recordUploadFailure.firstCall.args[2]).not.to.include('secret');
  });

  it('does not touch object storage when intent persistence fails', async () => {
    repository.createOrClaimUpload.rejects(new Error('database unavailable'));

    await expect(service.store(uploadInput())).to.be.rejectedWith('database unavailable');

    sinon.assert.notCalled(storage.ensureObject);
    sinon.assert.notCalled(repository.completeUpload);
  });

  it('reconciles an object written before a failed ready transition on retry', async () => {
    repository.createOrClaimUpload.callsFake(async input => ({
      state: 'claimed',
      media: pendingMedia(input.media, input.leaseToken, 2),
      leaseToken: input.leaseToken,
    }));
    repository.completeUpload.onFirstCall().resolves(null);
    repository.completeUpload.onSecondCall().callsFake(async (id, token) => readyMedia(id, token));

    await expect(service.store(uploadInput())).to.be.rejectedWith('Required content media could not be stored');
    const recovered = await service.store(uploadInput());

    expect(recovered.status).to.equal('ready');
    sinon.assert.calledTwice(storage.ensureObject);
    sinon.assert.calledTwice(repository.createOrClaimUpload);
    sinon.assert.calledTwice(repository.completeUpload);
    expect(storage.ensureObject.firstCall.args[0]).to.deep.equal(storage.ensureObject.secondCall.args[0]);
  });

  it('rejects stale completion when upload authority was lost', async () => {
    repository.createOrClaimUpload.callsFake(async input => ({
      state: 'claimed',
      media: pendingMedia(input.media, input.leaseToken, 2),
      leaseToken: input.leaseToken,
    }));
    repository.completeUpload.resolves(null);

    await expect(service.store(uploadInput())).to.be.rejectedWith('Required content media could not be stored');
    sinon.assert.calledOnce(storage.ensureObject);
    sinon.assert.calledOnce(repository.recordUploadFailure);
  });

  it('does not complete an upload cancelled after object creation', async () => {
    const abortController = new AbortController();
    const cancellation = new Error('cancelled by caller');
    repository.createOrClaimUpload.callsFake(async input => ({
      state: 'claimed',
      media: pendingMedia(input.media, input.leaseToken, 1),
      leaseToken: input.leaseToken,
    }));
    storage.ensureObject.callsFake(async () => {
      abortController.abort(cancellation);
    });

    await expect(service.store({
      ...uploadInput(),
      abortSignal: abortController.signal,
    })).to.be.rejectedWith('cancelled by caller');

    sinon.assert.notCalled(repository.completeUpload);
    sinon.assert.calledOnceWithExactly(
      repository.recordUploadFailure,
      sinon.match.string,
      sinon.match.string,
      'cancelled',
    );
  });

  it('renews upload authority while immutable object creation is still active', async () => {
    config.getOptionalNumber.withArgs('objectStorage.upload.leaseDurationMs').returns(30);
    repository.createOrClaimUpload.callsFake(async input => ({
      state: 'claimed',
      media: pendingMedia(input.media, input.leaseToken, 1),
      leaseToken: input.leaseToken,
    }));
    storage.ensureObject.callsFake(async () => {
      await new Promise(resolve => setTimeout(resolve, 45));
    });
    repository.completeUpload.callsFake(async (id, token) => readyMedia(id, token));

    expect((await service.store(uploadInput())).status).to.equal('ready');

    expect(repository.renewUploadLease.callCount).to.be.greaterThan(0);
    sinon.assert.calledOnce(repository.completeUpload);
  });

  it('aborts and records lease loss when renewal no longer owns the intent', async () => {
    config.getOptionalNumber.withArgs('objectStorage.upload.leaseDurationMs').returns(30);
    repository.renewUploadLease.resolves(false);
    repository.createOrClaimUpload.callsFake(async input => ({
      state: 'claimed',
      media: pendingMedia(input.media, input.leaseToken, 1),
      leaseToken: input.leaseToken,
    }));
    storage.ensureObject.callsFake(async (_location, _data, options) => {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 100);
        options.abortSignal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(options.abortSignal?.reason);
        }, { once: true });
      });
    });

    await expect(service.store(uploadInput())).to.be.rejectedWith(
      'Required content media could not be stored',
    );

    sinon.assert.notCalled(repository.completeUpload);
    sinon.assert.calledOnceWithExactly(
      repository.recordUploadFailure,
      sinon.match.string,
      sinon.match.string,
      'lease_lost',
    );
  });

  function uploadInput() {
    return {
      userId: 'user-1',
      type: 'image' as const,
      mimeType: 'image/png',
      buffer: Buffer.from('image'),
      contentHash: 'a'.repeat(64),
      extension: 'png',
      path: 'users/u/run/input',
      fileName: 'hash',
      contentDisposition: 'inline',
      origin: 'conversation_attachment' as const,
      referenceState: 'pending_reference' as const,
      listedAt: new Date(),
    };
  }

  function pendingMedia(media: Media, leaseToken: string, uploadAttempts: number): Media {
    return {
      ...media,
      status: 'upload_pending',
      uploadLeaseToken: leaseToken,
      uploadLeaseExpiresAt: new Date(Date.now() + 60_000),
      uploadAttempts,
    };
  }

  function readyMedia(id: string, _leaseToken: string | null): Media {
    return {
      id,
      userId: 'user-1',
      type: 'image',
      mimeType: 'image/png',
      fileName: 'hash.png',
      bucket: 'private',
      key: 'users/u/run/input/hash.png',
      contentHash: 'a'.repeat(64),
      fileSize: 5,
      origin: 'conversation_attachment',
      listedAt: new Date(),
      status: 'ready',
      referenceState: 'pending_reference',
      uploadLeaseToken: null,
      uploadLeaseExpiresAt: null,
      uploadAttempts: 1,
      lastUploadError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  }
});
