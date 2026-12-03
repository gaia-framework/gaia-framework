import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { machineCapacitySpecDigest } from '@gaia-framework/workspace-machine-protocol';
import { MachineCapacityRegistrationService } from '../../../../../src/modules/workspaces/application/services/machines/MachineCapacityRegistrationService.js';
import { KnexComputerRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/KnexComputerRepository.js';
import { KnexMachineCapacityRegistrationRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexMachineCapacityRegistrationRepository.js';
import { WorkspaceExecutionProfileRegistry } from '../../../../../src/modules/workspaces/domain/policies/WorkspaceExecutionProfileRegistry.js';
import type { Computer } from '../../../../../src/shared/domain/models/workspaces/Computer.js';
import type { WorkspaceExecutionProfile } from '../../../../../src/shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';

const computerId = '00000000-0000-4000-8000-000000000001', machineId = '00000000-0000-4000-8000-000000000002';
const policyId = '00000000-0000-4000-8000-000000000003', userId = 'synthetic-capacity-owner';
const machine = {
  architecture: 'linux/amd64' as const, supervisorImage: 'sha256:' + 'a'.repeat(64),
  workloadImage: 'sha256:' + 'b'.repeat(64), cpuMillis: 1000, memoryBytes: 536870912
};
const profile: WorkspaceExecutionProfile = {
  id: 'fixture', revision: 'one', provider: 'docker', enabled: true, machine,
  capabilities: { gui: false, durableStorage: true, symbolicLinks: true, storageKind: 'machine-ext4', isolation: 'dedicated-machine' }
};
function request() {
  return {
    policyId, computerId, machineId, assignmentGeneration: 1, expectedComputerRevision: 2,
    configDigest: 'c'.repeat(64), total: { cpuMillis: 2000, memoryBytes: 1073741824 }
  };
}

function computer(): Computer {
  return {
    id: computerId, userId, name: 'Synthetic', placement: { provider: 'docker', profileId: 'fixture', profileRevision: 'one' },
    status: 'ready', revision: 2, assignmentGeneration: 1, createdAt: new Date(0), updatedAt: new Date(0)
  };
}

describe('Owner-approved pending machine capacity registration (no activation)', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());
  function subject(saved: Computer | null = computer(), configured: WorkspaceExecutionProfile = profile) {
    const computers = sandbox.createStubInstance(KnexComputerRepository);
    const registrations = sandbox.createStubInstance(KnexMachineCapacityRegistrationRepository);
    computers.findOwned.resolves(saved);
    registrations.registerPending.callsFake(async approval => ({
      id: approval.policy.id, phase: 'pending',
      admission: 'closed-prerequisites', inventoryVerified: false, approval, createdAt: new Date(0)
    }));
    const profiles = new WorkspaceExecutionProfileRegistry([configured], configured.id);

    return { computers, registrations, service: new MachineCapacityRegistrationService(computers, profiles, registrations) };
  }
  it('derives placement/spec from saved policy and returns explicitly unverified closed approval', async () => {
    const f = subject(), input = request(), before = structuredClone(input);
    const result = await f.service.approvePending(userId, input);
    sinon.assert.calledOnceWithExactly(f.computers.findOwned, computerId, userId);
    sinon.assert.calledOnce(f.registrations.registerPending);
    assert.deepEqual(result.approval.policy.assignment, { computerId, machineId, userId, assignmentGeneration: 1 });
    assert.deepEqual(result.approval.policy.placement, { profileId: 'fixture', profileRevision: 'one' });
    assert.equal(result.approval.policy.approvedSpecDigest, machineCapacitySpecDigest({
      supervisorImage: machine.supervisorImage,
      workloadImage: machine.workloadImage, gui: false, cpuMillis: machine.cpuMillis, memoryBytes: machine.memoryBytes
    }));
    assert.equal(result.phase, 'pending');
    assert.equal(result.admission, 'closed-prerequisites');
    assert.equal(result.inventoryVerified, false);
    assert.deepEqual(input, before);
  });
  it('refuses a nonowned Computer before any registration', async () => {
    const f = subject(null);
    await assert.rejects(f.service.approvePending('foreign', request()), /Pending machine capacity/);
    sinon.assert.notCalled(f.registrations.registerPending);
  });
  it('does not accept an actor or report/active policy through the request body', async () => {
    const f = subject();
    await assert.rejects(f.service.approvePending(userId, { ...request(), approvedBy: userId, admission: 'active', report: {} }));
    sinon.assert.notCalled(f.computers.findOwned);
    sinon.assert.notCalled(f.registrations.registerPending);
  });
  it('refuses a stale Computer revision', async () => {
    const f = subject();
    await assert.rejects(f.service.approvePending(userId, { ...request(), expectedComputerRevision: 1 }));
    sinon.assert.notCalled(f.registrations.registerPending);
  });
  it('refuses an old assignment generation', async () => {
    const f = subject();
    await assert.rejects(f.service.approvePending(userId, { ...request(), assignmentGeneration: 2 }));
    sinon.assert.notCalled(f.registrations.registerPending);
  });
  it('refuses an unchanged caller policy when the actual saved profile revision differs', async () => {
    const f = subject({ ...computer(), placement: { provider: 'docker', profileId: 'fixture', profileRevision: 'old' } });
    await assert.rejects(f.service.approvePending(userId, request()));
    sinon.assert.notCalled(f.registrations.registerPending);
  });
  it('does not approve an ordinary local Docker profile as a managed machine', async () => {
    const local = { ...profile };
    delete local.machine;
    const f = subject(computer(), local);
    await assert.rejects(f.service.approvePending(userId, request()));
    sinon.assert.notCalled(f.registrations.registerPending);
  });
  it('refuses TOTAL too small for the actual configured machine spec', async () => {
    const f = subject();
    await assert.rejects(f.service.approvePending(userId, { ...request(), total: { cpuMillis: 500, memoryBytes: 1073741824 } }));
    sinon.assert.notCalled(f.registrations.registerPending);
  });
  it('refuses a nonfinite or unbounded budget before loading ownership', async () => {
    const f = subject();
    await assert.rejects(f.service.approvePending(userId, { ...request(), total: { cpuMillis: Infinity, memoryBytes: 1e30 } }));
    sinon.assert.notCalled(f.computers.findOwned);
    sinon.assert.notCalled(f.registrations.registerPending);
  });
  it('actual repository refuses a non-PostgreSQL owner rather than offering weaker registration', async () => {
    const f = subject(), approved = await f.service.approvePending(userId, request());
    const unsupported = { client: { config: { client: 'sqlite3' } } } as unknown as ConstructorParameters<typeof KnexMachineCapacityRegistrationRepository>[0];
    const repository = new KnexMachineCapacityRegistrationRepository(unsupported);
    assert.throws(() => repository.registerPending(approved.approval), /Pending machine capacity/);
  });
  it('propagates registration failure without fabricating an active or legacy-ready result', async () => {
    const f = subject(), failure = new Error('SYNTHETIC_DATABASE_FAILURE');
    f.registrations.registerPending.rejects(failure);
    await assert.rejects(f.service.approvePending(userId, request()), error => error === failure);
    sinon.assert.calledOnce(f.registrations.registerPending);
  });
});
