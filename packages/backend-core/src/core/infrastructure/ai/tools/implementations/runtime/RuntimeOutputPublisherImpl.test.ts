import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import type { MediaUploadService } from '../../../../../application/services/media/MediaUploadService.js';
import { RuntimeExecutionError } from '../../../../../domain/models/runtime/RuntimeExecution.js';
import { RuntimeOutputPublisherImpl } from './RuntimeOutputPublisherImpl.js';

describe('RuntimeOutputPublisherImpl', () => {
  const sandbox = sinon.createSandbox();
  let root: string;

  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'runtime-output-test-')); });
  afterEach(async () => { sandbox.restore(); await rm(root, { recursive: true, force: true }); });

  it('publishes safe nested files through staged durable media uploads', async () => {
    await mkdir(join(root, 'reports'));
    await writeFile(join(root, 'reports', 'result.txt'), 'safe result');
    const store = sandbox.stub().resolves({
      id: 'media-1', type: 'document', mimeType: 'text/plain', fileName: 'result.txt', fileSize: 11,
    });
    const publisher = new RuntimeOutputPublisherImpl({ store } as unknown as MediaUploadService, config({ storage: true }));
    const result = await publisher.publish({ outputDirectory: root, userId: 'user-1', runId: 'run-1' });
    expect(result).to.deep.equal([{ type: 'document', mediaId: 'media-1', fileName: 'result.txt', mimeType: 'text/plain', fileSize: 11 }]);
    expect(store.calledOnce).to.equal(true);
    expect(store.calledWithMatch({
      userId: 'user-1', origin: 'tool_output', referenceState: 'pending_reference',
      listedAt: sinon.match.date, stagedFile: sinon.match({ size: 11 }), metadata: { runtimePath: 'reports/result.txt' },
    })).to.equal(true);
  });

  it('fails closed when files exist and object storage is disabled', async () => {
    await writeFile(join(root, 'result.txt'), 'safe result');
    const publisher = new RuntimeOutputPublisherImpl({ store: sandbox.stub() } as unknown as MediaUploadService, config({ storage: false }));
    await expect(publisher.publish({ outputDirectory: root, userId: 'u', runId: 'r' }))
      .to.be.rejectedWith(RuntimeExecutionError).then(error => expect(error.code).to.equal('content_storage_unavailable'));
  });

  it('enforces file and aggregate quotas before upload', async () => {
    await writeFile(join(root, 'large.txt'), '12345');
    const store = sandbox.stub();
    const publisher = new RuntimeOutputPublisherImpl({ store } as unknown as MediaUploadService, config({ storage: true, maxFileBytes: 4 }));
    await expect(publisher.publish({ outputDirectory: root, userId: 'u', runId: 'r' })).to.be.rejectedWith('per-file limit');
    expect(store.called).to.equal(false);
  });

  function config(options: { storage: boolean; maxFileBytes?: number }): sinon.SinonStubbedInstance<ConfigService> {
    const value = sandbox.createStubInstance(ConfigService);
    value.getBoolean.withArgs('objectStorage.enabled').returns(options.storage);
    value.getNumber.callsFake(configPath => {
      const key = typeof configPath === 'string' ? configPath : configPath.join('.');

      return ({
        'runtimeExecutor.outputs.maxFiles': 20,
        'runtimeExecutor.outputs.maxFileBytes': options.maxFileBytes ?? 1_000,
        'runtimeExecutor.outputs.maxTotalBytes': 2_000,
      })[key] ?? 0;
    });
    return value;
  }
});
