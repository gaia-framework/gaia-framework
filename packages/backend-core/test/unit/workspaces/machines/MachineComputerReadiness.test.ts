import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sinon from 'sinon';
import { MachineRouteUnavailableError } from '../../../../src/shared/domain/errors/MachineRouteUnavailableError.js';
import type { WorkspaceRun } from '../../../../src/shared/domain/models/workspaces/WorkspaceRun.js';
import type { Computer } from '../../../../src/shared/domain/models/workspaces/Computer.js';
import type { WorkspaceExecutionProfile } from '../../../../src/shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import type { ExecutionMachineIdentity } from '../../../../src/modules/workspaces/domain/models/machines/ExecutionMachineIdentity.js';
import type { MachineConnection } from '../../../../src/modules/workspaces/domain/models/machines/MachineConnection.js';
import type { MachineIdentityRepository } from '../../../../src/modules/workspaces/domain/ports/repositories/machines/MachineIdentityRepository.js';
import { MachineConnectionService } from '../../../../src/modules/workspaces/application/services/machines/MachineConnectionService.js';
import { MachineComputerConnectionResolver } from '../../../../src/modules/workspaces/application/services/machines/MachineComputerConnectionResolver.js';
import { MachineComputerComputeProvider } from '../../../../src/modules/workspaces/application/services/machines/MachineComputerComputeProvider.js';
import { MachineWorkspaceControlService } from '../../../../src/modules/workspaces/application/services/machines/MachineWorkspaceControlService.js';
import { WorkspaceRunRepositoryImpl } from '../../../../src/modules/workspaces/infrastructure/persistence/repositories/WorkspaceRunRepositoryImpl.js';
import { KnexComputerRepository } from '../../../../src/modules/workspaces/infrastructure/persistence/repositories/KnexComputerRepository.js';
import { WorkspaceMachineOperationService } from '../../../../src/modules/workspaces/application/services/machines/WorkspaceMachineOperationService.js';
import { RoutedMachineOperationDelivery } from '../../../../src/modules/workspaces/infrastructure/providers/machine/RoutedMachineOperationDelivery.js';
import { MachineWorkspaceRunnerProviderService } from '../../../../src/modules/workspaces/infrastructure/providers/machine/MachineWorkspaceRunnerProviderService.js';
import { approvePendingMachineCapacity, machineWorkspaceSpec } from '../../../../src/modules/workspaces/domain/models/machines/MachineCapacityRegistration.js';

describe('Machine Computer readiness authority', () => {
  const sandbox = sinon.createSandbox();
  let computer: Computer, machine: ExecutionMachineIdentity, connection: MachineConnection, profile: WorkspaceExecutionProfile;
  let identities: { findMachine: sinon.SinonStub }, connections: sinon.SinonStubbedInstance<MachineConnectionService>;
  let resolver: MachineComputerConnectionResolver;
  beforeEach(() => {
    const now = new Date();
    profile = {
      id: 'vm', revision: 'fixed', provider: 'docker', enabled: true,
      capabilities: { gui: false, durableStorage: true, symbolicLinks: true, storageKind: 'machine-ext4', isolation: 'dedicated-machine' },
      machine: {
        architecture: 'linux/amd64', supervisorImage: `sha256:${'a'.repeat(64)}`, workloadImage: `sha256:${'b'.repeat(64)}`,
        cpuMillis: 1000, memoryBytes: 536_870_912
      }
    };
    computer = {
      id: randomUUID(), userId: 'owner', name: 'Owned machine', status: 'stopped', revision: 0, assignmentGeneration: 2,
      placement: { profileId: profile.id, profileRevision: profile.revision, provider: profile.provider }, createdAt: now, updatedAt: now
    };
    machine = {
      id: randomUUID(), userId: computer.userId, computerId: computer.id, assignmentGeneration: 2, credentialEpoch: 3,
      publicKey: 'public', architecture: 'linux/amd64', agentVersion: 'fixture', status: 'enrolled', createdAt: now
    };
    connection = {
      machineId: machine.id, connectionId: randomUUID(), generation: 4, assignmentGeneration: 2, credentialEpoch: 3,
      createdAt: now, expiresAt: new Date(Date.now() + 60_000), observedAt: now,
      capacity: { availableCpuMillis: 1000, availableMemoryBytes: 536_870_912, storageReady: true }
    };
    identities = { findMachine: sandbox.stub().resolves(machine) };
    connections = sandbox.createStubInstance(MachineConnectionService);
    connections.findFresh.resolves(connection);
    connections.assertCurrent.resolves();
    resolver = new MachineComputerConnectionResolver({ resolvePlacement: () => profile, resolveAdmission: () => profile, list: () => [profile] },
      identities as unknown as MachineIdentityRepository, connections);
  });
  afterEach(() => sandbox.restore());

  it('uses the saved profile and rechecks persistent authority after reading the machine', async () => {
    assert.deepEqual(await resolver.resolve(computer), { profile, machine, connection });
    sinon.assert.calledOnceWithExactly(connections.findFresh, computer, 45_000);
    sinon.assert.calledOnceWithExactly(identities.findMachine, machine.id);
    sinon.assert.calledOnceWithExactly(connections.assertCurrent, machine, connection);
  });

  it('refuses a missing fresh observation or a concurrent connection takeover', async () => {
    connections.findFresh.resolves(null);
    await assert.rejects(resolver.resolve(computer), /observation/);
    sinon.assert.notCalled(identities.findMachine);
    connections.findFresh.resolves(connection);
    connections.assertCurrent.rejects(new Error('Connection replaced'));
    await assert.rejects(resolver.resolve(computer), /Connection replaced/);
  });

  describe('running desktop management renewal', () => {
    function desktop() {
      const clock = sandbox.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
      computer.status = 'ready';
      profile = {
        ...profile,
        capabilities: { ...profile.capabilities, gui: true },
        machine: { ...profile.machine!, guiProfile: 'gui-v1', memoryBytes: 2 * 1024 ** 3 },
      };
      const run: WorkspaceRun = {
        id: randomUUID(), userId: computer.userId, computerId: computer.id, parentRunId: randomUUID(),
        runnerId: randomUUID(), durable: true, gui: true, generation: 1, status: 'running',
        runnerProvider: profile.provider, runnerImage: profile.machine!.supervisorImage,
        placement: computer.placement, createdAt: new Date(),
      };
      const original = {
        machineId: machine.id, computerId: computer.id, userId: machine.userId,
        assignmentGeneration: machine.assignmentGeneration, credentialEpoch: machine.credentialEpoch,
        architecture: machine.architecture, publicKeySha256: 'a'.repeat(64),
        ensureOperationId: randomUUID(), ensureRequestDigest: 'b'.repeat(64),
      };
      const operations = sandbox.createStubInstance(WorkspaceMachineOperationService);
      operations.readGuiWaitIdentity.resolves(original);
      operations.hasRunningMachineEnsure.resolves(true);
      const spec = machineWorkspaceSpec(profile);
      const read = () => resolver.hasRunningEnsure(computer, run, spec, operations);

      return { clock, run, operations, original, read };
    }

    it('waits through the reconnect and first heartbeat before checking the original ensure once', async () => {
      const { clock, operations, read } = desktop();
      connections.findFresh.resolves(null);
      const pending = read();
      await clock.tickAsync(900);
      sinon.assert.notCalled(operations.hasRunningMachineEnsure);
      connections.findFresh.resolves(connection);
      await clock.tickAsync(500);

      assert.equal(await pending, true);
      sinon.assert.calledTwice(operations.readGuiWaitIdentity);
      sinon.assert.calledOnce(operations.hasRunningMachineEnsure);
      sinon.assert.notCalled(operations.prepare);
      sinon.assert.notCalled(connections.findManagement);
    });

    it('checks the replacement route if the first one closes during the fenced read', async () => {
      const { clock, operations, read } = desktop();
      const renewed = { ...connection, connectionId: randomUUID(), generation: connection.generation + 1 };
      connections.findFresh.onSecondCall().resolves(renewed);
      operations.hasRunningMachineEnsure.onFirstCall().rejects(new MachineRouteUnavailableError());
      const pending = read();
      await clock.tickAsync(150);

      assert.equal(await pending, true);
      sinon.assert.calledTwice(operations.hasRunningMachineEnsure);
      assert.equal(operations.hasRunningMachineEnsure.lastCall.args[1].connection, renewed);
    });

    it('bounds an offline wait without granting access from a saved allocation', async () => {
      const { clock, operations, read } = desktop();
      connections.findFresh.resolves(null);
      const pending = assert.rejects(read(), MachineRouteUnavailableError);
      await clock.tickAsync(2_500);
      await pending;

      sinon.assert.notCalled(operations.hasRunningMachineEnsure);
      assert.ok(connections.findFresh.callCount < 12);
      assert.equal(clock.countTimers(), 0);
    });

    for (const changed of ['credential', 'assignment', 'ensure', 'revoked', 'expired'] as const) {
      it(`rejects a changed desktop while waiting (${changed})`, async () => {
        const { clock, run, operations, original, read } = desktop();
        connections.findFresh.onFirstCall().resolves(null);
        if (changed === 'credential') connections.findFresh.onSecondCall().resolves({ ...connection, credentialEpoch: 4 });
        if (changed === 'assignment') operations.readGuiWaitIdentity.onSecondCall().resolves({ ...original, assignmentGeneration: 3 });
        if (changed === 'ensure') operations.readGuiWaitIdentity.onSecondCall().resolves({ ...original, ensureOperationId: randomUUID() });
        if (changed === 'revoked') operations.readGuiWaitIdentity.onSecondCall().resolves(null);
        if (changed === 'expired') run.expiresAt = new Date(Date.now() + 50);
        const pending = read();
        await clock.tickAsync(150);

        assert.equal(await pending, false);
        sinon.assert.notCalled(operations.hasRunningMachineEnsure);
      });
    }

    it('never retries a rejected ensure or unrelated authority error', async () => {
      const { operations, read } = desktop();
      operations.hasRunningMachineEnsure.resolves(false);
      assert.equal(await read(), false);
      operations.hasRunningMachineEnsure.rejects(new Error('revoked'));
      await assert.rejects(read(), /revoked/);

      sinon.assert.calledTwice(operations.hasRunningMachineEnsure);
      sinon.assert.notCalled(operations.readGuiWaitIdentity);
    });
  });

  it('keeps one owner Start open while its first heartbeat arrives, then applies the observed profile budget', async () => {
    computer.status = 'starting';
    const operationId = randomUUID(), native = sandbox.stub().resolves(false);
    resolver = new MachineComputerConnectionResolver({ resolvePlacement: () => profile, resolveAdmission: () => profile, list: () => [profile] },
      identities as unknown as MachineIdentityRepository, connections, { assertNativeReady: native });
    connections.findReadinessCandidate.resolves(connection);
    connections.findLegacyStartObservation.onFirstCall().resolves('awaiting-first-observation');
    connections.findLegacyStartObservation.onSecondCall().resolves(connection);
    const compute = new MachineComputerComputeProvider(resolver);
    await compute.ensureReady(computer, operationId);
    sinon.assert.calledOnce(connections.findReadinessCandidate);
    sinon.assert.alwaysCalledWithExactly(connections.findLegacyStartObservation, computer, connection, operationId);
    sinon.assert.calledTwice(connections.findLegacyStartObservation);
    sinon.assert.notCalled(connections.findFresh);
    connections.findLegacyStartObservation.resolves({ ...connection, capacity: { ...connection.capacity!, availableCpuMillis: 0 } });
    await assert.rejects(compute.ensureReady(computer, operationId), /insufficient observed capacity/);
    native.rejects(new Error('Native authority unavailable'));
    await assert.rejects(compute.ensureReady(computer, operationId), /Native authority unavailable/);
    assert.equal(connections.findLegacyStartObservation.callCount, 3);
  });

  for (const [name, change] of Object.entries({
    owner: { userId: 'other' }, computer: { computerId: randomUUID() },
    assignment: { assignmentGeneration: 1 }, credential: { credentialEpoch: 2 }, revoked: { status: 'revoked' as const },
    architecture: { architecture: 'linux/arm64' as const }
  })) {
    it(`refuses changed ${name} authority before admitting work`, async () => {
      identities.findMachine.resolves({ ...machine, ...change });
      await assert.rejects(resolver.resolve(computer), /assignment|architecture/);
      sinon.assert.notCalled(connections.assertCurrent);
    });
  }

  it('never turns a deleted Computer or ordinary local profile into machine readiness', async () => {
    await assert.rejects(resolver.resolve({ ...computer, status: 'deleted' }), /placement/);
    profile = { ...profile, machine: undefined };
    await assert.rejects(resolver.resolve(computer), /placement/);
    sinon.assert.notCalled(connections.findFresh);
  });

  it('uses a separately named current management channel without promoting zero readiness to admission', async () => {
    const closed = { ...connection, capacity: { availableCpuMillis: 0, availableMemoryBytes: 0, storageReady: false } };
    connections.findFresh.resolves(null);
    connections.findManagement.resolves(closed);
    assert.deepEqual(await resolver.resolveManagement(computer), { profile, machine, connection: closed });
    sinon.assert.calledOnceWithExactly(connections.findManagement, computer, 45000);
    sinon.assert.calledOnceWithExactly(connections.assertCurrent, machine, closed);
    await assert.rejects(new MachineComputerComputeProvider(resolver).ensureReady(computer), /observation/);
  });
  it('management resolution still rejects foreign assignments and rechecks replacement after awaited machine lookup', async () => {
    connections.findManagement.resolves(connection);
    identities.findMachine.resolves({ ...machine, assignmentGeneration: 1 });
    await assert.rejects(resolver.resolveManagement(computer), /assignment/);
    sinon.assert.notCalled(connections.assertCurrent);
    identities.findMachine.resolves(machine);
    connections.assertCurrent.rejects(new Error('SYNTHETIC_REPLACED_CHANNEL'));
    await assert.rejects(resolver.resolveManagement(computer), /SYNTHETIC_REPLACED_CHANNEL/);
  });
  it('business observe stop and delete use management resolution while ensure stays admission-only', async () => {
    const closed = { ...connection, capacity: { availableCpuMillis: 0, availableMemoryBytes: 0, storageReady: false } };
    connections.findFresh.resolves(null);
    connections.findManagement.resolves(closed);
    const runs = sandbox.createStubInstance(WorkspaceRunRepositoryImpl), computers = sandbox.createStubInstance(KnexComputerRepository);
    const operations = sandbox.createStubInstance(WorkspaceMachineOperationService), delivery = sandbox.createStubInstance(RoutedMachineOperationDelivery);
    const lease = { workspaceId: randomUUID(), owner: randomUUID(), generation: 1 }, now = new Date();
    runs.findById.resolves({
      id: lease.workspaceId, userId: computer.userId, computerId: computer.id, durable: true,
      generation: 1, status: 'starting', runnerProvider: profile.provider, runnerImage: 'synthetic', placement: computer.placement, createdAt: now
    });
    computers.findOwned.resolves(computer);
    operations.prepare.callsFake(async operation => ({ operation, state: 'prepared' as const, createdAt: now, updatedAt: now }));
    delivery.invoke.callsFake(async operation => ({ operationId: operation.id, requestDigest: operation.requestDigest, state: 'outcome_unknown' as const }));
    const control = new MachineWorkspaceControlService(runs, computers, resolver, operations, delivery);
    for (const kind of ['workspace.observe', 'workspace.stop', 'workspace.delete'] as const) {
      await control.execute(profile, { lease }, kind, 1);
      assert.equal(operations.prepare.lastCall.args[0].kind, kind);
      assert.equal(delivery.invoke.lastCall.args[0].kind, kind);
    }
    sinon.assert.calledThrice(connections.findManagement);
    sinon.assert.calledThrice(connections.assertCurrent);
    sinon.assert.calledThrice(operations.prepare);
    sinon.assert.calledThrice(delivery.invoke);
    await assert.rejects(control.execute(profile, { lease }, 'workspace.ensure', 1), /observation/);
    sinon.assert.calledThrice(operations.prepare);
    sinon.assert.calledThrice(delivery.invoke);
    sinon.assert.calledOnce(connections.findFresh);
    const storage = { workspace: `gaia-workspace-${lease.workspaceId}`, state: `gaia-workspace-state-${lease.workspaceId}` };
    runs.findById.resolves({
      id: lease.workspaceId, userId: computer.userId, computerId: computer.id, durable: true,
      generation: 1, status: 'deleting', runnerProvider: profile.provider, runnerImage: 'synthetic', placement: computer.placement,
      storageId: storage.workspace, stateStorageId: storage.state, createdAt: now
    });
    const provider = new MachineWorkspaceRunnerProviderService(profile, control, 'synthetic');
    // The real provider must reach the management channel but must not claim an unknown resource was deleted.
    await assert.rejects(provider.deleteStorage(storage, undefined, { lease }), /deletion is unconfirmed/);
    assert.equal(delivery.invoke.lastCall.args[0].kind, 'workspace.delete');
    assert.equal(operations.prepare.callCount, 4);
    assert.equal(delivery.invoke.callCount, 4);
    sinon.assert.calledOnce(connections.findFresh);
    await assert.rejects(provider.deleteStorage({ ...storage, workspace: 'foreign-storage' }, undefined, { lease }), /storage binding conflicts/);
    assert.equal(operations.prepare.callCount, 4);
    assert.equal(delivery.invoke.callCount, 4);
    await assert.rejects(provider.prepareStorage(storage, undefined, { lease }), /observation/);
    assert.equal(operations.prepare.callCount, 4);
    assert.equal(delivery.invoke.callCount, 4);
  });
  it('requires storage and capacity while a logical stop never stops the machine connection', async () => {
    const compute = new MachineComputerComputeProvider(resolver);
    await compute.ensureReady(computer);
    for (const capacity of [undefined, { ...connection.capacity!, storageReady: false },
      { ...connection.capacity!, availableCpuMillis: 999 }, { ...connection.capacity!, availableMemoryBytes: 536_870_911 }]) {
      connections.findFresh.resolves({ ...connection, capacity });
      await assert.rejects(compute.ensureReady(computer), /capacity/);
    }
    connections.findFresh.resetHistory();
    await compute.stop(computer);
    sinon.assert.notCalled(connections.findFresh);
    sinon.assert.notCalled(connections.disconnect);
  });

  it('emits GUI only from the exact saved private policy and never falls back to native management', async () => {
    profile = {
      ...profile, capabilities: { ...profile.capabilities, gui: true }, machine: {
        ...profile.machine!, guiProfile: 'gui-v1', memoryBytes: 2 * 1024 ** 3,
      }
    };
    const runs = sandbox.createStubInstance(WorkspaceRunRepositoryImpl), computers = sandbox.createStubInstance(KnexComputerRepository);
    const operations = sandbox.createStubInstance(WorkspaceMachineOperationService), delivery = sandbox.createStubInstance(RoutedMachineOperationDelivery);
    const lease = { workspaceId: randomUUID(), owner: randomUUID(), generation: 1 }, now = new Date();
    runs.findById.resolves({
      id: lease.workspaceId, userId: computer.userId, computerId: computer.id, durable: true,
      gui: true, generation: 1, status: 'starting', runnerProvider: profile.provider, runnerImage: profile.machine!.supervisorImage,
      placement: computer.placement, createdAt: now
    });
    computers.findOwned.resolves(computer);
    operations.prepare.callsFake(async operation => ({ operation, state: 'prepared' as const, createdAt: now, updatedAt: now }));
    delivery.invoke.callsFake(async operation => ({ operationId: operation.id, requestDigest: operation.requestDigest, state: 'running' as const }));
    const control = new MachineWorkspaceControlService(runs, computers, resolver, operations, delivery);
    await control.execute(profile, { lease }, 'workspace.ensure', 1);
    const command = operations.prepare.firstCall.args[0];
    assert.equal(command.kind, 'workspace.ensure');
    if (command.kind === 'workspace.ensure') {
      assert.equal(command.spec.gui, true);
      assert.equal(command.spec.memoryBytes, 2 * 1024 ** 3);
      assert.equal(command.binding.computerId, computer.id);
      assert.equal(command.binding.machineId, machine.id);
    }
    const provider = new MachineWorkspaceRunnerProviderService(profile, control, 'headless-alias', undefined, 'gui-alias');
    assert.equal(await provider.resolveImage('gui-alias'), profile.machine!.supervisorImage);
    await assert.rejects(provider.resolveImage('unapproved-alias'), /not authorized/);
    const running = {
      id: lease.workspaceId, userId: computer.userId, computerId: computer.id, durable: true,
      gui: true, generation: 1, status: 'running' as const, parentRunId: randomUUID(), runnerId: 'original',
      runnerProvider: profile.provider, runnerImage: profile.machine!.supervisorImage, placement: computer.placement, createdAt: now
    };
    computer.status = 'draining';
    operations.hasRunningMachineEnsure.resolves(true);
    await control.requireGuiAccess(running, profile);
    assert.equal(command.kind, 'workspace.ensure');
    const authority = { profile, machine, connection };
    sinon.assert.calledOnceWithExactly(operations.hasRunningMachineEnsure, running, authority, command.spec);
    operations.hasRunningMachineEnsure.resolves(false);
    await assert.rejects(control.requireGuiAccess(running, profile), /Original private GUI ensure/);
    await assert.rejects(control.requireGuiAccess(running, { ...profile, enabled: false }), /unavailable/);
    connections.findFresh.resolves(null);
    connections.findManagement.resolves(connection);
    for (const kind of ['workspace.observe', 'workspace.stop', 'workspace.delete'] as const) {
      await assert.rejects(control.execute(profile, { lease }, kind, 1), /observation/);
    }
    sinon.assert.notCalled(connections.findManagement);
    sinon.assert.calledOnce(delivery.invoke);
    assert.throws(() => approvePendingMachineCapacity(computer.userId, computer, profile, {
      policyId: randomUUID(), computerId: computer.id,
      machineId: machine.id, assignmentGeneration: computer.assignmentGeneration, expectedComputerRevision: computer.revision,
      configDigest: 'a'.repeat(64), total: { cpuMillis: 1000, memoryBytes: 2 * 1024 ** 3 }
    }), /unavailable/);
  });
});
