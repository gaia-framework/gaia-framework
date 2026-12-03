import { expect } from 'chai';
import { InMemoryUserSessionPresenceService } from './InMemoryUserSessionPresenceService.js';

describe('InMemoryUserSessionPresenceService', () => {
  const buildInput = () => ({
    userId: 'user-1',
    deviceId: 'device-1',
    sessionId: 'session-1',
    platform: 'web' as const,
    clientClass: 'web' as const,
    appState: 'foreground' as const,
    activeConversationId: 'conversation-1',
    visibilityState: 'visible' as const,
    hasFocus: true,
    lastInteractionAt: new Date('2026-04-18T22:30:00.000Z'),
    seq: 1,
  });

  it('stores and returns live snapshots for the user in memory', async () => {
    const service = new InMemoryUserSessionPresenceService();

    await service.recordSnapshot(buildInput());
    const snapshots = await service.listSnapshotsForUser('user-1');

    expect(snapshots).to.have.length(1);
    expect(snapshots[0]).to.deep.include({
      userId: 'user-1',
      deviceId: 'device-1',
      sessionId: 'session-1',
      clientClass: 'web',
      activeConversationId: 'conversation-1',
    });
  });

  it('rejects stale sequence updates for the same session', async () => {
    const service = new InMemoryUserSessionPresenceService();

    await service.recordSnapshot({
      ...buildInput(),
      seq: 5,
    });

    const result = await service.recordSnapshot({
      ...buildInput(),
      seq: 4,
    });

    expect(result.accepted).to.equal(false);
    expect(result.reason).to.equal('stale_sequence');
  });
});