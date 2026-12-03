import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { GuiReady } from '../../protocol/GuiDeliveryFrames.js';
import { LiveKitDesktopPublishers } from './LiveKitDesktopPublishers.js';

function fixture() {
  const time = Date.now();
  const ready: GuiReady = {
    type: 'workspace.gui.ready', version: 1, nonce: 'nonce', workspaceId: randomUUID(),
    parentRunId: randomUUID(), userId: randomUUID(), connectionId: randomUUID(), generation: 7,
    expiresAt: new Date(time + 60_000).toISOString()
  };
  const demand = {
    type: 'workspace.video.livekit.demand', connectionId: ready.connectionId, workspaceId: ready.workspaceId,
    generation: ready.generation, sessionId: randomUUID(), subscriberIdentity: randomUUID(), publisherToken: 'scoped-grant',
    url: 'wss://media.example', frameRate: 30, localCursor: true, expiresAt: time + 1000
  };
  const events: string[] = [];
  const manager = new LiveKitDesktopPublishers((grant, expiry) => {
    events.push('start ' + grant.sessionId + ' ' + expiry);
    return { renew: deadline => { events.push('renew ' + deadline); }, stop: () => { events.push('stop'); } };
  }, () => time);
  const send = (frame: unknown) => manager.receive(frame, ready, time + 50_000);

  return { time, manager, demand, send, events };
}

test('only the original private socket receipt can start and renew the immutable room', () => {
  const { manager, demand, time, send, events } = fixture();
  for (const patch of [{ workspaceId: randomUUID() }, { generation: 8 }, { connectionId: randomUUID() }, { url: 'ws://media.example' },
  { url: 'wss://other@media.example' }, { url: 'wss://media.example/?token=none' }, { expiresAt: time }, { localCursor: 1 },
  { frameRate: 120 }, { subscriberIdentity: 'invalid' }, { sessionId: 'invalid' }, { publisherToken: '' }]) send({ ...demand, ...patch });
  assert.equal(send({ type: 'workspace.video.demand' }), false);
  assert.equal(events.length, 0);
  send(demand);
  send(demand);
  send({ ...demand, expiresAt: time + 99_000 });
  assert.deepEqual(events, ['start ' + demand.sessionId + ' ' + demand.expiresAt, 'renew ' + (time + 3000)]);
  send({ ...demand, subscriberIdentity: randomUUID() });
  send(demand);
  assert.equal(events.at(-1), 'stop');
  assert.equal(events.length, 3);
  manager.seal();
});

test('caps rooms, ignores stale stop, prevents reordered demand after stop, and seals all on disconnect', () => {
  const { manager, demand, send, events } = fixture();
  const stop = { ...demand, type: 'workspace.video.livekit.stop' };
  send(stop);
  send(demand);
  assert.equal(events.length, 0);
  const sessions = Array.from({ length: 5 }, () => ({ ...demand, sessionId: randomUUID() }));
  for (const s of sessions) send(s);
  assert.equal(events.length, 4);
  send({ ...stop, sessionId: sessions[0].sessionId, generation: 0 });
  assert.equal(events.length, 4);
  manager.seal();
  send(sessions[4]);
  manager.seal();
  assert.deepEqual(events.slice(4), ['stop', 'stop', 'stop', 'stop']);
});

test('silence stops a live helper at the bounded lease', async () => {
  const { demand, manager, events, send, time } = fixture();
  send({ ...demand, expiresAt: time + 10 });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(events.at(-1), 'stop');
  manager.seal();
});
