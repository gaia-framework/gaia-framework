import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import sinon from 'sinon';
import WebSocket from 'ws';
import { MachineGatewaySocketHarness, waitFor } from '../support/MachineGatewaySocketHarness.js';

describe('Machine management on the single root WebSocket upgrade listener', () => {
  let fixture: MachineGatewaySocketHarness;
  beforeEach(() => { fixture = new MachineGatewaySocketHarness(); });
  afterEach(async function() {
    await fixture.close(this.currentTest?.state === 'passed');
    sinon.restore();
  });

  it('rejects an unnegotiated management socket before issuing a challenge', async () => {
    await fixture.start();
    const socket = new WebSocket(fixture.endpoint + '/workspace-machines/connect');
    const status = await new Promise<number>((resolve, reject) => {
      socket.once('error', reject);
      socket.once('unexpected-response', (_request, response) => {
        response.resume();
        resolve(response.statusCode!);
      });
    });
    assert.equal(status, 400);
  });

  it('rejects a heartbeat for a different physical connection even with the current credential', async () => {
    let observations = 0;
    await fixture.start({ async heartbeat() { observations++; } });
    const { peer, grant } = await fixture.authorize(true);
    const closed = once(peer.socket, 'close');
    peer.socket.send(JSON.stringify({
      version: 3, id: randomUUID(), kind: 'machine.heartbeat', assignment: grant.assignment,
      connection: { ...grant.connection, connectionId: randomUUID() },
      credential: grant.credential, credentialEpoch: grant.credentialEpoch,
      availableCpuMillis: 1000, availableMemoryBytes: 536_870_912, storageReady: true,
    }));
    await closed;
    assert.equal(observations, 0);
  });

  it('authenticates real machine proofs without sending management frames to user or runner handlers', async () => {
    let heartbeats = 0;
    await fixture.start({ async heartbeat() { heartbeats++; } });
    const { peer, grant } = await fixture.authorize(true);
    peer.socket.send(JSON.stringify({
      version: 3, connection: grant.connection, credentialEpoch: grant.credentialEpoch, id: randomUUID(), kind: 'machine.heartbeat', assignment: grant.assignment,
      credential: grant.credential, availableCpuMillis: 1000, availableMemoryBytes: 536_870_912, storageReady: true
    }));
    await waitFor(() => heartbeats === 1);
    assert.deepEqual(fixture.genericRoutes, []);
    sinon.assert.notCalled(fixture.humanAuth.validateUserToken);
    const session = fixture.open('/session', { headers: { authorization: 'Bearer loopback-human' } });
    await once(session.socket, 'open');
    await waitFor(() => fixture.genericRoutes.length === 1);
    assert.deepEqual(fixture.genericRoutes, ['session']);
    sinon.assert.calledOnce(fixture.humanAuth.validateUserToken);
  });

  it('leaves existing socket routing in charge when the optional endpoint is not bound', async () => {
    await fixture.start({}, false);
    const session = fixture.open('/session', { headers: { authorization: 'Bearer loopback-human' } });
    await once(session.socket, 'open');
    await waitFor(() => fixture.genericRoutes.length === 1);
    assert.deepEqual(fixture.genericRoutes, ['session']);
  });

  it('owns rejected machine upgrades instead of falling through to user authentication', async () => {
    await fixture.start();
    for (const [path, options] of [
      ['/workspace-machines/connect?token=FORBIDDEN', {}],
      ['/workspace-machines/connect', { origin: 'https://untrusted.example' }],
    ] as const) {
      const peer = fixture.open(path, options);
      const status = await new Promise<number>(resolve => peer.socket.once('unexpected-response', (_request, response) => {
        response.resume();
        resolve(response.statusCode!);
      }));
      assert.equal(status, 403);
    }
    assert.deepEqual(fixture.genericRoutes, []);
    sinon.assert.notCalled(fixture.humanAuth.validateUserToken);
  });

  for (const kind of ['machine.heartbeat', 'operation.observed'] as const) {
    it(`fences an in-flight ${kind} when its authenticated socket is replaced during credential lookup`, async () => {
      const observed: string[] = [];
      await fixture.start({
        async heartbeat() { observed.push('machine.heartbeat'); },
        async observation() { observed.push('operation.observed'); }
      });
      const old = await fixture.authorize(true);
      let entered = false, release!: () => void;
      const barrier = new Promise<void>(resolve => { release = resolve; });
      const authorize = fixture.auth.authorizeCredential.bind(fixture.auth);
      sinon.stub(fixture.auth, 'authorizeCredential').callsFake(async (...input) => {
        const machine = await authorize(...input);
        entered = true;
        await barrier;
        return machine;
      });
      const frame = {
        version: 3, connection: old.grant.connection, credentialEpoch: old.grant.credentialEpoch, id: randomUUID(), kind, assignment: old.grant.assignment, credential: old.grant.credential,
        ...(kind === 'machine.heartbeat' ? { availableCpuMillis: 1000, availableMemoryBytes: 536_870_912, storageReady: true }
          : { operationId: randomUUID(), requestDigest: 'a'.repeat(64), state: 'running' })
      };
      old.peer.socket.send(JSON.stringify(frame));
      await waitFor(() => entered);
      try {
        const replacement = await fixture.authorize();
        await waitFor(() => old.peer.socket.readyState === WebSocket.CLOSED);
        release();
        replacement.peer.socket.send(JSON.stringify({ ...frame, connection: replacement.grant.connection, credentialEpoch: replacement.grant.credentialEpoch, id: randomUUID(), credential: replacement.grant.credential }));
        await waitFor(() => observed.length >= 1);
        assert.deepEqual(observed, [kind], 'Only the current connection may publish its observation');
      } finally { release(); }
    });
  }

  it('closes management sockets and refuses new upgrades when the root adapter drains', async () => {
    await fixture.start();
    const { peer } = await fixture.authorize(true);
    await fixture.adapter.disconnect();
    await waitFor(() => peer.socket.readyState === WebSocket.CLOSED);
    const next = fixture.open();
    const status = await new Promise<number>(resolve => next.socket.once('unexpected-response', (_request, response) => {
      response.resume();
      resolve(response.statusCode!);
    }));
    assert.equal(status, 503);
    assert.deepEqual(fixture.genericRoutes, []);
  });

  it('fences a socket owned by another API adapter through persisted connection authority', async () => {
    let oldObservations = 0, currentObservations = 0;
    await fixture.start({ async heartbeat() { oldObservations++; } });
    const old = await fixture.authorize(true), other = await fixture.additionalApi({ async heartbeat() { currentObservations++; } });
    const current = await other.authorize();
    assert.equal(old.peer.socket.readyState, WebSocket.OPEN, 'The other API cannot replace this local socket Map');
    const heartbeat = ({ credential, connection, credentialEpoch }: typeof current.grant) => JSON.stringify({
      version: 3, connection, credentialEpoch, id: randomUUID(), kind: 'machine.heartbeat',
      assignment: current.grant.assignment, credential, availableCpuMillis: 1000, availableMemoryBytes: 536_870_912, storageReady: true
    });
    old.peer.socket.send(heartbeat(old.grant));
    await waitFor(() => old.peer.socket.readyState === WebSocket.CLOSED);
    current.peer.socket.send(heartbeat(current.grant));
    await waitFor(() => currentObservations === 1);
    assert.equal(oldObservations, 0);
    assert.equal(currentObservations, 1);
  });

  it('waits for in-flight connection persistence before reporting root drain complete', async () => {
    await fixture.start();
    const { peer, grant } = await fixture.authorize(true);
    let entered = false, release!: () => void, drained = false;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const observe = fixture.connections.observe.bind(fixture.connections);
    sinon.stub(fixture.connections, 'observe').callsFake(async (...input) => {
      entered = true;
      await barrier;
      await observe(...input);
    });
    peer.socket.send(JSON.stringify({
      version: 3, connection: grant.connection, credentialEpoch: grant.credentialEpoch, id: randomUUID(), kind: 'machine.heartbeat', assignment: grant.assignment,
      credential: grant.credential, availableCpuMillis: 1000, availableMemoryBytes: 536_870_912, storageReady: true
    }));
    await waitFor(() => entered);
    const closing = fixture.adapter.disconnect().then(() => { drained = true; });
    try {
      await waitFor(() => peer.socket.readyState === WebSocket.CLOSED);
      assert.equal(drained, false, 'A closed socket does not prove its accepted database I/O drained');
    } finally { release(); }
    await closing;
    assert.equal(drained, true);
  });
});
