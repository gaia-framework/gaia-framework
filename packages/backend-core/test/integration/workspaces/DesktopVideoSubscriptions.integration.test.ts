import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createClient } from 'redis';
import { HttpsDesktopVideoTransport } from '../../../src/modules/workspaces/infrastructure/runners/HttpsDesktopVideoTransport.js';
import { startAcceptanceRedis } from '../../acceptance/runs/AcceptanceRedis.js';

// This test deliberately interrupts the single Pub/Sub connection on its own disposable Redis server.
const suite = process.env.RUN_REDIS_ROUTING_INTEGRATION === '1' ? describe : describe.skip;
suite('shared desktop subscriptions across a Redis disconnect', function() {
  this.timeout(30_000);
  it('restores exact channels for active listeners and drops a revoked sibling across reconnection', async () => {
    const fixture = await startAcceptanceRedis();
    const client = createClient({ url: fixture.url });
    client.on('error', () => { });
    const running = new AbortController(), retired = new AbortController();
    try {
      await client.connect();
      const bus = new HttpsDesktopVideoTransport({
        getClient: () => client, connect: async () => { },
        disconnect: async () => { }, isConnected: () => client.isReady
      });
      const binding = { workspaceId: 'one', userId: 'owner', parentRunId: 'run', generation: 1 };
      const frames: string[] = [], other: string[] = [], ready: string[] = [];
      await Promise.all([
        bus.subscribe(binding, 'frame', value => frames.push(value), running.signal),
        bus.subscribe(binding, 'frame', value => other.push(value), retired.signal),
        bus.subscribe(binding, 'livekit-ready', value => ready.push(value), running.signal),
      ]);
      const clients = async () => String(await client.sendCommand(['CLIENT', 'LIST', 'TYPE', 'PUBSUB'])).trim().split('\n').filter(Boolean);
      const before = await clients();
      assert.equal(before.length, 1);
      const id = /^id=(\d+) /.exec(before[0])?.[1];
      assert.ok(id);
      assert.equal(await client.sendCommand(['CLIENT', 'KILL', 'ID', id]), 1);
      retired.abort();
      // Wait for the replacement socket and both exact subscriptions. No action or media is replayed.
      const until = Date.now() + 8000;
      let reconnected = false;
      while (Date.now() < until && !reconnected) {
        const nodes = await clients();
        reconnected = nodes.length === 1 && !nodes[0].startsWith('id=' + id + ' ') && / sub=2 /.test(nodes[0]);
        if (!reconnected) await delay(25);
      }
      assert.ok(reconnected, 'Redis did not restore both subscriptions');
      await bus.publish({ ...binding, generation: 2 }, 'frame', 'foreign generation');
      await bus.publish(binding, 'frame', 'fresh frame');
      await bus.publish(binding, 'livekit-ready', 'fresh grant');
      for (let attempt = 0; attempt < 120 && !ready.length; attempt++) await delay(25);
      assert.deepEqual(frames, ['fresh frame']);
      assert.deepEqual(ready, ['fresh grant']);
      assert.deepEqual(other, []);
      running.abort();
      for (let attempt = 0; attempt < 60 && (await clients()).length; attempt++) await delay(25);
      assert.deepEqual(await clients(), []);
    } finally {
      running.abort();
      retired.abort();
      if (client.isOpen) client.destroy();
      await fixture.stop();
    }
  });
});
