import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createClient } from 'redis';
import sinon from 'sinon';
import { RedisUserSessionPresenceService } from '../../../src/infrastructure/websockets/services/presence/RedisUserSessionPresenceService.js';
import { WinstonLoggerService } from '../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import type { RedisClientManager } from '../../../src/shared/cache/redis/RedisClientManager.js';

// Supply a disposable cluster node owning all slots, never a production Redis URL.
const url = process.env.GAIA_TEST_REDIS_CLUSTER_URL;
const describeCluster = url ? describe : describe.skip;

describeCluster('Presence updates on actual Redis Cluster', function () {
  this.timeout(15_000);

  it('atomically stores and rejects stale snapshots, isolates users, and removes sessions', async () => {
    const client = createClient({ url, socket: { reconnectStrategy: false } });
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const manager: RedisClientManager = {
      getClient: () => client,
      connect: async () => { await client.connect(); },
      disconnect: async () => { await client.quit(); },
      isConnected: () => client.isReady,
    };
    const service = new RedisUserSessionPresenceService(manager, logger);
    const userId = `presence-test-${randomUUID()}`;
    const input = {
      userId, deviceId: 'device', sessionId: 'session', seq: 5,
      platform: 'web' as const, clientClass: 'web' as const,
      appState: 'foreground' as const, activeConversationId: null,
      visibilityState: 'visible' as const, hasFocus: true, lastInteractionAt: null,
    };

    await client.connect();

    try {
      // Prove this fixture enforces cluster slot rules, not standalone Redis behavior.
      await assert.rejects(client.eval('return 1', { keys: ['{first}:presence', '{second}:index'] }), /CROSSSLOT/);
      assert.equal((await service.recordSnapshot(input)).accepted, true);
      const stale = await service.recordSnapshot({ ...input, seq: 4 });

      assert.equal(stale.accepted, false);
      assert.equal(stale.reason, 'stale_sequence');
      assert.equal(stale.snapshot.seq, 5);
      assert.equal((await service.listSnapshotsForUser(userId))[0]?.seq, 5);
      assert.deepEqual(await service.listSnapshotsForUser(`${userId}-other`), []);
      await service.removeSnapshot(userId, input.deviceId, input.sessionId);
      assert.deepEqual(await service.listSnapshotsForUser(userId), []);
      sinon.assert.notCalled(logger.warn);
    } finally {
      await service.removeSnapshot(userId, input.deviceId, input.sessionId);
      await client.del(`presence:{${encodeURIComponent(userId)}}:index`);
      await client.quit();
    }
  });
});
