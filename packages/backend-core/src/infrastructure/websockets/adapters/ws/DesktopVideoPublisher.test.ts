import { expect } from 'chai';
import sinon from 'sinon';
import WebSocket from 'ws';
import { setImmediate } from 'node:timers/promises';
import type { DesktopVideoTransport } from '../../../../shared/application/services/workspaces/desktop/DesktopVideoTransport.js';
import { DesktopVideoPublisher } from './DesktopVideoPublisher.js';

describe('DesktopVideoPublisher', () => {
  it('reports an unsupported representation without waking the encoder of a legacy runner', async () => {
    const socket = sinon.createStubInstance(WebSocket);
    const binding = { userId: 'owner', parentRunId: 'run', workspaceId: 'workspace', generation: 1 };
    const publish = sinon.stub().resolves();
    const verify = sinon.stub().resolves();
    const transport: DesktopVideoTransport = {
      publish,
      async subscribe(view, _kind, receive) {
        if (view.localCursor) receive(String(Date.now() + 3000));
      },
    };
    const publisher = new DesktopVideoPublisher(transport, binding, socket, 'connection', verify, () => { });
    await publisher.listen(true);
    expect(publish.calledWith({ ...binding, localCursor: true }, 'frame', 'local-cursor-unavailable')).to.equal(true);
    expect(verify.called).to.equal(false);
    expect(socket.send.called).to.equal(false);
  });

  it('requires current demand and bounds queued publishes when the media relay slows down', async () => {
    const socket = sinon.createStubInstance(WebSocket);
    const binding = { userId: 'owner', parentRunId: 'run', workspaceId: 'workspace', generation: 1 };
    let demand: ((message: string) => void) | undefined;
    const completed: Array<() => void> = [];
    const transport: DesktopVideoTransport = {
      async subscribe(_binding, _kind, receive) { demand = receive; },
      publish(_binding, _kind, message) {
        if (message === 'ready') return Promise.resolve();
        return new Promise(resolve => completed.push(resolve));
      },
    };
    const publisher = new DesktopVideoPublisher(transport, binding, socket, 'connection', async () => { }, () => { });
    await publisher.listen();
    const frame = Buffer.alloc(15);
    frame.writeUInt32LE(3);
    publisher.frame(frame);
    expect(completed).to.have.length(0);
    demand!(String(Date.now() + 3000));
    await setImmediate();
    expect(socket.send.calledOnce).to.equal(true);
    for (let i = 0; i < 9; i++) publisher.frame(frame);
    expect(completed).to.have.length(6);
    completed[0]();
    await setImmediate();
    publisher.frame(frame);
    expect(completed).to.have.length(7);
    completed.forEach(finish => finish());
  });
});
