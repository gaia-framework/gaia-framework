import { expect } from 'chai';
import sinon from 'sinon';
import { RedisUserSessionPresenceService } from './RedisUserSessionPresenceService.js';
import type { RedisClientManager } from '../../../../shared/cache/redis/RedisClientManager.js';
import type { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';

describe('RedisUserSessionPresenceService', () => {
  const buildRedisClient = () => ({
    eval: sinon.stub(),
    get: sinon.stub(),
    set: sinon.stub().resolves(),
    sAdd: sinon.stub().resolves(),
    expire: sinon.stub().resolves(),
    sMembers: sinon.stub().resolves([]),
    sRem: sinon.stub().resolves(),
    del: sinon.stub().resolves(),
  });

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
    seq: 2,
  });

  it('stores a fresh snapshot in redis', async () => {
    const redisClient = buildRedisClient();
    redisClient.eval.callsFake((_script, input) => Promise.resolve([
      1,
      input.arguments[1],
    ]));
    const redisClientManager = {
      getClient: sinon.stub().returns(redisClient),
    } as unknown as sinon.SinonStubbedInstance<RedisClientManager>;
    const loggerService = {
      warn: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const service = new RedisUserSessionPresenceService(redisClientManager, loggerService);

    const result = await service.recordSnapshot(buildInput());

    expect(result.accepted).to.equal(true);
    sinon.assert.calledOnce(redisClient.eval);
    const [, input] = redisClient.eval.firstCall.args;
    expect(input.keys).to.deep.equal([
      'presence:{user-1}:device-1:session-1',
      'presence:{user-1}:index',
    ]);
    expect(input.arguments).to.include.members(['2', '45', '120']);
    sinon.assert.notCalled(redisClient.set);
  });

  it('rejects stale sequence updates for the same session', async () => {
    const redisClient = buildRedisClient();
    const existing = JSON.stringify({
      ...buildInput(),
      lastInteractionAt: '2026-04-18T22:30:00.000Z',
      serverSeenAt: '2026-04-18T22:30:05.000Z',
      seq: 5,
    });
    redisClient.eval.resolves([0, existing]);

    const redisClientManager = {
      getClient: sinon.stub().returns(redisClient),
    } as unknown as sinon.SinonStubbedInstance<RedisClientManager>;
    const loggerService = {
      warn: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const service = new RedisUserSessionPresenceService(redisClientManager, loggerService);

    const result = await service.recordSnapshot({
      ...buildInput(),
      seq: 4,
    });

    expect(result.accepted).to.equal(false);
    expect(result.reason).to.equal('stale_sequence');
    expect(result.snapshot.seq).to.equal(5);
    sinon.assert.notCalled(redisClient.set);
  });

  it('uses the same user-scoped index when listing and removing a recorded session', async () => {
    const redisClient = buildRedisClient();
    const manager = { getClient: () => redisClient } as unknown as RedisClientManager;
    const logger = { warn: sinon.stub() } as unknown as LoggerService;
    const service = new RedisUserSessionPresenceService(manager, logger);
    const input = { ...buildInput(), userId: 'user{external-tag}' };

    redisClient.eval.callsFake((_script, options) => Promise.resolve([1, options.arguments[1]]));
    await service.recordSnapshot(input);
    const options = redisClient.eval.firstCall.args[1];
    const [snapshotKey, indexKey] = options.keys;

    expect(snapshotKey.match(/\{([^}]+)\}/)?.[1]).to.equal('user%7Bexternal-tag%7D');
    expect(indexKey.match(/\{([^}]+)\}/)?.[1]).to.equal('user%7Bexternal-tag%7D');
    redisClient.sMembers.withArgs(indexKey).resolves([snapshotKey, 'expired-snapshot']);
    redisClient.get.withArgs(snapshotKey).resolves(options.arguments[1]);
    redisClient.get.withArgs('expired-snapshot').resolves(null);

    const snapshots = await service.listSnapshotsForUser(input.userId);

    expect(snapshots.map(snapshot => snapshot.userId)).to.deep.equal([input.userId]);
    sinon.assert.calledWithExactly(redisClient.sRem, indexKey, ['expired-snapshot']);
    await service.removeSnapshot(input.userId, input.deviceId, input.sessionId);
    sinon.assert.calledWithExactly(redisClient.del, snapshotKey);
    sinon.assert.calledWithExactly(redisClient.sRem, indexKey, snapshotKey);
    sinon.assert.notCalled(logger.warn as sinon.SinonStub);
  });
});
