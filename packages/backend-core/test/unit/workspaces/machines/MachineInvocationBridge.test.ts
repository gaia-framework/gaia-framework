import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sinon from 'sinon';
import { operationDigest, type MachineOperation, type ActiveCapacityOperation, type WorkspaceConnectionAuthority } from '@gaia-framework/workspace-machine-protocol';
import { MachineInvocationBridge, type MachineManagementTransport } from '../../../../src/modules/workspaces/infrastructure/api/machines/MachineInvocationBridge.js';
import { WorkspaceMachineOperationService } from '../../../../src/modules/workspaces/application/services/machines/WorkspaceMachineOperationService.js';
import { LocalSocketInvocationRouter } from '../../../../src/infrastructure/routing/LocalSocketInvocationRouter.js';
import { ToolInvocationCoordinator } from '../../../../src/core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';
import type { ExecutionMachineIdentity } from '../../../../src/modules/workspaces/domain/models/machines/ExecutionMachineIdentity.js';
import type { SocketWrapper } from '../../../../src/shared/types/SocketWrapper.js';

describe('Persisted machine operation routing boundary', () => {
  const sandbox = sinon.createSandbox();
  let operations: sinon.SinonStubbedInstance<WorkspaceMachineOperationService>;
  let router: LocalSocketInvocationRouter, bridge: MachineInvocationBridge, current: string;
  let machine: ExecutionMachineIdentity, one: MachineOperation, authority: WorkspaceConnectionAuthority;
  let dispatched: Array<{ operation: MachineOperation | ActiveCapacityOperation; authority?: WorkspaceConnectionAuthority; connection?: string }>;
  let encoded: string[];
  let dropObservation: boolean;
  let transport: MachineManagementTransport;

  beforeEach(() => {
    machine = {
      id: randomUUID(), userId: 'owner', computerId: randomUUID(), assignmentGeneration: 1,
      credentialEpoch: 1, publicKey: 'public-key', architecture: 'linux/amd64', agentVersion: 'fixture', status: 'enrolled', createdAt: new Date()
    };
    const request = {
      version: 1 as const, id: randomUUID(), kind: 'workspace.ensure' as const,
      binding: {
        machineId: machine.id, userId: machine.userId, computerId: machine.computerId,
        assignmentGeneration: 1, workspaceId: randomUUID(), workspaceGeneration: 1
      },
      spec: { supervisorImage: `sha256:${'a'.repeat(64)}`, workloadImage: `sha256:${'b'.repeat(64)}`, gui: false, cpuMillis: 1000, memoryBytes: 536_870_912 }
    };
    one = { ...request, requestDigest: operationDigest(request) };
    authority = {
      workspaceId: one.binding.workspaceId, generation: 1, token: 'PRIVATE_RUN_AUTHORITY'.repeat(2),
      refreshToken: 'PRIVATE_REFRESH_AUTHORITY'.repeat(2), expiresAt: new Date(Date.now() + 60_000).toISOString(),
      httpUrl: 'https://callback.example', websocketUrl: 'wss://callback.example/runner'
    };
    operations = sandbox.createStubInstance(WorkspaceMachineOperationService);
    operations.forCurrentDispatch.resolves({ operation: one, authority });
    operations.observe.callsFake(async (_machine, observation) => observation);
    const coordinator = new ToolInvocationCoordinator();
    router = new LocalSocketInvocationRouter(coordinator, 'workspace-machine');
    const register = router.register.bind(router);
    encoded = [];
    sandbox.stub(router, 'register').callsFake(async (target, socket) => {
      const send = socket.send.bind(socket);
      socket.send = message => {
        encoded.push(message);
        send(message);
      };
      return register(target, socket);
    });
    current = randomUUID();
    dispatched = [];
    dropObservation = false;
    transport = {
      async assertConnected(id, connection) {
        if (id !== machine.id || connection !== current) throw new Error('Stale connection');
        return machine;
      },
      async currentDispatchAuthority(id, connectionId) {
        await this.assertConnected(id, connectionId);
        return { machine, connection: { machineId: id, connectionId, generation: 1 } };
      },
      async dispatch(id, operation, privateAuthority, connection) {
        assert.equal(id, machine.id);
        assert.equal(connection, current);
        dispatched.push({ operation, authority: privateAuthority, connection });
        if (!dropObservation) await bridge.observation(machine, { operationId: operation.id, requestDigest: operation.requestDigest, state: 'running', code: 'ok' },
          { machineId: machine.id, connectionId: current, generation: 1 });
      },
      disconnect() { },
    };
    bridge = new MachineInvocationBridge(operations, router, transport, {
      resolve: (id, observation) => coordinator.settle(id, true, observation, 'workspace-machine'),
      reject: id => coordinator.settle(id, false, new Error('Machine lifecycle delivery failed'), 'workspace-machine'),
    });
  });
  afterEach(async () => {
    bridge.stop();
    await router.stop();
    sandbox.restore();
  });
  const invoke = (action = 'machine.operation', payload: unknown = { operationId: one.id }) => router.invoke({
    targetId: machine.id, action, payload, idempotencyKey: randomUUID(), timeoutMs: 500
  });

  it('routes only the accepted ID and resolves a persisted, authenticated observation', async () => {
    await bridge.connected(machine, current);
    assert.equal((await invoke() as { state: string }).state, 'running');
    assert.deepEqual(dispatched, [{ operation: one, authority, connection: current }]);
    assert.equal(encoded.length, 1);
    assert.deepEqual(JSON.parse(encoded[0]), {
      id: JSON.parse(encoded[0]).id, action: 'machine.operation', payload: { operationId: one.id }
    });
    assert.notEqual(JSON.parse(encoded[0]).id, one.id);
    assert(!encoded[0].includes(authority.token));
    assert(!encoded[0].includes(authority.refreshToken));
    sinon.assert.calledOnceWithExactly(operations.forCurrentDispatch, one.id, { machine, connection: { machineId: machine.id, connectionId: current, generation: 1 } });
  });

  it('rejects unrestricted actions, inline credentials and unaccepted IDs without leaking private errors', async () => {
    await bridge.connected(machine, current);
    await assert.rejects(invoke('root.shell'), /delivery failed/);
    await assert.rejects(invoke('machine.operation', { operationId: one.id, authority }), /delivery failed/);
    assert.equal(dispatched.length, 0);
    sinon.assert.notCalled(operations.forCurrentDispatch);
    operations.forCurrentDispatch.rejects(new Error('PRIVATE_DATABASE_CONTENT'));
    await assert.rejects(invoke(), error => error instanceof Error && error.message === 'Machine lifecycle delivery failed');
    assert.equal(dispatched.length, 0);
  });

  it('rejects changed connection authority during database I/O and keeps a replacement route after stale close', async () => {
    const old = current;
    await bridge.connected(machine, old);
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    let reading = false;
    operations.forCurrentDispatch.callsFake(async () => {
      reading = true;
      await barrier;
      return { operation: one, authority };
    });
    const pending = assert.rejects(invoke(), /timed/);
    while (!reading) await new Promise(resolve => setTimeout(resolve, 1));
    current = randomUUID();
    await bridge.connected(machine, current);
    await bridge.disconnected(machine, old);
    release();
    await pending;
    assert.equal(dispatched.length, 0);
    assert.equal(await router.isConnected(machine.id), true);
    operations.forCurrentDispatch.resolves({ operation: one, authority });
    assert.equal((await invoke() as { state: string }).state, 'running');
    await bridge.disconnected(machine, current);
    assert.equal(await router.isConnected(machine.id), false);
  });

  it('never settles an observation the application refused to authenticate', async () => {
    operations.observe.rejects(new Error('Binding conflict'));
    await assert.rejects(bridge.observation({ ...machine, userId: 'foreign' }, {
      operationId: one.id, requestDigest: one.requestDigest, state: 'running'
    }, { machineId: machine.id, connectionId: current, generation: 1 }), /Binding conflict/);
    assert.equal(dispatched.length, 0);
  });

  it('reconciles a pending accepted operation after renewal loses its observation', async () => {
    await bridge.connected(machine, current);
    dropObservation = true;
    const pending = invoke();
    while (!dispatched.length) await new Promise(resolve => setTimeout(resolve, 1));
    const old = current;
    current = randomUUID();
    dropObservation = false;
    await bridge.connected(machine, current);
    await bridge.disconnected(machine, old);
    assert.equal((await pending as { state: string }).state, 'running');
    assert.equal(dispatched.length, 2);
    assert.deepEqual(dispatched.map(item => item.operation), [one, one]);
    assert.equal(dispatched[1].connection, current);
    sinon.assert.calledTwice(operations.forCurrentDispatch);
    assert.equal(JSON.parse(encoded[0]).id, JSON.parse(encoded[1]).id);
  });

  it('keeps a physical delivery on its original connection when a legacy route reconnects', async () => {
    dropObservation = true;
    const socket = bridge.routedSocket(machine.id, current, machine.userId);
    socket.send(JSON.stringify({
      id: randomUUID(), action: 'machine.operation', payload: { operationId: one.id }, deadlineAt: Date.now() + 30_000,
    }));
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(dispatched.length, 1);

    current = randomUUID();
    await bridge.connected(machine, current);
    await new Promise<void>(resolve => setImmediate(resolve));

    assert.equal(dispatched.length, 1);
    sinon.assert.calledOnce(operations.forCurrentDispatch);
  });

  it('rechecks persisted lifecycle authority before reconciling a lost observation', async () => {
    await bridge.connected(machine, current);
    dropObservation = true;
    const pending = assert.rejects(invoke(), /delivery failed/);
    while (!dispatched.length) await new Promise(resolve => setTimeout(resolve, 1));
    operations.forCurrentDispatch.rejects(new Error('PRIVATE_EXPIRED_LIFECYCLE_LEASE'));
    current = randomUUID();
    await bridge.connected(machine, current);
    await pending;
    assert.equal(dispatched.length, 1);
    sinon.assert.calledTwice(operations.forCurrentDispatch);
  });

  it('serializes overlapping connection registration so an old completion cannot erase the new route', async () => {
    const old = current;
    let entered = false, release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    (router.register as sinon.SinonStub).onFirstCall().callsFake(async (target: string, socket: SocketWrapper) => {
      const generation = await LocalSocketInvocationRouter.prototype.register.call(router, target, socket);
      entered = true;
      await barrier;
      return generation;
    });
    const first = assert.rejects(bridge.connected(machine, old), /Stale connection/);
    while (!entered) await new Promise(resolve => setTimeout(resolve, 1));
    current = randomUUID();
    const replacement = bridge.connected(machine, current);
    release();
    await first;
    await replacement;
    await bridge.disconnected(machine, old);
    assert.equal(await router.isConnected(machine.id), true);
    assert.equal((await invoke() as { state: string }).state, 'running');
    assert.equal(dispatched[0].connection, current);
  });
  it('refuses current-dispatch authority failure before reading an accepted ID or private authority', async () => {
    await bridge.connected(machine, current);
    sandbox.stub(transport, 'currentDispatchAuthority').rejects(new Error('SQL current head unavailable'));
    await assert.rejects(invoke(), /delivery failed/);
    sinon.assert.notCalled(operations.forCurrentDispatch);
    sinon.assert.notCalled(operations.forDispatch);
    assert.equal(dispatched.length, 0);
  });

  it('refuses a captured fence for another session before the application reads accepted intent', async () => {
    await bridge.connected(machine, current);
    sandbox.stub(transport, 'currentDispatchAuthority').resolves({
      machine,
      connection: { machineId: machine.id, connectionId: randomUUID(), generation: 1 }
    });
    await assert.rejects(invoke(), /delivery failed/);
    sinon.assert.notCalled(operations.forCurrentDispatch);
    sinon.assert.notCalled(operations.forDispatch);
    assert.equal(dispatched.length, 0);
  });

  it('never falls back to the legacy ID-only dispatch reader when the fenced application read refuses', async () => {
    await bridge.connected(machine, current);
    operations.forCurrentDispatch.rejects(new Error('Current SQL fence unavailable'));
    await assert.rejects(invoke(), /delivery failed/);
    sinon.assert.calledOnce(operations.forCurrentDispatch);
    sinon.assert.notCalled(operations.forDispatch);
    assert.equal(dispatched.length, 0);
  });

  it('refuses expired physical-slot delivery before loading private operation authority', async () => {
    const socket = bridge.routedSocket(machine.id, current, machine.userId);
    socket.send(JSON.stringify({ id: randomUUID(), action: 'machine.operation', payload: { operationId: one.id }, deadlineAt: Date.now() - 1 }));
    await new Promise<void>(resolve => setImmediate(resolve));
    sinon.assert.notCalled(operations.forCurrentDispatch);
    assert.equal(dispatched.length, 0);
  });

});
