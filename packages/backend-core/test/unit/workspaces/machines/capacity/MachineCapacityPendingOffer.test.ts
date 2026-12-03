import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sinon from 'sinon';
import { machineCapacityPolicyDigest, type PendingMachineCapacityHandoff } from '@gaia-framework/workspace-machine-protocol';
import { MachineCapacityRegistrationService } from '../../../../../src/modules/workspaces/application/services/machines/MachineCapacityRegistrationService.js';
import { KnexComputerRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/KnexComputerRepository.js';
import { WorkspaceExecutionProfileRegistry } from '../../../../../src/modules/workspaces/domain/policies/WorkspaceExecutionProfileRegistry.js';
import { PendingMachineCapacityUnavailableError } from '../../../../../src/modules/workspaces/domain/models/machines/MachineCapacityRegistration.js';
import type { ExecutionMachineIdentity } from '../../../../../src/modules/workspaces/domain/models/machines/ExecutionMachineIdentity.js';

describe('Approved pending offer preparation application owner', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());
  function fixture() {
    const machine: ExecutionMachineIdentity = {
      id: randomUUID(), userId: 'owner', computerId: randomUUID(), assignmentGeneration: 1,
      credentialEpoch: 1, publicKey: 'SYNTHETIC_UNUSED_PUBLIC_KEY', architecture: 'linux/amd64', agentVersion: 'fixture', status: 'enrolled', createdAt: new Date()
    };
    const connection = { machineId: machine.id, connectionId: randomUUID(), generation: 1 };
    const policy = {
      version: 1 as const, id: randomUUID(), revision: 1, assignment: {
        machineId: machine.id, computerId: machine.computerId,
        userId: machine.userId, assignmentGeneration: machine.assignmentGeneration
      }, configDigest: 'a'.repeat(64),
      total: { cpuMillis: 2000, memoryBytes: 1073741824 }, placement: { profileId: 'fixture', profileRevision: 'one' }, approvedSpecDigest: 'b'.repeat(64)
    };
    const handoff: PendingMachineCapacityHandoff = { version: 1, registrationId: policy.id, policy, policyDigest: machineCapacityPolicyDigest(policy) };
    const computers = sandbox.createStubInstance(KnexComputerRepository), profiles = sandbox.createStubInstance(WorkspaceExecutionProfileRegistry);
    const registrations = {
      registerPending: sandbox.stub(), findPendingHandoff: sandbox.stub(),
      capturePendingLegacyHolds: sandbox.stub(), preparePendingHandoff: sandbox.stub()
    };
    const service = new MachineCapacityRegistrationService(computers, profiles, registrations);

    return { service, registrations, computers, profiles, machine, connection, handoff };
  }
  it('routes the current authenticated OFFER to atomic preparation without separately capturing or approving', async () => {
    const f = fixture();
    f.registrations.preparePendingHandoff.resolves(f.handoff);
    assert.equal(await f.service.prepareForConnection(f.machine, f.connection), f.handoff);
    sinon.assert.calledOnceWithExactly(f.registrations.preparePendingHandoff, f.machine, f.connection);
    sinon.assert.notCalled(f.registrations.findPendingHandoff);
    sinon.assert.notCalled(f.registrations.capturePendingLegacyHolds);
    sinon.assert.notCalled(f.registrations.registerPending);
    sinon.assert.notCalled(f.computers.findOwned);
    sinon.assert.notCalled(f.profiles.resolvePlacement);
  });
  it('refuses an old adapter without preparation instead of falling back to a reader or independent capture', async () => {
    const f = fixture();
    const adapter = {
      registerPending: f.registrations.registerPending, findPendingHandoff: f.registrations.findPendingHandoff,
      capturePendingLegacyHolds: f.registrations.capturePendingLegacyHolds
    };
    const service = new MachineCapacityRegistrationService(f.computers, f.profiles, adapter);
    await assert.rejects(async () => service.prepareForConnection(f.machine, f.connection), PendingMachineCapacityUnavailableError);
    sinon.assert.notCalled(adapter.findPendingHandoff);
    sinon.assert.notCalled(adapter.capturePendingLegacyHolds);
  });
  it('keeps acknowledgement lookup pure and preserves genuine registration absence', async () => {
    const f = fixture();
    f.registrations.findPendingHandoff.resolves(null);
    assert.equal(await f.service.pendingForConnection(f.machine, f.connection), null);
    sinon.assert.calledOnceWithExactly(f.registrations.findPendingHandoff, f.machine, f.connection);
    sinon.assert.notCalled(f.registrations.preparePendingHandoff);
    sinon.assert.notCalled(f.registrations.capturePendingLegacyHolds);
  });
  it('does not turn a generic database preparation failure into an available or typed accepted result', async () => {
    const f = fixture(), fault = new Error('synthetic generic database failure');
    f.registrations.preparePendingHandoff.rejects(fault);
    await assert.rejects(f.service.prepareForConnection(f.machine, f.connection), error => error === fault);
    sinon.assert.notCalled(f.registrations.findPendingHandoff);
    sinon.assert.notCalled(f.registrations.capturePendingLegacyHolds);
  });
});
