import { expect } from 'chai';
import sinon from 'sinon';
import { overlayLiveRunRecovery } from './OverlayLiveRunRecovery.js';
import { createBaseRunRecoveryProjection, foldRunRecoveryProjection, buildRunRecoverySnapshotFromProjection } from './RunRecoveryProjectionSupport.js';
import type { Run } from '../../models/runs/Run.js';
import type { RunEvent } from '../../models/runs/RunEvent.js';
import type { RunEventRepository } from '../../ports/repositories/runs/RunEventRepository.js';
import type { RunLiveEventBuffer } from './RunLiveEventBuffer.js';

describe('overlayLiveRunRecovery', () => {
  const run = { id: 'run', conversationId: 'chat', userId: 'owner', engineType: 'native',
    status: 'failed', createdAt: new Date(), updatedAt: new Date() } as Run;
  const event = (sequence: number, type: RunEvent['type'], payload: Record<string, unknown>): RunEvent =>
    ({ id: `event-${sequence}`, runId: run.id, sequence, type, payload, createdAt: new Date() });
  const snapshot = (events: RunEvent[]) => buildRunRecoverySnapshotFromProjection(
    events.reduce((projection, item) => foldRunRecoveryProjection(projection, run, item), createBaseRunRecoveryProjection(run)));
  const ports = (durable: RunEvent[], live: RunEvent[]) => ({
    repository: { list: sinon.stub().resolves(durable) } as unknown as RunEventRepository,
    buffer: { list: sinon.stub().resolves(live) } as unknown as RunLiveEventBuffer,
  });

  it('recovers an older unpersisted delta before a durable terminal cursor in order', async () => {
    const before = event(1, 'message.delta', { delta: 'Before ' });
    const gap = event(2, 'message.delta', { delta: 'middle ' });
    const after = event(3, 'message.delta', { delta: 'after' });
    const terminal = event(4, 'run.failed', { code: 'provider_timeout' });
    const durable = [before, after, terminal];
    const { repository, buffer } = ports(durable, [gap, before]);
    const result = await overlayLiveRunRecovery(run, snapshot(durable), repository, buffer);

    expect(result.latestSequence).to.equal(4);
    expect(result.status).to.equal('failed');
    expect(result.partialMessage?.contentItems).to.deep.equal([
      { type: 'text', contentItemId: 'gaia_text_1', text: 'Before middle after' },
    ]);
  });

  it('does not duplicate already persisted deltas while acknowledgement is pending', async () => {
    const delta = event(1, 'message.delta', { delta: 'Once' });
    const durable = [delta, event(2, 'run.failed', {})];
    const previous = snapshot(durable);
    const { repository, buffer } = ports(durable, [delta]);

    expect(await overlayLiveRunRecovery(run, previous, repository, buffer)).to.equal(previous);
  });

  it('keeps durable output available when the optional live cache fails', async () => {
    const previous = snapshot([event(1, 'message.delta', { delta: 'Durable' })]);
    const { repository } = ports([], []);
    const buffer = { list: sinon.stub().rejects(new Error('fixture unavailable')) } as unknown as RunLiveEventBuffer;

    expect(await overlayLiveRunRecovery(run, previous, repository, buffer)).to.equal(previous);
  });

  for (const latestSequence of [0, 1]) {
    it(`does not move an active recovery cursor past a live gap after ${latestSequence}`, async () => {
      const activeRun = { ...run, status: 'running' as const };
      const durable = latestSequence === 1 ? [event(1, 'message.delta', { delta: 'First' })] : [];
      const previous = { ...snapshot(durable), status: 'running' as const };
      const { repository, buffer } = ports(durable, [event(latestSequence + 2, 'message.delta', { delta: 'Too late' })]);
      const result = await overlayLiveRunRecovery(activeRun, previous, repository, buffer);

      expect(result.latestSequence).to.equal(latestSequence);
      expect(result.partialMessage).to.deep.equal(previous.partialMessage);
    });
  }

  it('fills an active gap from the live lane before folding later durable and live events', async () => {
    const activeRun = { ...run, status: 'running' as const };
    const first = event(1, 'message.delta', { delta: 'First ' });
    const durable = [first, event(3, 'message.delta', { delta: 'third ' })];
    const { repository, buffer } = ports(durable, [event(2, 'message.delta', { delta: 'second ' }),
    event(4, 'message.delta', { delta: 'fourth' })]);
    const previous = { ...snapshot([first]), status: 'running' as const };
    const result = await overlayLiveRunRecovery(activeRun, previous, repository, buffer);

    expect(result.latestSequence).to.equal(4);
    expect(result.partialMessage?.contentItems).to.deep.equal([
      { type: 'text', contentItemId: 'gaia_text_1', text: 'First second third fourth' },
    ]);
  });

  it('preserves terminal partial output when pruned history cannot rebuild an older cache entry', async () => {
    const previous = snapshot([event(1, 'message.delta', { delta: 'Retained partial' }), event(4, 'run.failed', {})]);
    const { repository, buffer } = ports([event(4, 'run.failed', {})], [event(2, 'message.delta', { delta: 'Fragment' })]);

    expect(await overlayLiveRunRecovery(run, previous, repository, buffer)).to.equal(previous);
  });

  it('preserves later authoritative completed media instead of appending an older delta after it', async () => {
    const completed = event(3, 'message.completed', { message: { id: 'message', content: [
      { type: 'text', text: 'Final' }, { type: 'image', mediaId: 'saved' },
    ] } });
    const durable = [completed, event(4, 'run.failed', {})];
    const { repository, buffer } = ports(durable, [event(2, 'message.delta', { delta: 'Old' })]);
    const result = await overlayLiveRunRecovery(run, snapshot(durable), repository, buffer);

    expect(result.partialMessage?.contentItems).to.deep.equal(snapshot(durable).partialMessage?.contentItems);
    expect(JSON.stringify(result.partialMessage)).to.include('saved').and.not.include('Old');
  });
});
