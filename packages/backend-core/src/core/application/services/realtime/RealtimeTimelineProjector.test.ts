import { expect } from 'chai';
import { RealtimeTimelineProjector } from './RealtimeTimelineProjector.js';
import { compareRealtimeTimelineMetadata, RealtimeTimelineMetadata } from '../../../domain/models/realtime/RealtimeTimelineMetadata.js';

describe('RealtimeTimelineProjector', () => {
  it('sorts timeline metadata by received sequence', () => {
    const sorted = [
      buildMetadata({ itemId: 'item-3', receivedSequence: 3 }),
      buildMetadata({ itemId: 'item-1', receivedSequence: 1 }),
      buildMetadata({ itemId: 'item-2', receivedSequence: 2 }),
    ].sort(compareRealtimeTimelineMetadata);

    expect(sorted.map(item => item.itemId)).to.deep.equal(['item-1', 'item-2', 'item-3']);
  });

  it('uses provider item identity when available', () => {
    const projector = new RealtimeTimelineProjector();

    const first = projector.getAssistantItem({ connectionId: 'connection-1', providerItemId: 'provider-item-1' });
    const second = projector.getAssistantItem({ connectionId: 'connection-1', providerItemId: 'provider-item-1' });

    expect(first.itemId).to.equal(second.itemId);
    expect(first.itemId).to.equal('rt:item:provider-item-1');
    expect(first.providerItemId).to.equal('provider-item-1');
    expect(second.receivedSequence).to.be.greaterThan(first.receivedSequence);
  });

  it('creates separate realtime items for distinct provider item ids', () => {
    const projector = new RealtimeTimelineProjector();

    const first = projector.getUserItem({ connectionId: 'connection-1', providerItemId: 'provider-user-1' });
    const second = projector.getUserItem({ connectionId: 'connection-1', providerItemId: 'provider-user-2', providerPreviousItemId: 'provider-user-1' });

    expect(first.sessionId).to.match(/^rt:session:/);
    expect(first.contentItemId).to.match(/^rt:content:/);
    expect(first.turnId).to.match(/^rt:turn:[0-9a-f]{32}$/);
    expect(first.turnUserItemId).to.equal(first.itemId);
    expect(second.itemId).to.not.equal(first.itemId);
    expect(second.previousItemId).to.equal(first.itemId);
    expect(second.turnId).to.match(/^rt:turn:[0-9a-f]{32}$/);
    expect(second.turnUserItemId).to.equal(second.itemId);
    expect(second.receivedSequence).to.be.greaterThan(first.receivedSequence);
  });

  it('preserves previous item links when an existing provider item is projected again', () => {
    const projector = new RealtimeTimelineProjector();

    const user = projector.getUserItem({ connectionId: 'connection-1', providerItemId: 'provider-user-1' });
    const assistantAdded = projector.getAssistantItem({
      connectionId: 'connection-1',
      providerItemId: 'provider-assistant-1',
      providerPreviousItemId: user.providerItemId,
    });
    const assistantDelta = projector.getAssistantItem({
      connectionId: 'connection-1',
      providerItemId: 'provider-assistant-1',
      contentItemId: 'content-assistant-1',
    });

    expect(assistantAdded.previousItemId).to.equal(user.itemId);
    expect(assistantDelta.previousItemId).to.equal(user.itemId);
    expect(assistantDelta.providerPreviousItemId).to.equal(user.providerItemId);
    expect(assistantDelta.turnId).to.equal(user.turnId);
    expect(assistantDelta.turnUserItemId).to.equal(user.itemId);
    expect(assistantDelta.contentItemId).to.equal('content-assistant-1');
  });

  it('marks all active items interrupted for a connection', () => {
    const projector = new RealtimeTimelineProjector();
    const context = { connectionId: 'connection-1', providerItemId: 'provider-assistant-1' };

    projector.getUserItem({ connectionId: 'connection-1', providerItemId: 'provider-user-1' });
    projector.getAssistantItem(context);
    const interrupted = projector.markInterrupted({ connectionId: 'connection-1' });

    expect(interrupted?.status).to.equal('interrupted');
  });
});

const buildMetadata = (overrides: Partial<RealtimeTimelineMetadata> = {}): RealtimeTimelineMetadata => ({
  sessionId: 'session-1',
  itemId: 'item-1',
  providerItemId: 'provider-item-1',
  role: 'assistant',
  kind: 'message',
  status: 'in_progress',
  receivedSequence: 1,
  ...overrides,
});
