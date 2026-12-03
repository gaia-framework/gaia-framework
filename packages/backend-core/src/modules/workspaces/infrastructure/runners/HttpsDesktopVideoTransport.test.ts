import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import type { RedisClientManager } from '../../../../shared/cache/redis/RedisClientManager.js';
import { HttpsDesktopVideoTransport } from './HttpsDesktopVideoTransport.js';

type Listener = (message: string) => void;
const binding = { workspaceId: 'workspace', userId: 'owner', parentRunId: 'run', generation: 1 };
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function redisFixture() {
  const listeners = new Map<string, Set<Listener>>();
  let opened = 0, closed = 0, removed = 0;
  const subscriber = {
    isOpen: true, on() { }, connect: async () => { },
    async subscribe(channel: string, listener: Listener) {
      const callbacks = listeners.get(channel) ?? new Set();
      callbacks.add(listener);
      listeners.set(channel, callbacks);
    },
    async unsubscribe(channel: string, listener: Listener) {
      removed++;
      const active = listeners.get(channel);
      active?.delete(listener);
      if (!active?.size) listeners.delete(channel);
    },
    destroy() {
      closed++;
      listeners.clear();
    },
  };
  const source = {
    isReady: true, duplicate: () => {
      opened++;
      return subscriber;
    },
    async publish(channel: string, value: string) { for (const callback of listeners.get(channel) ?? []) callback(value); }
  };
  const bus = new HttpsDesktopVideoTransport({ getClient: () => source } as unknown as RedisClientManager);

  return { subscriber, bus, listeners, counts: () => ({ opened, closed, removed }) };
}

describe('desktop Redis subscriptions', () => {
  it('reserves viewing capacity after 256 fully capable idle runners and uses one subscriber', async () => {
    const { bus, counts } = redisFixture();
    const lifetimes = Array.from({ length: 256 }, () => new AbortController());
    const view = new AbortController(), frames: string[] = [];
    try {
      await Promise.all(lifetimes.flatMap((life, id) => ([12, 30, 60] as const).flatMap(frameRate =>
        [false, true].map(localCursor => bus.subscribe({ ...binding, workspaceId: String(id), frameRate, localCursor },
          id % 2 ? 'livekit-demand' : 'demand', () => { }, life.signal)))));
      await assert.rejects(bus.subscribe(binding, 'demand', () => { }, view.signal), /capacity/);
      await bus.subscribe(binding, 'frame', value => frames.push(value), view.signal);
      await bus.publish({ ...binding, userId: 'another' }, 'frame', 'other');
      await bus.publish({ ...binding, generation: 2 }, 'frame', 'stale');
      await bus.publish(binding, 'frame', 'authorized');
      assert.deepEqual(frames, ['authorized']);
      assert.equal(counts().opened, 1);
    } finally {
      for (const life of lifetimes) life.abort();
      view.abort();
    }
    assert.equal(counts().closed, 1);
  });

  it('drops revoked and in-flight callbacks without unsubscribing another viewer on the same channel', async () => {
    const { bus, subscriber, counts } = redisFixture();
    const a = new AbortController(), b = new AbortController();
    const aFrames: string[] = [], bFrames: string[] = [];
    const pending = deferred();
    subscriber.connect = () => pending.promise;
    const first = bus.subscribe(binding, 'frame', value => aFrames.push(value), a.signal);
    const other = bus.subscribe(binding, 'frame', value => bFrames.push(value), b.signal);
    a.abort();
    await assert.rejects(first);
    pending.resolve();
    await other;
    const active = new AbortController();
    await bus.subscribe(binding, 'frame', value => aFrames.push(value), active.signal);
    await bus.publish(binding, 'frame', 'both');
    active.abort();
    await bus.publish(binding, 'frame', 'kept');
    await tick();
    assert.deepEqual(aFrames, ['both']);
    assert.deepEqual(bFrames, ['both', 'kept']);
    assert.deepEqual(counts(), { opened: 1, closed: 0, removed: 1 });
    b.abort();
    assert.equal(counts().closed, 1);
  });

  it('handles a new listener arriving while the last unsubscribe for its channel is pending', async () => {
    const { bus, subscriber } = redisFixture();
    const keeper = new AbortController(), old = new AbortController(), next = new AbortController();
    const removing = deferred(), release = deferred();
    const close = subscriber.unsubscribe.bind(subscriber);
    subscriber.unsubscribe = async (...args) => {
      removing.resolve();
      await release.promise;
      await close(...args);
    };
    const frames: string[] = [];
    await bus.subscribe(binding, 'demand', () => { }, keeper.signal);
    await bus.subscribe(binding, 'frame', () => { throw Error('revoked callback'); }, old.signal);
    old.abort();
    await removing.promise;
    const joining = bus.subscribe(binding, 'frame', value => frames.push(value), next.signal);
    await bus.publish(binding, 'frame', 'during removal');
    release.resolve();
    await joining;
    await bus.publish(binding, 'frame', 'after registration');
    assert.deepEqual(frames, ['after registration']);
    keeper.abort();
    next.abort();
  });

  it('releases a failed initial registration so the next view can establish a fresh subscriber', async () => {
    const { bus, subscriber, counts } = redisFixture();
    subscriber.connect = async () => { throw Error('unavailable'); };
    await assert.rejects(bus.subscribe(binding, 'livekit-ready', () => { }, new AbortController().signal), /unavailable/);
    subscriber.connect = async () => { };
    const owner = new AbortController(), frames: string[] = [];
    await bus.subscribe(binding, 'livekit-ready', value => frames.push(value), owner.signal);
    await bus.publish(binding, 'livekit-ready', 'new');
    owner.abort();
    assert.deepEqual(frames, ['new']);
    assert.equal(counts().opened, 2);
  });
});
