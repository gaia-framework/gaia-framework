import { expect } from 'chai';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sinon from 'sinon';
import type { ConfigService } from '@gaia-framework/config';
import type { MediaUploadService } from '../../../../core/application/services/media/MediaUploadService.js';
import type { WorkspaceRunAppService } from '../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import type { WorkspaceArtifact } from '../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type { WorkspaceRunRepository } from '../../domain/ports/repositories/WorkspaceRunRepository.js';
import { WorkspaceArtifactAppServiceImpl } from './WorkspaceArtifactAppServiceImpl.js';
import type { PublishWorkspaceArtifactInput } from './WorkspaceArtifactAppService.js';
import { WorkspaceRunAuthenticationError } from '../../domain/errors/WorkspaceRunAuthenticationError.js';

describe('WorkspaceArtifactAppServiceImpl', () => {
  let directory: string;
  let stagedFilePath: string;
  let repository: sinon.SinonStubbedInstance<WorkspaceRunRepository>;
  let authority: sinon.SinonStubbedInstance<WorkspaceRunAppService>;
  let uploads: sinon.SinonStubbedInstance<MediaUploadService>;
  let service: WorkspaceArtifactAppServiceImpl;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gaia-workspace-artifact-'));
    stagedFilePath = join(directory, 'result.json');
    await writeFile(stagedFilePath, '{"ok":true}', { mode: 0o600 });
    repository = { addArtifact: sinon.stub() } as unknown as sinon.SinonStubbedInstance<WorkspaceRunRepository>;
    authority = { verifyRunTokenAndGetRun: sinon.stub() } as unknown as sinon.SinonStubbedInstance<WorkspaceRunAppService>;
    uploads = { store: sinon.stub() } as unknown as sinon.SinonStubbedInstance<MediaUploadService>;
    const config = {
      getBoolean: sinon.stub().withArgs('objectStorage.enabled').returns(true),
      getOptionalNumber: sinon.stub().callsFake((key: string) => ({
        'workspace-executor.artifacts.maxFiles': 20,
        'workspace-executor.artifacts.maxFileBytes': 100,
        'workspace-executor.artifacts.maxTotalBytes': 250,
      })[key]),
    } as unknown as ConfigService;
    service = new WorkspaceArtifactAppServiceImpl(repository, authority, uploads, config);
  });

  afterEach(async () => {
    sinon.restore();
    await rm(directory, { recursive: true, force: true });
  });

  it('authorizes upload using the existing workspace authority without storage side effects', async () => {
    authority.verifyRunTokenAndGetRun.resolves(buildRun());
    await service.authorizeUpload('runner-token', 'workspace-1');
    sinon.assert.calledOnceWithExactly(authority.verifyRunTokenAndGetRun, 'runner-token');
    sinon.assert.notCalled(uploads.store);
    sinon.assert.notCalled(repository.addArtifact);
  });

  it('returns sanitized authentication and ownership failures before publication', async () => {
    authority.verifyRunTokenAndGetRun.rejects(new WorkspaceRunAuthenticationError('private token diagnostics'));
    await assert.rejects(service.authorizeUpload('invalid', 'workspace-1'), {
      statusCode: 401, code: 'workspace_run_unauthorized', message: 'Workspace Run authentication failed',
    });
    authority.verifyRunTokenAndGetRun.resolves(buildRun());
    await assert.rejects(service.authorizeUpload('valid', 'another-workspace'), { statusCode: 403, code: 'workspace_run_mismatch' });
    sinon.assert.notCalled(uploads.store);
    sinon.assert.notCalled(repository.addArtifact);
  });

  it('preserves infrastructure failures as unavailable rather than invalid credentials', async () => {
    authority.verifyRunTokenAndGetRun.rejects(new Error('private database details'));
    await assert.rejects(service.authorizeUpload('valid', 'workspace-1'), {
      statusCode: 503, code: 'workspace_run_authorization_unavailable',
      message: 'Workspace Run authorization is temporarily unavailable',
    });
  });

  it('revalidates authority at publication after a successful preflight', async () => {
    authority.verifyRunTokenAndGetRun.onFirstCall().resolves(buildRun());
    authority.verifyRunTokenAndGetRun.onSecondCall().rejects(new WorkspaceRunAuthenticationError('superseded generation'));
    await service.authorizeUpload('runner-token', 'workspace-1');
    await assert.rejects(service.publish(buildInput()), { statusCode: 401, code: 'workspace_run_unauthorized' });
    sinon.assert.calledTwice(authority.verifyRunTokenAndGetRun);
    sinon.assert.notCalled(uploads.store);
    sinon.assert.notCalled(repository.addArtifact);
  });

  it('stores validated files and appends canonical Workspace output', async () => {
    authority.verifyRunTokenAndGetRun.resolves(buildRun());
    uploads.store.resolves({
      id: 'media-1', userId: 'user-1', type: 'file', mimeType: 'application/json', fileName: 'Completed project',
      bucket: 'private', key: 'artifact.json', contentHash: 'a'.repeat(64), fileSize: 11,
      origin: 'workspace_artifact', status: 'ready', referenceState: 'pending_reference', uploadLeaseToken: null,
      uploadLeaseExpiresAt: null, uploadAttempts: 1, lastUploadError: null, createdAt: new Date(), updatedAt: new Date(),
    });
    repository.addArtifact.callsFake(async (_runId, _userId, artifact) => buildRun([artifact]));

    const artifact = await service.publish(buildInput());

    expect(artifact).to.include({ mediaId: 'media-1', path: 'artifacts/result.json', fileName: 'Completed project.json' });
    sinon.assert.calledOnceWithMatch(uploads.store, {
      userId: 'user-1',
      stagedFile: { path: stagedFilePath, size: 11 },
      origin: 'workspace_artifact',
      referenceState: 'pending_reference',
      displayFileName: 'Completed project.json',
    });
    sinon.assert.calledOnceWithMatch(repository.addArtifact, 'workspace-1', 'user-1', {
      mediaId: 'media-1', lastPublishedForRunId: 'native-run-1',
    });
  });

  it('gives identical bytes with distinct download names separate and repeatable storage locations', async () => {
    authority.verifyRunTokenAndGetRun.resolves(buildRun());
    uploads.store.callsFake(async () => { throw new Error('Stop after resolving upload location'); });
    const inputs = [buildInput(), buildInput({ displayName: 'Copy' }), buildInput()];
    for (const input of inputs) {
      await assert.rejects(service.publish(input), { code: 'workspace_artifact_storage_unavailable' });
    }
    const [original, copy, retry] = uploads.store.getCalls().map(call => call.args[0]);
    expect(copy.contentHash).to.equal(original.contentHash);
    expect(copy.path).not.to.equal(original.path);
    expect(retry.path).to.equal(original.path);
  });

  it('refreshes an existing artifact association before quota checks or storage on an idempotent retry', async () => {
    const existing = {
      mediaId: 'media-1', path: 'artifacts/result.json', fileName: 'result.json', mimeType: 'application/json',
      fileSize: 11, contentHash: 'a'.repeat(64), publishedAt: new Date(),
    };
    authority.verifyRunTokenAndGetRun.resolves(buildRun(Array.from({ length: 20 }, (_, index) => ({
      ...existing,
      mediaId: index === 0 ? existing.mediaId : `media-${index}`,
      path: index === 0 ? existing.path : `artifacts/file-${index}.json`,
    }))));
    repository.addArtifact.callsFake(async (_runId, _userId, artifact) => buildRun([artifact]));

    expect(await service.publish(buildInput())).to.deep.include(existing);
    sinon.assert.notCalled(uploads.store);
    sinon.assert.calledOnceWithMatch(repository.addArtifact, 'workspace-1', 'user-1', {
      ...existing, lastPublishedForRunId: 'native-run-1',
    });
  });

  it('maps a stale publication association to an ownership conflict without blaming blob storage', async () => {
    const existing = { mediaId: 'media-1', path: 'artifacts/result.json', fileName: 'result.json', mimeType: 'application/json',
      fileSize: 11, contentHash: 'a'.repeat(64), publishedAt: new Date(), lastPublishedForRunId: 'earlier-run' };
    authority.verifyRunTokenAndGetRun.resolves(buildRun([existing]));
    repository.addArtifact.rejects(new Error('Workspace artifact publication authority changed'));
    await assert.rejects(service.publish(buildInput()), {
      code: 'workspace_artifact_conflict', statusCode: 409, message: 'Workspace artifact publication authority changed',
    });
    sinon.assert.notCalled(uploads.store);
  });

  it('treats legacy outputs without artifacts as empty', async () => {
    authority.verifyRunTokenAndGetRun.resolves({
      ...buildRun(),
      outputs: {} as ReturnType<typeof buildRun>['outputs'],
    });
    uploads.store.resolves({
      id: 'media-1', userId: 'user-1', type: 'file', mimeType: 'application/json', fileName: 'Completed project',
      bucket: 'private', key: 'artifact.json', contentHash: 'a'.repeat(64), fileSize: 11,
      origin: 'workspace_artifact', status: 'ready', referenceState: 'pending_reference', uploadLeaseToken: null,
      uploadLeaseExpiresAt: null, uploadAttempts: 1, lastUploadError: null, createdAt: new Date(), updatedAt: new Date(),
    });
    repository.addArtifact.callsFake(async (_runId, _userId, artifact) => buildRun([artifact]));

    await service.publish(buildInput());

    sinon.assert.calledOnce(uploads.store);
    sinon.assert.calledOnce(repository.addArtifact);
  });

  it('fails closed before upload when durable object storage is disabled', async () => {
    authority.verifyRunTokenAndGetRun.resolves(buildRun());
    const config = {
      getBoolean: sinon.stub().withArgs('objectStorage.enabled').returns(false),
      getOptionalNumber: sinon.stub(),
    } as unknown as ConfigService;
    const disabledService = new WorkspaceArtifactAppServiceImpl(repository, authority, uploads, config);

    await assert.rejects(disabledService.publish(buildInput()), /storage is unavailable/);
    sinon.assert.notCalled(uploads.store);
    sinon.assert.notCalled(repository.addArtifact);
  });

  it('rejects traversal and Run mismatches before storage', async () => {
    authority.verifyRunTokenAndGetRun.resolves(buildRun());
    await assert.rejects(service.publish(buildInput({ artifactPath: '../secret.json' })), /relative to artifacts/);
    await assert.rejects(service.publish(buildInput({ assertedRunId: 'other-run' })), /authority does not match/);
    sinon.assert.notCalled(uploads.store);
  });

  function buildInput(overrides: Partial<PublishWorkspaceArtifactInput> = {}): PublishWorkspaceArtifactInput {
    return {
      runToken: 'run-token', assertedRunId: 'workspace-1', artifactPath: 'artifacts/result.json',
      displayName: 'Completed project', declaredMimeType: 'application/json', declaredLength: 11,
      declaredHash: 'a'.repeat(64), stagedFilePath, ...overrides,
    };
  }

  function buildRun(artifacts: WorkspaceArtifact[] = []) {
    return {
      id: 'workspace-1', userId: 'user-1', parentRunId: 'native-run-1', status: 'running' as const,
      runnerImage: 'runner:test', runnerProvider: 'docker' as const, createdAt: new Date(), outputs: { artifacts },
    };
  }
});
