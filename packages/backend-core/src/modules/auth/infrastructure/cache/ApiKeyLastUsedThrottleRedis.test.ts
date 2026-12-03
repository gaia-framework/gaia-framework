import { expect } from 'chai';
import sinon from 'sinon';
import { ApiKeyLastUsedThrottleRedis } from './ApiKeyLastUsedThrottleRedis.js';
import { RedisClientManager } from '../../../../shared/cache/redis/RedisClientManager.js';
import { RedisClientManagerImpl } from '../../../../infrastructure/cache/RedisClientManagerImpl.js';

describe('ApiKeyLastUsedThrottleRedis', () => {
  let redisClientManager: sinon.SinonStubbedInstance<RedisClientManager>;
  let redisMock: { get: sinon.SinonStub; set: sinon.SinonStub };
  let cache: ApiKeyLastUsedThrottleRedis;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    redisClientManager = sandbox.createStubInstance<RedisClientManager>(RedisClientManagerImpl);
    redisMock = {
      get: sandbox.stub(),
      set: sandbox.stub().resolves('OK'),
    };
    redisClientManager.getClient.returns(redisMock as any);
    cache = new ApiKeyLastUsedThrottleRedis(redisClientManager);
  });

  afterEach(() => {
    sandbox.restore();
  });

  it('checks redis for a recent update marker', async () => {
    redisMock.get.resolves('1');

    expect(await cache.wasRecentlyUpdated('key-1')).to.equal(true);
    sinon.assert.calledOnceWithExactly(redisMock.get, 'apikey:lastused:key-1');
  });

  it('writes the recent update marker with ttl', async () => {
    await cache.markUpdated('key-1', 60);

    sinon.assert.calledOnceWithExactly(redisMock.set, 'apikey:lastused:key-1', '1', { EX: 60 });
  });
});