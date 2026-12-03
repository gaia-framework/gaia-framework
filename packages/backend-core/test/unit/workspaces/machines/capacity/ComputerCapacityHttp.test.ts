import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import sinon from 'sinon';
import { ComputersController } from '../../../../../src/modules/workspaces/infrastructure/api/computers/ComputersController.js';
import { ComputersRouter } from '../../../../../src/modules/workspaces/infrastructure/api/computers/ComputersRouter.js';
import { computerCapacityPendingReceiptSchema, computerCapacityStatusSchema } from '../../../../../src/modules/workspaces/infrastructure/api/computers/openapi/ComputersSchemas.openapi.js';
import { MachineCapacityRegistrationService } from '../../../../../src/modules/workspaces/application/services/machines/MachineCapacityRegistrationService.js';
import { ComputerAppServiceImpl } from '../../../../../src/modules/workspaces/application/services/computers/ComputerAppServiceImpl.js';
import { KnexComputerRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/KnexComputerRepository.js';
import { KnexMachineCapacityRegistrationRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexMachineCapacityRegistrationRepository.js';
import { KnexMachineInitialArmDispositionRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexMachineInitialArmDispositionRepository.js';
import { nativeInitialDispositionExample, nativeInitialDispositionRequestExample }
  from '../../../../../src/modules/workspaces/infrastructure/api/computers/openapi/NativeInitialDispositionExamples.openapi.js';
import {
  NativeInitialArmDispositionSchema, PendingMachineCapacityHandoffSchema, machineCapacityPolicyDigest,
  nativeInitialDispositionDigest, parseMachineChannelAgentFrame, parseMachineChannelServerFrame
} from '@gaia-framework/workspace-machine-protocol';
import { pendingCapacityUnavailable } from '../../../../../src/modules/workspaces/domain/models/machines/MachineCapacityRegistration.js';
import { WorkspaceExecutionProfileRegistry } from '../../../../../src/modules/workspaces/domain/policies/WorkspaceExecutionProfileRegistry.js';
import { ComputerLifecycleError } from '../../../../../src/modules/workspaces/domain/errors/ComputerLifecycleError.js';
import type { OwnedMachineCapacityStatus } from '../../../../../src/modules/workspaces/domain/ports/repositories/machines/capacity/MachineCapacityRegistrationRepository.js';
import type { Computer } from '../../../../../src/shared/domain/models/workspaces/Computer.js';
import type { WorkspaceExecutionProfile } from '../../../../../src/shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';

const computerId = '11d66f36-9ba9-4aa5-8f52-e5c9951f5822', machineId = '423914db-fdac-4ba1-afd8-b2b553dfd277';
const policyId = 'ccf42488-72cb-4292-bcf3-c3817ee43cc3', owner = 'capacity-owner';
const input = {
  policyId, machineId, assignmentGeneration: 3, expectedComputerRevision: 7,
  configDigest: 'a'.repeat(64), total: { cpuMillis: 2000, memoryBytes: 2147483648 }
};
const profile: WorkspaceExecutionProfile = {
  id: 'dedicated', revision: 'approved-revision', provider: 'docker', enabled: true,
  capabilities: { gui: false, durableStorage: true, symbolicLinks: true, storageKind: 'machine-ext4', isolation: 'dedicated-machine' },
  machine: {
    architecture: 'linux/amd64', supervisorImage: `sha256:${'a'.repeat(64)}`, workloadImage: `sha256:${'b'.repeat(64)}`,
    cpuMillis: 1000, memoryBytes: 1073741824
  }
};
const computer: Computer = {
  id: computerId, userId: owner, name: 'Owned capacity fixture',
  placement: { profileId: profile.id, profileRevision: profile.revision, provider: 'docker' }, status: 'stopped',
  revision: 7, assignmentGeneration: 3, createdAt: new Date(0), updatedAt: new Date(0)
};

/** Real router/controller/application boundaries; controlled auth is not issued-token or CSRF qualification. */
describe('Computers owner closed-capacity HTTP contract', () => {
  const sandbox = sinon.createSandbox();
  let server: Server | undefined, port: number;
  let registrations: sinon.SinonStubbedInstance<KnexMachineCapacityRegistrationRepository>;
  let dispositions: sinon.SinonStubbedInstance<KnexMachineInitialArmDispositionRepository>;

  async function start(bound = true, selected = profile) {
    const computers = sandbox.createStubInstance(ComputerAppServiceImpl);
    computers.inspect.callsFake(async (user, id) => {
      if (user !== owner || id !== computerId) throw new ComputerLifecycleError('computer_not_found', 'Computer not found');
      return computer;
    });
    const repository = sandbox.createStubInstance(KnexComputerRepository);
    repository.findOwned.callsFake(async (id, user) => user === owner && id === computerId ? computer : null);
    registrations = sandbox.createStubInstance(KnexMachineCapacityRegistrationRepository);
    dispositions = sandbox.createStubInstance(KnexMachineInitialArmDispositionRepository);
    dispositions.approveOwned.resolves(nativeInitialDispositionExample);
    registrations.registerPending.callsFake(async approval => ({
      id: approval.policy.id, phase: 'pending',
      admission: 'closed-prerequisites', inventoryVerified: false, approval, createdAt: new Date(0)
    }));
    const projection: OwnedMachineCapacityStatus = {
      version: 1, computerId, machineId, assignmentGeneration: 3,
      status: 'unregistered', policy: null, activationGeneration: null, held: { generations: '0', cpuMillis: '0', memoryBytes: '0' }
    };
    registrations.inspectOwnedStatus.resolves(projection);
    const capacity = new MachineCapacityRegistrationService(repository,
      new WorkspaceExecutionProfileRegistry([selected], selected.id), registrations, dispositions);
    const app = express();
    app.use(express.json());
    app.use('/api/v1/computers', new ComputersRouter(new ComputersController(computers, bound ? capacity : undefined), {
      authenticate(req, res, next) {
        const user = req.headers['x-test-owner'];
        if (typeof user !== 'string' || !user) {
          res.status(401).json({ code: 'unauthorized' });
          return;
        }
        Object.assign(req, { userId: user });
        next();
      },
    }).router);
    server = createServer(app);
    await new Promise<void>((resolve, reject) => {
      server!.once('error', reject);
      server!.listen(0, '127.0.0.1', resolve);
    });
    port = (server.address() as AddressInfo).port;
  }
  afterEach(async () => {
    if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    server = undefined;
    sandbox.restore();
  });
  function send(method: 'GET' | 'POST', body?: unknown, user: string | undefined = owner, id = computerId, suffix = '') {
    return new Promise<{ status: number; cache: string | undefined; body: unknown }>((resolve, reject) => {
      const encoded = body === undefined ? undefined : JSON.stringify(body);
      const req = request({
        hostname: '127.0.0.1', port, path: `/api/v1/computers/${id}/capacity${suffix}`, method, agent: false,
        headers: { ...(user ? { 'x-test-owner': user } : {}), ...(encoded ? { 'Content-Type': 'application/json' } : {}) }
      }, res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(Buffer.from(chunk)));
        res.once('error', reject);
        res.once('end', () => {
          try { resolve({ status: res.statusCode!, cache: res.headers['cache-control'], body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); }
          catch (error) { reject(error); }
        });
      });
      req.once('error', reject);
      req.end(encoded);
    });
  }

  it('routes explicit owner initial-arm disposition through the existing authentication and application owner check', async () => {
    await start();
    const result = await send('POST', nativeInitialDispositionRequestExample, owner, computerId, '/initial-dispositions');
    assert.equal(result.status, 200);
    assert.equal(result.cache, 'no-store');
    assert.deepEqual(NativeInitialArmDispositionSchema.parse(result.body), nativeInitialDispositionExample);
    sinon.assert.calledOnceWithExactly(dispositions.approveOwned, owner, computerId, nativeInitialDispositionRequestExample, profile);
    sinon.assert.notCalled(registrations.registerPending);
  });
  it('does not expose or mutate a foreign initial disposition, and rejects untyped owner authority or changed arm provenance', async () => {
    await start();
    const foreign = await send('POST', nativeInitialDispositionRequestExample, 'another-owner', computerId, '/initial-dispositions');
    assert.equal(foreign.status, 404);
    sinon.assert.notCalled(dispositions.approveOwned);
    for (const body of [{ ...nativeInitialDispositionRequestExample, approvedBy: 'another-owner' },
    { ...nativeInitialDispositionRequestExample, original: { ...nativeInitialDispositionRequestExample.original, headerSha256: 'f'.repeat(64) } }]) {
      assert.equal((await send('POST', body, owner, computerId, '/initial-dispositions')).status, 400);
    }
    sinon.assert.notCalled(dispositions.approveOwned);
    dispositions.approveOwned.rejects(pendingCapacityUnavailable());
    assert.equal((await send('POST', nativeInitialDispositionRequestExample, owner, computerId, '/initial-dispositions')).status, 409);
  });
  it('strictly binds authenticated v3 disposition frames and replacement handoff without changing ordinary initial handoff', () => {
    const saved = nativeInitialDispositionExample, original = saved.original.header.current;
    const connection = { machineId: saved.assignment.machineId, connectionId: original.connectionId, generation: original.connectionGeneration + 1 };
    const credential = { connection, credentialEpoch: saved.machineIdentity.credentialEpoch, assignment: saved.assignment, credential: 'SYNTHETIC_CREDENTIAL'.repeat(3) };
    const request = { version: 3, id: '00000000-0000-4000-8000-000000000301', kind: 'machine.native-initial-disposition.request', ...credential, recoveryId: saved.recoveryId };
    assert.equal(parseMachineChannelAgentFrame(JSON.stringify(request)).kind, request.kind);
    assert.throws(() => parseMachineChannelAgentFrame(JSON.stringify({ ...request, disposition: saved })));
    const response = {
      version: 3, id: '00000000-0000-4000-8000-000000000302', kind: 'machine.native-initial-disposition', requestId: request.id,
      connection, credentialEpoch: credential.credentialEpoch, disposition: saved
    };
    assert.equal(parseMachineChannelServerFrame(JSON.stringify(response)).kind, response.kind);
    assert.throws(() => parseMachineChannelServerFrame(JSON.stringify({ ...response, disposition: { ...saved, requestSha256: 'f'.repeat(64) } })));
    assert.match(nativeInitialDispositionDigest(saved), /^[a-f0-9]{64}$/);
    const handoff = {
      version: 1, registrationId: saved.nextPolicy.id, policy: saved.nextPolicy,
      policyDigest: machineCapacityPolicyDigest(saved.nextPolicy), initialDisposition: saved
    };
    assert.deepEqual(PendingMachineCapacityHandoffSchema.parse(handoff).initialDisposition, saved);
    assert.throws(() => PendingMachineCapacityHandoffSchema.parse({
      ...handoff, policy: saved.priorPolicy,
      registrationId: saved.priorPolicy.id, policyDigest: machineCapacityPolicyDigest(saved.priorPolicy)
    }));
    const ordinary = { version: 1, registrationId: saved.priorPolicy.id, policy: saved.priorPolicy, policyDigest: machineCapacityPolicyDigest(saved.priorPolicy) };
    assert.deepEqual(PendingMachineCapacityHandoffSchema.parse(ordinary), ordinary);
  });

  it('serializes only the original closed approval through the real owner application service', async () => {
    await start();
    const result = await send('POST', input);
    assert.equal(result.status, 200);
    assert.equal(result.cache, 'no-store');
    const receipt = computerCapacityPendingReceiptSchema.parse(result.body);
    assert.equal(receipt.policyId, policyId);
    assert.equal(receipt.phase, 'pending');
    assert.equal(receipt.admission, 'closed-prerequisites');
    assert.equal(receipt.createdAt, new Date(0).toISOString());
    sinon.assert.calledOnce(registrations.registerPending);
    const saved = registrations.registerPending.firstCall.args[0];
    assert.equal(saved.approvedBy, owner);
    assert.equal(saved.policy.assignment.computerId, computerId);
    assert.deepEqual(saved.policy.total, input.total);
    assert.equal('approval' in receipt, false);
    assert.equal('configDigest' in receipt, false);
  });
  it('returns an exact owner projection without declaring native activation', async () => {
    await start();
    const result = await send('GET');
    assert.equal(result.status, 200);
    assert.equal(result.cache, 'no-store');
    const status = computerCapacityStatusSchema.parse(result.body);
    assert.equal(status.status, 'unregistered');
    assert.equal(status.activationGeneration, null);
    sinon.assert.calledOnceWithExactly(registrations.inspectOwnedStatus, computerId, owner);
    sinon.assert.notCalled(registrations.registerPending);
  });
  it('returns indistinguishable missing/foreign Computer responses without reaching capacity persistence', async () => {
    await start();
    for (const method of ['GET', 'POST'] as const) {
      const foreign = await send(method, method === 'POST' ? input : undefined, 'another-owner');
      const missing = await send(method, method === 'POST' ? input : undefined, owner, '00000000-0000-4000-8000-000000000099');
      assert.equal(foreign.status, 404);
      assert.deepEqual(foreign.body, missing.body);
      assert.equal(missing.status, 404);
    }
    sinon.assert.notCalled(registrations.registerPending);
    sinon.assert.notCalled(registrations.inspectOwnedStatus);
  });
  it('rejects forged actor, Computer, placement or active authority fields rather than accepting them', async () => {
    await start();
    for (const extra of [{ approvedBy: owner }, { computerId }, { placement: computer.placement }, { admission: 'active' }]) {
      const result = await send('POST', { ...input, ...extra });
      assert.equal(result.status, 400);
      assert.deepEqual(result.body, { code: 'computer_invalid_request' });
    }
    sinon.assert.notCalled(registrations.registerPending);
  });
  it('keeps stale Computer revisions out of closed-capacity registration', async () => {
    await start();
    assert.equal((await send('POST', { ...input, expectedComputerRevision: 6 })).status, 409);
    sinon.assert.notCalled(registrations.registerPending);
  });
  it('preserves the existing gui-v1 approval exclusion', async () => {
    await start(true, {
      ...profile, machine: { ...profile.machine!, guiProfile: 'gui-v1' },
      capabilities: { ...profile.capabilities, gui: true }
    });
    assert.equal((await send('POST', input)).status, 409);
    sinon.assert.notCalled(registrations.registerPending);
  });
  it('does not turn absent composition or a SQL uncertainty into an approval', async () => {
    await start(false);
    assert.equal((await send('POST', input)).status, 503);
    assert.equal((await send('GET')).status, 503);
    sinon.assert.notCalled(registrations.registerPending);
  });
  it('redacts private SQL failures and preserves the unavailable outcome', async () => {
    await start();
    registrations.registerPending.rejects(new Error('Synthetic private SQL payload'));
    const result = await send('POST', input);
    assert.equal(result.status, 503);
    assert.deepEqual(result.body, { code: 'computer_unavailable' });
  });
  it('requires authentication before invoking either owner operation', async () => {
    await start();
    assert.equal((await send('GET', undefined, '')).status, 401);
    assert.equal((await send('POST', input, '')).status, 401);
    sinon.assert.notCalled(registrations.registerPending);
    sinon.assert.notCalled(registrations.inspectOwnedStatus);
  });
});
