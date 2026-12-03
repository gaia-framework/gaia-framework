import { expect } from 'chai';
import sinon from 'sinon';
import { ApiKeyLastUsedThrottleInMemory } from './ApiKeyLastUsedThrottleInMemory.js';

describe('ApiKeyLastUsedThrottleInMemory', () => {
  let clock: sinon.SinonFakeTimers;
  let cache: ApiKeyLastUsedThrottleInMemory;

  beforeEach(() => {
    clock = sinon.useFakeTimers(new Date('2026-01-01T00:00:00.000Z'));
    cache = new ApiKeyLastUsedThrottleInMemory();
  });

  afterEach(() => {
    clock.restore();
  });

  it('returns false when no throttle marker exists', async () => {
    expect(await cache.wasRecentlyUpdated('key-1')).to.equal(false);
  });

  it('returns true until the ttl expires', async () => {
    await cache.markUpdated('key-1', 60);

    expect(await cache.wasRecentlyUpdated('key-1')).to.equal(true);

    clock.tick(60001);

    expect(await cache.wasRecentlyUpdated('key-1')).to.equal(false);
  });
});