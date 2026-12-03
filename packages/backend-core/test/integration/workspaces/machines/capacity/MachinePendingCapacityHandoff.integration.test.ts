import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sinon from 'sinon';
import {
  machineCapacityPolicyDigest, pendingMachineCapacityReceipt, operationDigest,
  type MachineAssignment, type PendingMachineCapacityHandoff
} from '@gaia-framework/workspace-machine-protocol';
import { MachineCapacityRegistrationService } from '../../../../../src/modules/workspaces/application/services/machines/MachineCapacityRegistrationService.js';
import { PendingMachineCapacityUnavailableError } from '../../../../../src/modules/workspaces/domain/models/machines/MachineCapacityRegistration.js';
import { MachineGatewaySocketHarness, waitFor } from '../support/MachineGatewaySocketHarness.js';

/** Actual gateway/authenticated loopback/SQLite connection authority; approval reader is a focused fake port. */
describe('Authenticated approved pending-policy handoff component', () => {
  const sandbox = sinon.createSandbox();
  let fixture: MachineGatewaySocketHarness, connectionId: string;
  let registrations: sinon.SinonStubbedInstance<MachineCapacityRegistrationService>;
  beforeEach(async () => {
    fixture = new MachineGatewaySocketHarness();
    connectionId = '';
    registrations = sandbox.createStubInstance(MachineCapacityRegistrationService);
    registrations.pendingForConnection.resolves(null);
    registrations.prepareForConnection.resolves(null);
    await fixture.start({ async connected(_machine, id) { connectionId = id; } }, true, 30, registrations);
  });
  afterEach(async function() {
    sandbox.restore();
    await fixture.close(this.currentTest?.state === 'passed');
  });
  function approved(assignment: MachineAssignment): PendingMachineCapacityHandoff {
    const policy = {
      version: 1 as const, id: randomUUID(), revision: 1, assignment, configDigest: 'a'.repeat(64),
      total: { cpuMillis: 2000, memoryBytes: 1073741824 }, placement: { profileId: 'socket-fixture', profileRevision: 'one' }, approvedSpecDigest: 'b'.repeat(64)
    };
    return { version: 1, registrationId: policy.id, policy, policyDigest: machineCapacityPolicyDigest(policy) };
  }
  function prepared(handoff: PendingMachineCapacityHandoff): void {
    registrations.pendingForConnection.resolves(handoff);
    registrations.prepareForConnection.resolves(handoff);
  }
  function request({ assignment, credential, connection, credentialEpoch }: Awaited<ReturnType<MachineGatewaySocketHarness['authorize']>>['grant']) {
    return { version: 3, connection, credentialEpoch, id: randomUUID(), kind: 'machine.capacity-policy.request', assignment, credential };
  }
  function heartbeat({ assignment, credential, connection, credentialEpoch }: Awaited<ReturnType<MachineGatewaySocketHarness['authorize']>>['grant']) {
    return {
      version: 3, connection, credentialEpoch, id: randomUUID(), kind: 'machine.heartbeat', assignment, credential,
      availableCpuMillis: 0, availableMemoryBytes: 0, storageReady: false
    };
  }
  it('offers an already-approved SQL reader result to an existing authenticated channel and validates its durable acknowledgement', async () => {
    const { peer, grant } = await fixture.authorize(true);
    await waitFor(() => Boolean(connectionId));
    const handoff = approved(grant.assignment);
    prepared(handoff);
    peer.socket.send(JSON.stringify(request(grant)));
    const pending = await peer.next('machine.capacity-policy.pending');
    assert.deepEqual(pending.handoff, handoff);
    assert.equal(pending.credentialEpoch, grant.credentialEpoch);
    assert(!JSON.stringify(pending).includes(grant.credential));
    const before = registrations.pendingForConnection.callCount;
    peer.socket.send(JSON.stringify({
      version: 3, connection: grant.connection, credentialEpoch: grant.credentialEpoch, id: randomUUID(), kind: 'machine.capacity-policy.installed', requestId: pending.id,
      assignment: grant.assignment, credential: grant.credential, receipt: pendingMachineCapacityReceipt(handoff)
    }));
    await waitFor(() => registrations.pendingForConnection.callCount > before);
    const acknowledged = registrations.pendingForConnection.callCount;
    peer.socket.send(JSON.stringify(heartbeat(grant)));
    await waitFor(() => registrations.pendingForConnection.callCount > acknowledged);
    await fixture.gateway.assertConnected(fixture.machineId, connectionId);
    assert.equal(await fixture.persistenceForAssertions('workspace_machine_capacity_state').first(), undefined);
    assert.equal(await fixture.persistenceForAssertions('workspace_machine_capacity_reservations').first(), undefined);
  });
  it('typed pending-policy unavailability preserves authenticated management dispatch without approving capacity', async () => {
    registrations.pendingForConnection.rejects(new PendingMachineCapacityUnavailableError());
    const { peer, grant } = await fixture.authorize(true);
    await waitFor(() => Boolean(connectionId));
    peer.socket.send(JSON.stringify(request(grant)));
    await waitFor(() => registrations.pendingForConnection.called);
    const operation = {
      version: 1 as const, id: randomUUID(), kind: 'workspace.observe' as const,
      binding: { ...grant.assignment, workspaceId: randomUUID(), workspaceGeneration: 1 }
    };
    await fixture.gateway.dispatch(fixture.machineId, { ...operation, requestDigest: operationDigest(operation) }, undefined, connectionId);
    assert.equal((await peer.next('operation.dispatch')).operation.kind, 'workspace.observe');
    await fixture.gateway.assertConnected(fixture.machineId, connectionId);
  });
  it('foreign acknowledgement credentials are refused before confirming the pending policy', async () => {
    const { peer, grant } = await fixture.authorize(true);
    await waitFor(() => Boolean(connectionId));
    const handoff = approved(grant.assignment);
    prepared(handoff);
    peer.socket.send(JSON.stringify(request(grant)));
    const pending = await peer.next('machine.capacity-policy.pending');
    const before = registrations.pendingForConnection.callCount;
    peer.socket.send(JSON.stringify({
      version: 3, connection: grant.connection, credentialEpoch: grant.credentialEpoch, id: randomUUID(), kind: 'machine.capacity-policy.installed', requestId: pending.id,
      assignment: grant.assignment, credential: 'foreign'.repeat(8), receipt: pendingMachineCapacityReceipt(handoff)
    }));
    assert.equal((await peer.next('machine.rejected')).code, 'unauthorized');
    assert.equal(registrations.pendingForConnection.callCount, before);
  });
  it('a replaced socket cannot receive a delayed approved-policy response after the awaited SQL reader', async () => {
    const { peer, grant } = await fixture.authorize(true);
    await waitFor(() => Boolean(connectionId));
    const old = connectionId;
    let entered = false, release!: () => void;
    const barrier = new Promise<void>(done => { release = done; });
    const handoff = approved(grant.assignment);
    registrations.pendingForConnection.callsFake(async (_machine, fence) => {
      if (fence.connectionId === old) {
        entered = true;
        await barrier;
      }
      return handoff;
    });
    try {
      peer.socket.send(JSON.stringify(request(grant)));
      await waitFor(() => entered);
      await fixture.authorize();
      await waitFor(() => connectionId !== old);
      release();
      await fixture.gateway.assertConnected(fixture.machineId, connectionId);
      await new Promise<void>(done => setImmediate(done));
      assert(!peer.receivedKinds.includes('machine.capacity-policy.pending'));
    } finally { release(); }
  });
  it('does not publish the pending offer until its actual preparation port completes', async () => {
    const { peer, grant } = await fixture.authorize(true);
    await waitFor(() => Boolean(connectionId));
    const handoff = approved(grant.assignment);
    registrations.pendingForConnection.resolves(handoff);
    let entered = false, release = () => { };
    const commit = new Promise<void>(resolve => { release = resolve; });
    registrations.prepareForConnection.callsFake(async () => {
      entered = true;
      await commit;
      return handoff;
    });
    try {
      peer.socket.send(JSON.stringify(request(grant)));
      await waitFor(() => entered);
      assert(!peer.receivedKinds.includes('machine.capacity-policy.pending'));
      release();
      assert.deepEqual((await peer.next('machine.capacity-policy.pending')).handoff, handoff);
    } finally { release(); }
    assert.equal(registrations.prepareForConnection.callCount, 1);
  });
  it('does not publish a prepared policy that differs from the approved pure read', async () => {
    const { peer, grant } = await fixture.authorize(true);
    await waitFor(() => Boolean(connectionId));
    registrations.pendingForConnection.resolves(approved(grant.assignment));
    registrations.prepareForConnection.resolves(approved(grant.assignment));
    peer.socket.send(JSON.stringify(request(grant)));
    await waitFor(() => registrations.prepareForConnection.called);
    const unsigned = {
      version: 1 as const, id: randomUUID(), kind: 'workspace.observe' as const,
      binding: { ...grant.assignment, workspaceId: randomUUID(), workspaceGeneration: 1 }
    };
    await fixture.gateway.dispatch(fixture.machineId, { ...unsigned, requestDigest: operationDigest(unsigned) }, undefined, connectionId);
    await peer.next('operation.dispatch');
    assert(!peer.receivedKinds.includes('machine.capacity-policy.pending'));
    await fixture.gateway.assertConnected(fixture.machineId, connectionId);
  });
  it('a typed preparation refusal emits no offer and retains authenticated stop and delete dispatch', async () => {
    const { peer, grant } = await fixture.authorize(true);
    await waitFor(() => Boolean(connectionId));
    registrations.pendingForConnection.resolves(approved(grant.assignment));
    registrations.prepareForConnection.rejects(new PendingMachineCapacityUnavailableError('Legacy capacity writer history conflicts'));
    peer.socket.send(JSON.stringify(request(grant)));
    await waitFor(() => registrations.prepareForConnection.called);
    for (const kind of ['workspace.stop', 'workspace.delete'] as const) {
      const unsigned = {
        version: 1 as const, id: randomUUID(), kind,
        binding: { ...grant.assignment, workspaceId: randomUUID(), workspaceGeneration: 1 }
      };
      await fixture.gateway.dispatch(fixture.machineId, { ...unsigned, requestDigest: operationDigest(unsigned) }, undefined, connectionId);
      assert.equal((await peer.next('operation.dispatch')).operation.kind, kind);
    }
    assert(!peer.receivedKinds.includes('machine.capacity-policy.pending'));
    await fixture.gateway.assertConnected(fixture.machineId, connectionId);
  });
  it('uses only the pure reader for installed acknowledgement and an already-installed heartbeat offer check', async () => {
    const { peer, grant } = await fixture.authorize(true);
    await waitFor(() => Boolean(connectionId));
    const handoff = approved(grant.assignment);
    prepared(handoff);
    peer.socket.send(JSON.stringify(request(grant)));
    const pending = await peer.next('machine.capacity-policy.pending');
    const preparedCount = registrations.prepareForConnection.callCount;
    const reads = registrations.pendingForConnection.callCount;
    peer.socket.send(JSON.stringify({
      version: 3, connection: grant.connection, credentialEpoch: grant.credentialEpoch, id: randomUUID(), kind: 'machine.capacity-policy.installed', requestId: pending.id,
      assignment: grant.assignment, credential: grant.credential, receipt: pendingMachineCapacityReceipt(handoff)
    }));
    await waitFor(() => registrations.pendingForConnection.callCount > reads);
    const acknowledged = registrations.pendingForConnection.callCount;
    peer.socket.send(JSON.stringify(heartbeat(grant)));
    await waitFor(() => registrations.pendingForConnection.callCount > acknowledged);
    assert.equal(registrations.prepareForConnection.callCount, preparedCount);
    await fixture.gateway.assertConnected(fixture.machineId, connectionId);
  });
  it('keeps strict v1 clients on the old management path without offering a pending frame', async () => {
    const { peer, grant } = await fixture.authorize(true);
    await waitFor(() => Boolean(connectionId));
    registrations.pendingForConnection.resolves(approved(grant.assignment));
    peer.socket.send(JSON.stringify(heartbeat(grant)));
    await fixture.gateway.assertConnected(fixture.machineId, connectionId);
    await new Promise<void>(done => setImmediate(done));
    assert.equal(registrations.pendingForConnection.callCount, 0);
    assert.equal(registrations.prepareForConnection.callCount, 0);
    assert(!peer.receivedKinds.includes('machine.capacity-policy.pending'));
  });
});
