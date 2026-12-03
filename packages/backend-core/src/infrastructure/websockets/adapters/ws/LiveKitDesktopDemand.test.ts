import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type WebSocket from 'ws';
import sinon from 'sinon';
import { LiveKitDesktopDemand } from './LiveKitDesktopDemand.js';
import { HttpsDesktopVideoTransport } from '../../../../modules/workspaces/infrastructure/runners/HttpsDesktopVideoTransport.js';

describe('LiveKit guest media demand', () => {
  it('forwards only on the matched connection and cancels a concurrent authorization when the view closes', async () => {
    const bus = new HttpsDesktopVideoTransport(), socket = Object.assign(new EventEmitter(), { send: sinon.spy() });
    const binding = { workspaceId: 'one', userId: 'owner', parentRunId: 'run', generation: 3, frameRate: 30 as const };
    let resume!: () => void;
    const checking = sinon.stub().callsFake(() => new Promise<void>(resolve => { resume = resolve; }));
    const sessionId = randomUUID();
    const raw = JSON.stringify({ type: 'demand', sessionId, subscriberIdentity: randomUUID(),
      expiresAt: Date.now() + 2500, url: 'wss://media.example', publisherToken: 'only-for-the-guest' });
    const runner = new LiveKitDesktopDemand(bus, binding, socket as unknown as WebSocket, 'connection', checking, () => {});
    await runner.listen();
    await bus.publish({ ...binding, userId: 'other' }, 'livekit-demand', raw);
    sinon.assert.notCalled(checking);
    await bus.publish(binding, 'livekit-demand', raw);
    await bus.publish(binding, 'livekit-demand', JSON.stringify({ type: 'stop', sessionId }));
    resume();
    await new Promise(resolve => setImmediate(resolve));
    sinon.assert.calledOnce(socket.send);
    assert.equal(JSON.parse(socket.send.firstCall.args[0]).type, 'workspace.video.livekit.stop');
    await bus.publish(binding, 'livekit-demand', raw);
    resume();
    await new Promise(resolve => setImmediate(resolve));
    const sent = JSON.parse(socket.send.secondCall.args[0]);
    assert.equal(sent.type, 'workspace.video.livekit.demand');
    assert.equal(sent.connectionId, 'connection');
    assert.equal(sent.workspaceId, binding.workspaceId);
    assert.equal(sent.frameRate, 30);
    socket.emit('close');
    await bus.publish(binding, 'livekit-demand', raw);
    sinon.assert.calledTwice(socket.send);
  });
});
