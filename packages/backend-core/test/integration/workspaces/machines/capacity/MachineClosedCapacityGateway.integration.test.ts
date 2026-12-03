import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sinon from 'sinon';
import { operationDigest, capacityPolicyReference, machineCapacityPolicyDigest, type MachineCapacityReport } from '@gaia-framework/workspace-machine-protocol';
import WebSocket from 'ws';
import { MachineGatewaySocketHarness, waitFor } from '../support/MachineGatewaySocketHarness.js';

// Old-compatible RED: imports only pre-existing owners. The additional observation port is fake;
// actual persistence is exercised separately by MachineClosedCapacityReports.integration.test.
describe('Closed capacity report through the actual authenticated management gateway', () => {
  let fixture: MachineGatewaySocketHarness;
  beforeEach(() => { fixture = new MachineGatewaySocketHarness(); });
  afterEach(async function() {
    await fixture.close(this.currentTest?.state === 'passed');
    sinon.restore();
  });
  const report = (assignment: { machineId: string; computerId: string; userId: string; assignmentGeneration: number }): MachineCapacityReport => ({
    version: 1, assignment, policy: { id: randomUUID(), revision: 1, digest: 'a'.repeat(64), configDigest: 'b'.repeat(64) },
    total: { cpuMillis: 2000, memoryBytes: 1073741824 }, netFree: { cpuMillis: 1000, memoryBytes: 536870912 },
    inventoryWatermark: 'c'.repeat(64), phase: 'pending-reconciliation', admission: 'closed-prerequisites'
  });
  it('forwards the actual authenticated closed report with the exact persisted connection fence', async () => {
    await fixture.start();
    const { peer, grant } = await fixture.authorize(true);
    const observed: unknown[][] = [];
    Object.assign(fixture.connections, { async observeCapacityReport(...input: unknown[]) { observed.push(input); } });
    const value = report(grant.assignment);
    peer.socket.send(JSON.stringify({ version: 3, id: randomUUID(), kind: 'machine.capacity-report', assignment: grant.assignment, connection: grant.connection, credentialEpoch: grant.credentialEpoch, credential: grant.credential, report: value }));
    await waitFor(() => observed.length === 1 || peer.socket.readyState === WebSocket.CLOSED);
    assert.equal(observed.length, 1, 'Actual gateway must reach the closed observation port rather than reject supported report framing');
    assert.deepEqual(observed[0][2], value);
    const machine = observed[0][0] as { id: string };
    const fence = observed[0][1] as { machineId: string; connectionId: string; generation: number };
    assert.equal(machine.id, grant.assignment.machineId);
    assert.equal(fence.machineId, machine.id);
    assert.match(fence.connectionId, /^[a-f0-9-]{36}$/);
    assert.equal(fence.generation, 1);
    assert.deepEqual(fixture.genericRoutes, []);
  });
  it('wrong credential never reaches the closed observation port', async () => {
    await fixture.start();
    const { peer, grant } = await fixture.authorize(true);
    let calls = 0;
    Object.assign(fixture.connections, { async observeCapacityReport() { calls++; } });
    peer.socket.send(JSON.stringify({ version: 3, id: randomUUID(), kind: 'machine.capacity-report', assignment: grant.assignment, connection: grant.connection, credentialEpoch: grant.credentialEpoch, credential: 'FOREIGN'.repeat(10), report: report(grant.assignment) }));
    await waitFor(() => peer.socket.readyState === WebSocket.CLOSED);
    assert.equal(calls, 0);
  });
  it('a report delayed across credential lookup cannot publish after socket replacement', async () => {
    await fixture.start();
    const old = await fixture.authorize(true);
    let entered = false, release!: () => void, calls = 0;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const authorize = fixture.auth.authorizeCredential.bind(fixture.auth);
    sinon.stub(fixture.auth, 'authorizeCredential').callsFake(async (...input) => {
      const machine = await authorize(...input);
      entered = true;
      await barrier;
      return machine;
    });
    Object.assign(fixture.connections, { async observeCapacityReport() { calls++; } });
    old.peer.socket.send(JSON.stringify({ version: 3, id: randomUUID(), kind: 'machine.capacity-report', assignment: old.grant.assignment, connection: old.grant.connection, credentialEpoch: old.grant.credentialEpoch, credential: old.grant.credential, report: report(old.grant.assignment) }));
    try {
      await waitFor(() => entered || old.peer.socket.readyState === WebSocket.CLOSED);
      assert.equal(entered, true, 'Supported report must reach actual credential lookup');
      await fixture.authorize();
      release();
      await waitFor(() => old.peer.socket.readyState === WebSocket.CLOSED);
      assert.equal(calls, 0);
    } finally { release(); }
  });
  it('unavailable report outcome preserves the actual Gateway channel for observe stop and delete dispatch', async () => {
    await fixture.start();
    const { peer, grant } = await fixture.authorize(true);
    let observations = 0;
    Object.assign(fixture.connections, {
      async observeCapacityReport() {
        observations++;
        return { status: 'unavailable', admission: 'closed-prerequisites' };
      }
    });
    peer.socket.send(JSON.stringify({ version: 3, id: randomUUID(), kind: 'machine.capacity-report', assignment: grant.assignment, connection: grant.connection, credentialEpoch: grant.credentialEpoch, credential: grant.credential, report: report(grant.assignment) }));
    await waitFor(() => observations === 1 || peer.socket.readyState === WebSocket.CLOSED);
    assert.equal(observations, 1);
    assert.equal(peer.socket.readyState, WebSocket.OPEN);
    for (const kind of ['workspace.observe', 'workspace.stop', 'workspace.delete'] as const) {
      const unsigned = { version: 1 as const, id: randomUUID(), kind, binding: { ...grant.assignment, workspaceId: randomUUID(), workspaceGeneration: 1 } };
      const operation = { ...unsigned, requestDigest: operationDigest(unsigned) };
      await fixture.gateway.dispatch(grant.assignment.machineId, operation);
      assert.equal((await peer.next('operation.dispatch')).operation.id, operation.id);
    }
    assert.equal(peer.socket.readyState, WebSocket.OPEN);
  });
  it('real SQL closure clamps missing-report legacy heartbeat and retains stop/delete across typed unavailable report', async () => {
    let heartbeats = 0;
    await fixture.start({ async heartbeat() { heartbeats++; } });
    const { peer, grant } = await fixture.authorize(true), database = fixture.persistenceForAssertions;
    const value = report(grant.assignment), policy = {
      version: 1 as const, id: value.policy.id, revision: 1,
      assignment: grant.assignment, configDigest: value.policy.configDigest, total: value.total,
      placement: { profileId: 'socket-fixture', profileRevision: 'one' }, approvedSpecDigest: 'e'.repeat(64)
    };
    value.policy = capacityPolicyReference(policy);
    // Synthetic closed policy only: PostgreSQL tests separately exercise actual owner-approved registration.
    await database('workspace_machine_capacity_policies').insert({
      id: policy.id, revision: 1, ...grant.assignment,
      cpuMillis: policy.total.cpuMillis, memoryBytes: String(policy.total.memoryBytes), policy: JSON.stringify(policy),
      digest: machineCapacityPolicyDigest(policy), configDigest: policy.configDigest, approvedSpecDigest: policy.approvedSpecDigest,
      profileId: 'socket-fixture', profileRevision: 'one', registrationReference: JSON.stringify({ synthetic: true }),
      inventoryReference: JSON.stringify({ synthetic: true }), createdAt: new Date()
    });
    peer.socket.send(JSON.stringify({
      version: 3, connection: grant.connection, credentialEpoch: grant.credentialEpoch, id: randomUUID(), kind: 'machine.heartbeat', assignment: grant.assignment,
      credential: grant.credential, availableCpuMillis: 2000, availableMemoryBytes: 1073741824, storageReady: true
    }));
    await waitFor(() => heartbeats === 1 || peer.socket.readyState === WebSocket.CLOSED);
    assert.equal(heartbeats, 1);
    const row = await database('workspace_machine_connections').where({ machineId: grant.assignment.machineId }).first();
    assert.equal(row.availableCpuMillis, 0);
    assert.equal(Number(row.availableMemoryBytes), 0);
    assert.equal(Boolean(row.storageReady), false);
    assert.equal(peer.socket.readyState, WebSocket.OPEN);
    const observed = sinon.spy(fixture.connections, 'observeCapacityReport');
    peer.socket.send(JSON.stringify({ version: 3, id: randomUUID(), kind: 'machine.capacity-report', assignment: grant.assignment, connection: grant.connection, credentialEpoch: grant.credentialEpoch, credential: grant.credential, report: value }));
    await waitFor(() => observed.calledOnce || peer.socket.readyState === WebSocket.CLOSED);
    sinon.assert.calledOnce(observed);
    assert.deepEqual(await observed.returnValues[0], { status: 'unavailable', admission: 'closed-prerequisites' });
    await fixture.gateway.assertConnected(grant.assignment.machineId, row.connectionId);
    for (const kind of ['workspace.stop', 'workspace.delete'] as const) {
      const unsigned = { version: 1 as const, id: randomUUID(), kind, binding: { ...grant.assignment, workspaceId: randomUUID(), workspaceGeneration: 1 } };
      const operation = { ...unsigned, requestDigest: operationDigest(unsigned) };
      await fixture.gateway.dispatch(grant.assignment.machineId, operation);
      assert.equal((await peer.next('operation.dispatch')).operation.id, operation.id);
    }
    const after = await database('workspace_machine_connections').where({ connectionId: row.connectionId }).first();
    assert.equal(after.closedCapacityReport, null);
    assert.equal(after.closedCapacityObservedAt, null);
    assert.equal(await database('workspace_machine_capacity_state').first(), undefined);
    assert.equal(await database('workspace_machine_capacity_reservations').first(), undefined);
    assert.equal(peer.socket.readyState, WebSocket.OPEN);
  });
  it('generic backend failure still rejects the management channel', async () => {
    await fixture.start();
    const { peer, grant } = await fixture.authorize(true);
    Object.assign(fixture.connections, { async observeCapacityReport() { throw new Error('SYNTHETIC_DB_FAILURE'); } });
    peer.socket.send(JSON.stringify({ version: 3, id: randomUUID(), kind: 'machine.capacity-report', assignment: grant.assignment, connection: grant.connection, credentialEpoch: grant.credentialEpoch, credential: grant.credential, report: report(grant.assignment) }));
    await waitFor(() => peer.socket.readyState === WebSocket.CLOSED);
  });

});
