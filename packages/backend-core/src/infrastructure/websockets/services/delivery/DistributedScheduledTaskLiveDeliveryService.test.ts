import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import sinon from 'sinon';
import { createConfigService } from '../../../../config/config.js';
import type { RedisConnection } from '../../../../shared/cache/redis/RedisClientManager.js';
import { RedisClientManagerImpl } from '../../../cache/RedisClientManagerImpl.js';
import { DistributedScheduledTaskLiveDeliveryService } from './DistributedScheduledTaskLiveDeliveryService.js';

describe('Distributed scheduled delivery connection errors', () => {
  afterEach(() => sinon.restore());

  it('observes reply subscriber errors and still accepts a recovered delivery receipt', async () => {
    const reader = new EventEmitter();
    let acceptReply!: (message: string) => void;
    const quit = sinon.spy(async () => {});
    const subscriber = Object.assign(reader, {
      isOpen: true,
      async connect() {},
      async subscribe(_channel: string, callback: (message: string) => void) { acceptReply = callback; },
      quit,
    });
    const warn = sinon.spy();
    const redis = sinon.createStubInstance(RedisClientManagerImpl);
    redis.isConnected.returns(true);
    redis.getClient.returns({
      duplicate: () => subscriber,
      async zRemRangeByScore() {},
      async zRangeByScore() { return ['api']; },
      async publish(_channel: string, serialized: string) {
        assert.doesNotThrow(() => reader.emit('error', new Error('private connection details')));
        const envelope = JSON.parse(serialized) as { id: string };
        acceptReply(JSON.stringify({ id: envelope.id, instanceId: 'api', result: { delivered: true } }));
      },
    } as unknown as RedisConnection);
    const service = new DistributedScheduledTaskLiveDeliveryService(redis,
      { info() {}, debug() {}, warn, error() {} }, { async deliver() { return { delivered: false }; } },
      { deploymentMode: 'distributed', processRole: 'worker', instanceId: 'worker', distributed: true,
        hostsApi: false, hostsWorkers: true }, createConfigService({ nodeEnv: 'test' }));
    const result = await service.deliver({
      deliveryAttemptId: 'attempt', deliveryAttemptNumber: 1, taskDefinitionId: 'task', userId: 'owner',
      conversationId: 'conversation', preferredChannels: ['websocket'],
      message: { id: 'message', role: 'assistant', content: [{ type: 'text', text: 'Hello' }], timestamp: new Date() },
    });
    assert.deepEqual(result, { delivered: true });
    assert.equal(warn.callCount, 1);
    assert(!JSON.stringify(warn.firstCall.args).includes('private connection details'));
    assert.equal(quit.callCount, 1);
  });
});
