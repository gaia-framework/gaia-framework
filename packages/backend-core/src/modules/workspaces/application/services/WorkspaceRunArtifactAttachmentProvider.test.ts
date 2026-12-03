import assert from 'node:assert/strict';
import sinon from 'sinon';
import { WorkspaceRunArtifactAttachmentProvider } from './WorkspaceRunArtifactAttachmentProvider.js';
import type { WorkspaceArtifact } from '../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type { WorkspaceRunRepository } from '../../domain/ports/repositories/WorkspaceRunRepository.js';

describe('Workspace Run artifact attachments', () => {
  const artifact = (mediaId: string, lastPublishedForRunId?: string) => ({ mediaId, lastPublishedForRunId } as WorkspaceArtifact);
  function setup(artifacts: WorkspaceArtifact[], durable = true) {
    const runs = { findByParentRunId: sinon.stub().resolves([{ durable, outputs: { artifacts } }]) };
    return { runs, provider: new WorkspaceRunArtifactAttachmentProvider(runs as unknown as WorkspaceRunRepository) };
  }

  it('attaches only the later Run publication and preserves the retained artifact catalog', async () => {
    const catalog = [artifact('first-report', 'first-run'), artifact('later-report', 'later-run')];
    const before = structuredClone(catalog);
    const { provider, runs } = setup(catalog);
    assert.deepEqual(await provider.getPublishedAttachments('later-run', 'owner'), [{ type: 'file', mediaId: 'later-report' }]);
    sinon.assert.calledOnceWithExactly(runs.findByParentRunId, 'later-run', 'owner');
    assert.deepEqual(catalog, before);
  });

  it('includes explicit re-publication of older bytes and deduplicates catalog entries', async () => {
    const { provider } = setup([artifact('first-report', 'later-run'), artifact('first-report', 'later-run')]);
    assert.deepEqual(await provider.getPublishedAttachments('later-run', 'owner'), [{ type: 'file', mediaId: 'first-report' }]);
  });

  it('requires explicit publication for unattributed durable artifacts', async () => {
    const { provider } = setup([artifact('legacy-report'), artifact('earlier-report', 'first-run')]);
    assert.deepEqual(await provider.getPublishedAttachments('later-run', 'owner'), []);
  });

  it('preserves legacy non-durable unattributed publication without including another Run association', async () => {
    const { provider } = setup([artifact('legacy-report'), artifact('earlier-report', 'first-run')], false);
    assert.deepEqual(await provider.getPublishedAttachments('later-run', 'owner'), [{ type: 'file', mediaId: 'legacy-report' }]);
  });

  it('does not expose publications without an owned attached workspace', async () => {
    const { provider, runs } = setup([artifact('report', 'later-run')]);
    runs.findByParentRunId.resolves([]);
    assert.deepEqual(await provider.getPublishedAttachments('later-run', 'other-owner'), []);
  });
});