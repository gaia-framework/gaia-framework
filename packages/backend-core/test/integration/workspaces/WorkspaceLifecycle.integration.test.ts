import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import createKnex, { type Knex } from 'knex';
import sinon from 'sinon';
import type { ConfigService } from '@gaia-framework/config';
import { up as createWorkspaceTable } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20260221025678_create_workspace_runs_table.js';
import { up as addDurableWorkspaces } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261019000100_add_durable_workspaces.js';
import { KnexWorkspaceRunDao } from '../../../src/modules/workspaces/infrastructure/persistence/dao/knex/KnexWorkspaceRunDao.js';
import { KnexDurableWorkspaceRepository } from '../../../src/modules/workspaces/infrastructure/persistence/dao/knex/KnexDurableWorkspaceRepository.js';
import { WorkspaceRunRepositoryImpl } from '../../../src/modules/workspaces/infrastructure/persistence/repositories/WorkspaceRunRepositoryImpl.js';
import { KnexMediaReferenceRecorder } from '../../../src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import { KnexRunDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexRunDao.js';
import { InMemoryRunCancellationBus } from '../../../src/core/infrastructure/events/run-cancellations/InMemoryRunCancellationBus.js';
import { up as createRunTable } from '../../../src/core/infrastructure/persistence/db/knex/migrations/runs/20260322164829_create_runs_table.js';
import { up as addRunCancellation } from '../../../src/core/infrastructure/persistence/db/knex/migrations/runs/20260323143000_add_run_cancel_requested_at.js';
import { DurableWorkspaceService } from '../../../src/modules/workspaces/application/services/DurableWorkspaceService.js';
import { DockerWorkspaceRunnerProviderService } from '../../../src/modules/workspaces/infrastructure/providers/docker/DockerWorkspaceRunnerProviderService.js';
import { JwtServiceImpl } from '../../../src/modules/auth/infrastructure/services/JwtServiceImpl.js';
import { LocalSocketInvocationRouter } from '../../../src/infrastructure/routing/LocalSocketInvocationRouter.js';
import type { RunLifecycleLookup } from '../../../src/shared/application/services/runs/RunLifecycleLookup.js';
import { WorkspaceLifecycleBusyError } from '../../../src/shared/domain/errors/WorkspaceLifecycleBusyError.js';
import { WorkspaceCapacityFullError } from '../../../src/shared/domain/errors/WorkspaceCapacityFullError.js';
import { WorkspacePoolRecoveryError } from '../../../src/modules/workspaces/domain/errors/WorkspacePoolRecoveryError.js';
import type { WorkspaceLifecycleContext } from '../../../src/modules/workspaces/domain/ports/providers/WorkspaceRunnerProviderService.js';

describe('Durable workspace lifecycle with persisted state', () => {
  let knex: Knex;
  let runs: WorkspaceRunRepositoryImpl;
  let durable: KnexDurableWorkspaceRepository;
  let provider: sinon.SinonStubbedInstance<DockerWorkspaceRunnerProviderService>;
  let service: DurableWorkspaceService;
  let parentStatus: string;
  let passwords: Map<string, string>;
  let passwordWrites: Array<{ id: string; ttl?: number }>;
  const jwt = new JwtServiceImpl();
  const secret = 'integration-workspace-signing-key-only';
  const parents: RunLifecycleLookup = {
    async getRunState(_runId, userId) {
      return userId === 'owner' ? { conversationId: 'conversation', status: parentStatus } : null;
    },
  };
  const config = {
    getOptionalBoolean: () => true,
    getOptionalNumber: () => 60,
    getOptionalString: (key: string) => key === 'workspace-executor.vncBindAddress' ? '192.0.2.10' : secret,
    getString: () => 'http://127.0.0.1:3001',
  } as unknown as ConfigService;

  beforeEach(async () => {
    knex = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await createWorkspaceTable(knex);
    await addDurableWorkspaces(knex);
    runs = new WorkspaceRunRepositoryImpl(new KnexWorkspaceRunDao(knex, new KnexMediaReferenceRecorder()));
    durable = new KnexDurableWorkspaceRepository(knex, runs);
    provider = sinon.createStubInstance(DockerWorkspaceRunnerProviderService);
    provider.resolveImage.resolves('sha256:pinned-candidate');
    provider.prepareStorage.resolves();
    provider.deleteStorage.resolves();
    provider.stopWorkspace.resolves();
    provider.isWorkspaceRunning.resolves(true);
    provider.startWorkspace.callsFake(async args => ({
      runnerId: `container-${args.env.RUN_GENERATION}`, status: 'running', startedAt: new Date(),
    }));
    parentStatus = 'running';
    passwords = new Map();
    passwordWrites = [];
    service = new DurableWorkspaceService(runs, durable, provider, config, jwt, parents, {
      async set(id, password, ttl) { passwords.set(id, password); passwordWrites.push({ id, ttl }); },
      async get(id) { return passwords.get(id); },
      async delete(id) { passwords.delete(id); },
    });
  });

  afterEach(async () => {
    sinon.restore();
    await knex.destroy();
  });

  async function start() {
    return (await service.start({
      userId: 'owner', parentRunId: 'run-one', conversationId: 'conversation',
      runnerImage: 'candidate:latest', runnerProvider: 'docker', durable: true,
    })).run;
  }

  async function setUpPool() {
    const { up: placementColumns } = await import('../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000100_add_workspace_execution_placement.js');
    const { up: computers } = await import('../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000200_add_computers.js');
    const { up: poolTables } = await import('../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261127000100_add_workspace_pool_admission.js');
    await placementColumns(knex);
    await computers(knex);
    await poolTables(knex);
    await createRunTable(knex);
    await addRunCancellation(knex);
    await knex.schema.alterTable('runs', table => { table.string('errorCode'); table.boolean('errorRetryable'); });
    await knex('runs').insert(['run-one', 'run-two', 'run-three', 'run-four'].map(id => ({ id, userId: 'owner', conversationId: 'conversation',
      triggerMessageId: 'trigger', engineType: 'native', status: 'running', statusDetail: 'waiting_for_workspace' })));
    const logger = { info: sinon.stub(), warn: sinon.stub(), error: sinon.stub(), debug: sinon.stub() };
    const runDao = new KnexRunDao(logger, knex, new KnexMediaReferenceRecorder());
    const cancellation = new InMemoryRunCancellationBus(logger);
    const placement = { provider: 'kubernetes' as const, profileId: 'pool', profileRevision: 'qa' };
    const profile = { provider: 'kubernetes', id: 'pool', revision: 'qa', enabled: true,
      capabilities: { storageKind: 'kubernetes-pvc', isolation: 'pod', gui: false, durableStorage: true, symbolicLinks: true },
      kubernetes: { apiServer: 'https://kube.example', namespace: 'workspaces',
        admission: { maxActive: 1, maxActivePerOwner: 1, maxQueued: 2, maxQueuedPerOwner: 2 } } };
    Object.assign(service, { profiles: { resolvePlacement: () => profile }, runLifecycle: {
      getRunState: runDao.getRunState.bind(runDao), subscribeCancellation: cancellation.subscribe.bind(cancellation),
    } });
    provider.startWorkspace.callsFake(async args => ({ runnerId: 'workspace-' + args.runId + '-' + args.env.RUN_GENERATION,
      status: 'running', startedAt: new Date() }));
    const run = (parentRunId = 'run-one') => service.start({ userId: 'owner', parentRunId, conversationId: 'conversation',
      runnerImage: 'signed-gui-capable-image', runnerProvider: 'kubernetes', requiresGui: false, durable: true }, placement);
    async function requestCancellation() {
      const parent = await runDao.getById('run-two');
      assert(parent);
      const now = new Date();
      await runDao.update({ ...parent, statusDetail: 'cancelling', cancelRequestedAt: now, updatedAt: now });
      await cancellation.publish(parent.id);
    }

    return { run, requestCancellation };
  }

  it('queues before provisioning storage or issuing a callback, and launches only after the previous writer stops', async () => {
    const { run } = await setUpPool();
    const first = await run();
    const second = await run('run-two');
    assert.equal(first.run.gui, false);
    assert.equal(first.run.storageProvisioned, true);
    assert.equal(second.run.storageProvisioned, false);
    assert.equal(second.run.status, 'queued');
    assert.equal('poolStoragePrepared' in second.run, false);
    assert.equal(second.run.generation, 0);
    assert.equal(second.run.lastError, 'Waiting for Kubernetes workspace capacity');
    sinon.assert.calledOnce(provider.prepareStorage);
    sinon.assert.calledOnce(provider.startWorkspace);
    assert.equal((await knex('workspace_runs').where({ id: second.run.id }).first()).renewalTokenHash, null);

    const cancelled = await run('run-three');
    await assert.rejects(run('run-four'), /capacity/i);
    const rejected = await knex('workspace_runs').where({ lastError: 'The Kubernetes workspace queue is full' }).first('id');
    assert(rejected);
    assert.equal((await service.requireOwned(rejected.id, 'owner')).storageProvisioned, false);
    await service.finish(cancelled.run);
    assert.equal(await knex('workspace_pool_admissions').where({ workspaceId: cancelled.run.id }).first(), undefined);
    assert.equal((await service.requireOwned(cancelled.run.id, 'owner')).storageProvisioned, false);
    sinon.assert.calledOnce(provider.prepareStorage);
    sinon.assert.calledOnce(provider.startWorkspace);

    const uncertain = new WorkspacePoolRecoveryError('writer_unconfirmed', 'Original pod UID could not be fenced');
    provider.stopWorkspace.rejects(uncertain);
    await assert.rejects(service.retain(first.run), /could not be fenced/);
    assert.equal((await service.requireOwned(first.run.id, 'owner')).lastError, uncertain.publicMessage);
    await assert.rejects(service.reconcile(), /later reconciliation/);
    sinon.assert.calledOnce(provider.startWorkspace);
    provider.stopWorkspace.resolves();
    for (let pass = 0; pass < 3 && provider.startWorkspace.callCount === 1; pass++) await service.reconcile();
    sinon.assert.calledTwice(provider.startWorkspace);
    sinon.assert.calledTwice(provider.prepareStorage);
    assert.equal((await service.requireOwned(first.run.id, 'owner')).lastError, null);
    assert.equal((await service.requireOwned(second.run.id, 'owner')).status, 'running');
    await service.retain(await service.requireOwned(second.run.id, 'owner'));
    await service.attach('owner', 'conversation', 'run-one', [second.run.id]);
    sinon.assert.calledThrice(provider.startWorkspace);
    sinon.assert.calledTwice(provider.prepareStorage);
    Object.assign(service, { runLifecycle: { ...parents, getWorkspaceComputerId: async () => 'another-computer' } });
    await assert.rejects(service.attach('owner', 'conversation', 'run-one', [rejected.id]), /differs from the selected Computer/);
    Object.assign(service, { runLifecycle: parents });
    for (let attempt = 0; attempt < 2; attempt++) {
      await assert.rejects(service.attach('owner', 'conversation', 'run-four', [rejected.id]), WorkspaceLifecycleBusyError);
      assert.equal((await service.requireOwned(rejected.id, 'owner')).status, 'queued');
      sinon.assert.calledThrice(provider.startWorkspace);
      sinon.assert.calledTwice(provider.prepareStorage);
    }
    await service.retain(await service.requireOwned(second.run.id, 'owner'));
    await service.reconcile();
    await service.attach('owner', 'conversation', 'run-four', [rejected.id]);
    assert.equal((await service.requireOwned(rejected.id, 'owner')).storageProvisioned, true);
    assert.equal((await service.requireOwned(rejected.id, 'owner')).status, 'running');
    sinon.assert.calledThrice(provider.prepareStorage);
  });

  it('preserves a granted ticket when a worker exits before issuing the runner', async () => {
    const { run } = await setUpPool();
    const holder = await run();
    const first = await run('run-two');
    const second = await run('run-three');
    await service.finish(holder.run);

    const tickets = () => knex('workspace_pool_admissions');
    const { poolId, ticket } = await tickets().where({ workspaceId: first.run.id }).first();
    const leaseOwner = 'ed0f7f26-c12d-4489-b20c-86955c8f6ff2';
    assert.ok(await durable.acquire(first.run.id, 0, leaseOwner, 60_000));
    const decision = await durable.admitToPool({
      workspaceId: first.run.id, userId: 'owner', leaseOwner, currentGeneration: 0, poolId,
      limits: { maxActive: 1, maxActivePerOwner: 1, maxQueued: 2, maxQueuedPerOwner: 2 },
    });
    assert.equal(decision.state, 'admitted');
    await durable.release(first.run.id, leaseOwner);

    await service.reconcile();

    assert.equal((await service.requireOwned(first.run.id, 'owner')).status, 'running');
    assert.equal((await tickets().where({ workspaceId: first.run.id }).first()).ticket, ticket);
    assert.equal((await service.requireOwned(second.run.id, 'owner')).status, 'queued');
    sinon.assert.calledTwice(provider.startWorkspace);
    sinon.assert.calledOnce(provider.stopWorkspace);
  });

  it('reports a bounded capacity failure for a second start by the holding Run and lets that Run finish its first workspace', async () => {
    const { run } = await setUpPool();
    const holder = await run();
    await assert.rejects(run(), WorkspaceCapacityFullError);
    const rejected = await knex('workspace_runs').where({ parentRunId: 'run-one', status: 'retained' }).first();
    assert(rejected);
    assert.equal(rejected.runnerId, null);
    assert.equal(rejected.renewalTokenHash, null);
    assert.equal(Boolean(rejected.poolStoragePrepared), false);
    assert.equal(await knex('workspace_pool_admissions').where({ workspaceId: rejected.id }).first(), undefined);
    sinon.assert.calledOnce(provider.prepareStorage);
    sinon.assert.calledOnce(provider.startWorkspace);
    sinon.assert.notCalled(provider.stopWorkspace);
    assert.equal((await service.requireOwned(holder.run.id, 'owner')).status, 'running');
    await service.finish(holder.run);
    assert.equal((await run()).run.status, 'running');
    sinon.assert.calledOnce(provider.stopWorkspace);
    sinon.assert.calledTwice(provider.startWorkspace);
  });

  for (const stage of ['before grant', 'during storage preparation', 'during Pod startup'] as const) {
    it('reconciles a parent Run cancellation ' + stage + ' without admitting stale work', async () => {
      const { run, requestCancellation } = await setUpPool();
      const holder = await run();
      const waiting = await run('run-two');
      assert.equal(waiting.run.status, 'queued');
      await service.finish(holder.run);
      provider.prepareStorage.resetHistory();
      provider.startWorkspace.resetHistory();
      provider.stopWorkspace.resetHistory();
      let startupInterrupted = false;
      if (stage === 'before grant') {
        const grant = durable.admitToPool.bind(durable);
        sinon.stub(durable, 'admitToPool').callsFake(async request => {
          await requestCancellation();
          return grant(request);
        });
      } else if (stage === 'during storage preparation') {
        provider.prepareStorage.callsFake(requestCancellation);
      } else {
        provider.startWorkspace.callsFake(async args => {
          await requestCancellation();
          startupInterrupted = args.abortSignal?.aborted === true;
          throw new Error('Pod startup interrupted');
        });
        provider.stopWorkspace.rejects(new WorkspacePoolRecoveryError('writer_unconfirmed', 'Original Pod termination unknown'));
      }
      if (stage === 'during Pod startup') await assert.rejects(service.reconcile(), /later reconciliation/);
      else await service.reconcile();
      const row = () => knex('workspace_runs').where({ id: waiting.run.id }).first();
      const ticket = () => knex('workspace_pool_admissions').where({ workspaceId: waiting.run.id }).first();
      const retained = await row();
      assert.equal(retained.status, 'retained');
      assert.equal(retained.renewalTokenHash, null);
      assert.equal(provider.prepareStorage.callCount, stage === 'before grant' ? 0 : 1);
      assert.equal(provider.startWorkspace.callCount, stage === 'during Pod startup' ? 1 : 0);
      if (stage === 'during Pod startup') {
        assert.equal(startupInterrupted, true);
        assert(retained.runnerId);
        assert.equal((await ticket()).state, 'admitted');
        provider.stopWorkspace.resolves();
        await service.reconcile();
        assert.equal((await row()).runnerId, null);
      } else {
        assert.equal(retained.runnerId, null);
        sinon.assert.notCalled(provider.stopWorkspace);
      }
      assert.equal(await ticket(), undefined);
    });
  }

  for (const [label, hosted, requestedGui, expectedGui] of [
    ['operator-enrolled GUI', false, true, true],
    ['hosted GUI', true, true, true],
    ['hosted headless', true, false, false],
  ] as const) it(`starts and wakes a ${label} workspace without a VNC listener`, async () => {
    const placement = { profileId: 'private-gui', profileRevision: 'qualified', provider: 'docker' as const };
    const profile = { id: placement.profileId, revision: placement.profileRevision, provider: placement.provider, enabled: true,
      ...(hosted ? { hosted: { provider: 'azure-vm' as const, location: 'eastus2' } } : {}),
      capabilities: { gui: true, durableStorage: true, symbolicLinks: true, storageKind: 'machine-ext4' as const, isolation: 'dedicated-machine' as const },
      machine: { architecture: 'linux/amd64' as const, supervisorImage: `sha256:${'a'.repeat(64)}`,
        workloadImage: `sha256:${'b'.repeat(64)}`, guiProfile: 'gui-v1' as const, cpuMillis: 1000, memoryBytes: 2 * 1024 ** 3 } };
    // Exercise the persisted Computer and retained workspace together.
    const { up } = await import('../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000100_add_workspace_execution_placement.js');
    await up(knex);
    const { up: addComputers } = await import('../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000200_add_computers.js');
    await addComputers(knex);
    const computerId = '289ab550-7910-4b2f-8b81-721c175fbb44';
    await knex('workspace_computers').insert({ id: computerId, userId: 'owner', name: 'Computer', status: 'ready',
      placement: JSON.stringify(placement), createdAt: new Date(), updatedAt: new Date() });
    const prepareWorkspace = sinon.stub().callsFake(async (userId, id) => {
      assert.equal(userId, 'owner'); assert.equal(id, computerId);
      await knex('workspace_computers').where({ id }).update({ status: 'ready' });
    });
    Object.assign(service, { profiles: { resolvePlacement: () => profile, resolveAdmission: () => profile, list: () => [profile] },
      computers: { prepareWorkspace } });
    const first = await service.start({ userId: 'owner', parentRunId: 'run-one', conversationId: 'conversation',
      computerId, runnerImage: 'shared-gui-image-alias', runnerProvider: 'docker', durable: true, requiresGui: requestedGui }, placement);
    assert.equal(first.run.gui, expectedGui); assert.equal(first.vncPassword, undefined); assert.equal(passwordWrites.length, 0);
    const assertPrivateLaunch = () => {
      const request = provider.startWorkspace.lastCall.args[0];
      assert.equal(request.ports, undefined); assert.equal(request.env.VNC_PASSWORD, undefined);
    };
    assertPrivateLaunch();
    await service.retain(first.run);
    if (hosted) await knex('workspace_computers').where({ id: computerId }).update({ status: 'stopped' });
    await assert.rejects(service.attach('owner', 'another-conversation', 'run-one', [first.run.id]));
    sinon.assert.notCalled(prepareWorkspace);
    await service.attach('owner', 'conversation', 'run-one', [first.run.id]);
    assert.equal(prepareWorkspace.callCount, hosted ? 1 : 0);
    assertPrivateLaunch(); assert.equal(passwordWrites.length, 0);
  });

  it('clears a refused capacity candidate without stopping a runner that was never admitted', async () => {
    provider.startWorkspace.rejects(new WorkspaceCapacityFullError());
    await assert.rejects(start(), WorkspaceCapacityFullError);
    const row = await knex('workspace_runs').where({ userId: 'owner' }).first();
    assert.equal(row.status, 'retained');
    assert.equal(row.runnerId, null);
    assert.equal(row.renewalTokenHash, null);
    assert.equal(row.lifecycleLeaseOwner, null);
    sinon.assert.notCalled(provider.stopWorkspace);
  });

  async function retainedPair() {
    provider.startWorkspace.callsFake(async args => ({
      runnerId: `${args.runId}-${args.env.RUN_GENERATION}`, status: 'running', startedAt: new Date(),
    }));
    const first = await start();
    const second = await start();
    await service.retain(first);
    await service.retain(second);
    provider.stopWorkspace.resetHistory();
    return { first, second };
  }

  it('passes the actual SQL lifecycle owner through preparation, launch, revoked-generation stop and deletion', async () => {
    const captured: Array<{ verb: string; generation: number; runnerId?: string }> = [];
    async function capture(verb: string, context: WorkspaceLifecycleContext | undefined, runnerId?: string) {
      assert(context);
      const row = await knex('workspace_runs').where({ id: context.lease.workspaceId }).first();
      assert.equal(context.lease.owner, row.lifecycleLeaseOwner);
      assert.equal(context.lease.generation, Number(row.generation));
      assert(new Date(row.lifecycleLeaseExpiresAt).getTime() > Date.now());
      context.abortSignal?.throwIfAborted();
      captured.push({ verb, generation: context.lease.generation, ...(runnerId ? { runnerId } : {}) });
    }
    provider.prepareStorage.callsFake(async (...args) => capture('prepare', (args as unknown[])[2] as WorkspaceLifecycleContext));
    provider.startWorkspace.callsFake(async args => {
      await capture('start', args.lifecycle);
      return { runnerId: `container-${args.env.RUN_GENERATION}`, status: 'running', startedAt: new Date() };
    });
    provider.stopWorkspace.callsFake(async (...args) => capture('stop', (args as unknown[])[2] as WorkspaceLifecycleContext, args[0]));
    provider.deleteStorage.callsFake(async (...args) => capture('delete', (args as unknown[])[2] as WorkspaceLifecycleContext));
    const run = await start(); await service.retain(run); await service.delete(run.id, 'owner');
    assert.deepEqual(captured, [{ verb: 'prepare', generation: 0 }, { verb: 'start', generation: 1 },
      { verb: 'stop', generation: 2, runnerId: 'container-1' }, { verb: 'delete', generation: 2 }]);
    assert.equal((await knex('workspace_runs').where({ id: run.id }).first()).lifecycleLeaseOwner, null);
  });

  it('revokes the old route and keeps compute starting until its new authenticated route registers', async () => {
    const routing = sinon.createStubInstance(LocalSocketInvocationRouter);
    let connected = true;
    routing.isConnected.callsFake(async () => connected);
    routing.close.callsFake(async () => { connected = false; });
    Object.assign(service, { routing });
    let launched!: () => void;
    const launch = new Promise<void>(resolve => { launched = resolve; });
    provider.startWorkspace.callsFake(async args => {
      launched();
      return { runnerId: `container-${args.env.RUN_GENERATION}`, status: 'running', startedAt: new Date() };
    });
    const starting = start();
    await launch;
    assert.equal((await knex('workspace_runs').first()).status, 'starting');
    connected = true;
    const run = await starting;
    assert.equal(run.status, 'running');
    sinon.assert.callOrder(routing.close, provider.startWorkspace);
  });

  it('does not promote recovered compute to running before its route registers', async () => {
    const run = await start();
    const routing = sinon.createStubInstance(LocalSocketInvocationRouter);
    routing.isConnected.resolves(false);
    Object.assign(service, { routing });
    await knex('workspace_runs').where({ id: run.id }).update({ status: 'starting', lastActivityAt: new Date() });
    await service.reconcile();
    assert.equal((await runs.findById(run.id))?.status, 'starting');
    routing.isConnected.resolves(true);
    await service.reconcile();
    assert.equal((await runs.findById(run.id))?.status, 'running');
    sinon.assert.calledOnce(provider.startWorkspace);
  });

  async function seedCandidates(count: number, status: 'running' | 'retained', offset = 0, userId = 'owner') {
    const rows = Array.from({ length: count }, (_, index) => {
      const id = `00000000-0000-4000-8000-${String(offset + index).padStart(12, '0')}`;
      return {
        id, userId, parentRunId: 'run-one', conversationId: 'conversation', status,
        runnerImage: 'sha256:pinned', runnerProvider: 'docker', durable: true, generation: 1,
        createdAt: new Date(),
        runnerId: status === 'running' ? `container-${id}` : null,
      };
    });
    await knex.batchInsert('workspace_runs', rows, 100);
    return rows.map(row => row.id);
  }

  it('filters legacy providers and the owner before selecting a durable page and cursor', async () => {
    const [pooled, docker, secondPooled, lastDocker] = await seedCandidates(4, 'retained');
    await knex('workspace_runs').whereIn('id', [pooled, secondPooled]).update({ runnerProvider: 'kubernetes' });
    await knex('workspace_runs').where({ id: lastDocker }).update({ runnerProvider: 'docker' });
    await seedCandidates(1, 'retained', 4, 'other');
    const options = { userId: 'owner', runnerProviders: ['docker'] as const, limit: 1 };
    const first = await durable.findCandidates(options);
    assert.deepEqual(first.workspaces.map(row => row.id), [docker]);
    assert.equal(first.nextCursor, docker);
    const last = await durable.findCandidates({ ...options, cursor: first.nextCursor });
    assert.deepEqual(last.workspaces.map(row => row.id), [lastDocker]);
    assert.equal(last.nextCursor, undefined);
    const all = await durable.findCandidates({ userId: 'owner' });
    assert.deepEqual(all.workspaces.map(row => row.id), [pooled, docker, secondPooled, lastDocker]);
  });

  it('bounds owner listing pages and serializes hydration without scanning retained history', async () => {
    const ids = await seedCandidates(123, 'retained');
    await seedCandidates(2, 'retained', 200, 'other');
    await seedCandidates(2, 'retained', 300);
    await knex('workspace_runs').where({ id: '00000000-0000-4000-8000-000000000300' }).update({ durable: false });
    await knex('workspace_runs').where({ id: '00000000-0000-4000-8000-000000000301' }).update({ status: 'deleted' });
    const find = runs.findById.bind(runs);
    let active = 0;
    let maximum = 0;
    const hydration = sinon.stub(runs, 'findById').callsFake(async id => {
      active += 1;
      maximum = Math.max(maximum, active);
      try {
        await new Promise<void>(resolve => setImmediate(resolve));
        return await find(id);
      } finally {
        active -= 1;
      }
    });
    const queryLimits: unknown[] = [];
    knex.on('query', (query: { sql: string; bindings?: unknown[] }) => {
      if (query.sql.startsWith('select `id`')) queryLimits.push(query.bindings?.at(-1));
    });

    const first = await service.listPage('owner');
    assert.equal(first.workspaces.length, 50);
    assert.equal(first.nextCursor, ids[49]);
    const second = await service.listPage('owner', { cursor: first.nextCursor, limit: 100 });
    assert.equal(second.workspaces.length, 73);
    assert.equal(second.nextCursor, undefined);
    assert.deepEqual([...first.workspaces, ...second.workspaces].map(run => run.id), ids);
    assert.deepEqual(queryLimits, [51, 101]);
    assert.equal(hydration.callCount, 123);
    assert.equal(maximum, 1);
    assert.equal(await durable.countRetained(), 125);
    await assert.rejects(service.listPage('owner', { limit: 101 }), RangeError);
  });

  it('rotates bounded reconciliation pages and skips idle retained workspaces', async () => {
    await seedCandidates(120, 'retained');
    await seedCandidates(125, 'running', 1000);

    await service.reconcile();
    assert.equal(provider.isWorkspaceRunning.callCount, 50);
    await service.reconcile();
    assert.equal(provider.isWorkspaceRunning.callCount, 100);
    await service.reconcile();
    assert.equal(provider.isWorkspaceRunning.callCount, 125);
    await service.reconcile();
    assert.equal(provider.isWorkspaceRunning.callCount, 175);
    sinon.assert.notCalled(provider.stopWorkspace);
    sinon.assert.notCalled(provider.deleteStorage);
  });

  it('advances past individual failures but retries the cursor after a storage query failure', async () => {
    const ids = await seedCandidates(51, 'running');
    provider.isWorkspaceRunning.onFirstCall().rejects(new Error('Transient compute inspection failure'));
    await assert.rejects(service.reconcile(), /later reconciliation/);
    assert.equal(provider.isWorkspaceRunning.callCount, 50);

    const query = sinon.stub(durable, 'findCandidates').rejects(new Error('Transient database failure'));
    await assert.rejects(service.reconcile(), /Transient database failure/);
    query.restore();
    await service.reconcile();
    assert.equal(provider.isWorkspaceRunning.callCount, 51);
    assert.equal(provider.isWorkspaceRunning.lastCall.args[0], `container-${ids[50]}`);
    await service.reconcile();
    assert.equal(provider.isWorkspaceRunning.callCount, 101);
    assert.equal(provider.isWorkspaceRunning.getCall(51).args[0], `container-${ids[0]}`);
  });

  it('finishes the current reconciliation cycle despite new candidates arriving above its cursor', async () => {
    const ids = await seedCandidates(51, 'running');
    await service.reconcile();
    await seedCandidates(50, 'running', 1000);

    await service.reconcile();
    assert.equal(provider.isWorkspaceRunning.callCount, 51);
    assert.equal(provider.isWorkspaceRunning.lastCall.args[0], `container-${ids[50]}`);
    await service.reconcile();
    assert.equal(provider.isWorkspaceRunning.callCount, 101);
    assert.equal(provider.isWorkspaceRunning.getCall(51).args[0], `container-${ids[0]}`);
  });

  it('preserves infrastructure renewal errors so the HTTP boundary can return a retryable response', async () => {
    const run = await start();
    const token = provider.startWorkspace.firstCall.args[0].env.RUN_REFRESH_TOKEN;
    const failure = new Error('Transient credential lookup failure');
    const verification = sinon.stub(durable, 'verifyCredential').rejects(failure);
    await assert.rejects(service.renewCredentials(run.id, token, 1), error => error === failure);
    verification.restore();
    assert.equal((await service.renewCredentials(run.id, token, 1)).generation, 1);
  });

  it('retries partial cleanup using the retiring pair while retaining the advanced SQL lease', async () => {
    const run = await start();
    const name = `gaia-workspace-${run.id}-1`;
    provider.stopWorkspace.onFirstCall().rejects(new Error('scratch volume busy'));
    await assert.rejects(service.finish(run), /scratch volume busy/);
    const pending = await service.requireOwned(run.id, 'owner');
    assert.equal(pending.generation, 2);
    assert.equal(pending.runnerId, name);
    assert.equal(pending.status, 'retained');
    const [runner, , context, candidate] = provider.stopWorkspace.firstCall.args;
    assert.equal(runner, run.runnerId);
    assert.equal(context?.lease.generation, 2);
    assert.equal(candidate, name);
    await service.reconcile();
    await service.reconcile();
    sinon.assert.calledTwice(provider.stopWorkspace);
    assert.equal(provider.stopWorkspace.secondCall.args[0], name);
    assert.equal(provider.stopWorkspace.secondCall.args[2]?.lease.generation, 2);
    const retained = await service.requireOwned(run.id, 'owner');
    assert.equal(retained.runnerId, null);
    assert.deepEqual([retained.storageId, retained.stateStorageId], [run.storageId, run.stateStorageId]);
    sinon.assert.notCalled(provider.deleteStorage);
  });

  it('checks the explicit headless image mode before allocating storage or persisting a pin', async () => {
    provider.resolveImage.rejects(new Error('Wrong image mode'));
    const runnerImage = 'registry.example/guide/headless:latest';
    await assert.rejects(service.start({ userId: 'owner', parentRunId: 'run-one', conversationId: 'conversation',
      runnerProvider: 'docker', runnerImage, requiresGui: false, durable: true }), /Wrong image mode/);
    sinon.assert.calledOnceWithExactly(provider.resolveImage, runnerImage, { provider: 'docker' }, false);
    sinon.assert.notCalled(provider.prepareStorage);
    assert.equal((await knex('workspace_runs').select('id')).length, 0);
  });

  it('fences a pre-isolation runner, rejects its credential and never restarts it during reconciliation', async () => {
    const run = await start();
    const originalToken = provider.startWorkspace.firstCall.args[0].env.RUN_REFRESH_TOKEN;
    const stateStorageId = 'gaia-workspace-state-' + run.id;
    await knex('workspace_runs').where({ id: run.id }).update({ stateStorageId });
    await assert.rejects(service.renewCredentials(run.id, originalToken, 1));
    await assert.rejects(service.attach('owner', 'conversation', 'run-one', [run.id]), /Retain/);
    await service.reconcile();
    const row = await knex('workspace_runs').where({ id: run.id }).first();
    assert.equal(row.status, 'retained');
    assert.equal(row.generation, 2);
    assert.equal(row.runnerId, null);
    assert.equal(row.renewalTokenHash, null);
    assert.equal(row.stateStorageId, stateStorageId);
    sinon.assert.calledOnce(provider.stopWorkspace);
    sinon.assert.calledOnce(provider.startWorkspace);
    sinon.assert.notCalled(provider.prepareLocalUpgrade);
  });

  it('keeps the previous pin and binding on migration failure and upgrades only once under lease', async () => {
    const { up: placement } = await import('../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000100_add_workspace_execution_placement.js');
    const { up: computers } = await import('../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000200_add_computers.js');
    await placement(knex);
    await computers(knex);
    const run = await start();
    await service.retain(run);
    const stateStorageId = 'gaia-workspace-state-' + run.id;
    await knex('workspace_runs').where({ id: run.id }).update({ stateStorageId });
    const attach = (parent: string) => service.attach('owner', 'conversation', parent, [run.id]);
    provider.prepareLocalUpgrade.onFirstCall().rejects(new Error('Previous journal unavailable'));
    await assert.rejects(attach('run-two'), /journal unavailable/);
    const retained = await runs.findById(run.id);
    assert.equal(retained?.runnerImage, run.runnerImage);
    assert.equal(retained?.stateStorageId, stateStorageId);
    assert.equal(retained?.status, 'retained');
    sinon.assert.calledOnce(provider.startWorkspace);
    provider.prepareLocalUpgrade.resolves('sha256:isolated');
    await attach('run-two');
    const migrated = await service.requireOwned(run.id, 'owner');
    assert.equal(migrated.runnerImage, 'sha256:isolated');
    assert.equal(migrated.storageId, run.storageId);
    assert.equal(migrated.stateStorageId, 'gaia-workspace-private-' + run.id);
    assert.equal(migrated.generation, 3);
    assert.equal(provider.startWorkspace.lastCall.args[0].runnerImage, 'sha256:isolated');
    await service.retain(migrated);
    await attach('run-three');
    sinon.assert.calledTwice(provider.prepareLocalUpgrade);
    assert.equal(provider.startWorkspace.lastCall.args[0].runnerImage, 'sha256:isolated');
  });

  it('persists immutable image and storage identity without exposing credential hashes', async () => {
    const run = await start();
    assert.equal(run.runnerImage, 'sha256:pinned-candidate');
    assert.equal(run.generation, 1);
    assert.equal(run.status, 'running');
    assert.equal(run.metadata.filesystemCapabilities.symbolicLinks, true);
    assert(run.storageId && run.stateStorageId);
    assert(!Object.hasOwn(run, 'renewalTokenHash'));
    assert(!Object.hasOwn(run, 'lifecycleLeaseOwner'));

    const launch = provider.startWorkspace.firstCall.args[0];
    const raw = await knex('workspace_runs').where({ id: run.id }).first();
    assert.equal(raw.renewalTokenHash, createHash('sha256').update(launch.env.RUN_REFRESH_TOKEN).digest('hex'));
    assert.notEqual(raw.renewalTokenHash, launch.env.RUN_REFRESH_TOKEN);
  });

  it('binds the guest deadline to the signed expiry when issuance crosses a second', async () => {
    const beforeSigning = Math.floor(Date.now() / 1000) * 1000 + 999;
    const clock = sinon.stub(Date, 'now').returns(beforeSigning);
    const signer = new JwtServiceImpl();
    sinon.stub(jwt, 'sign').callsFake((payload, key, options) => {
      clock.returns(Date.now() + 1);
      return signer.sign(payload, key, options);
    });

    function verifyDeadline(token: string, deadline: string, startedAt: number) {
      const issuedAt = Math.floor(startedAt / 1000);
      const exp = issuedAt + 60;
      const claims = jwt.verify(token, secret, { audience: 'gaia-runner-ws', issuer: 'gaia-backend', clockTimestamp: exp - 1 });
      assert.equal(claims.iat, issuedAt);
      assert.equal(claims.exp, exp);
      assert.equal(Date.parse(deadline), exp * 1000);
      assert(Date.parse(deadline) <= startedAt + 60_000);
      assert.throws(() => jwt.verify(token, secret, { clockTimestamp: exp }), /expired/);
    }

    const run = await start();
    const { env } = provider.startWorkspace.firstCall.args[0];
    verifyDeadline(env.RUN_TOKEN, env.RUN_TOKEN_EXPIRES_AT, beforeSigning);

    const renewalStartedAt = beforeSigning + 10_000;
    clock.returns(renewalStartedAt);
    const renewed = await service.renewCredentials(run.id, env.RUN_REFRESH_TOKEN, 1);
    verifyDeadline(renewed.runToken, renewed.expiresAt, renewalStartedAt);
  });

  it('renews only the current generation and revokes it when compute stops', async () => {
    const run = await start();
    const token = provider.startWorkspace.firstCall.args[0].env.RUN_REFRESH_TOKEN;
    const renewed = await service.renewCredentials(run.id, token, 1);
    assert.equal(jwt.verify(renewed.runToken, secret).generation, 1);
    await assert.rejects(service.renewCredentials(run.id, '0'.repeat(64), 1), /authentication failed/);
    await assert.rejects(service.renewCredentials(run.id, token, 2), /authentication failed/);

    await service.retain(run);
    await assert.rejects(service.renewCredentials(run.id, token, 1), /authentication failed/);
    sinon.assert.notCalled(provider.deleteStorage);
  });

  it('finishes the original generation once after an observation releases the lease', async () => {
    const run = await start();
    assert(await durable.acquire(run.id, run.generation!, 'observer', 60_000));
    const finish = service.finish(run);
    await new Promise(resolve => setTimeout(resolve, 20));
    sinon.assert.notCalled(provider.stopWorkspace);
    await durable.release(run.id, 'observer');
    await finish;
    sinon.assert.calledOnce(provider.stopWorkspace);
    assert.equal((await runs.findById(run.id))?.status, 'retained');
  });

  it('cancels a waiting finish before stopping compute or changing its generation', async () => {
    const run = await start(), abort = new AbortController();
    assert(await durable.acquire(run.id, run.generation!, 'observer', 60_000));
    const finish = service.finish(run, undefined, abort.signal);
    abort.abort();
    await assert.rejects(finish);
    sinon.assert.notCalled(provider.stopWorkspace);
    assert.equal((await runs.findById(run.id))?.generation, run.generation);
  });

  it('retains files and attaches them to a later Run with fresh credentials', async () => {
    const run = await start();
    await service.retain(run);
    await service.attach('owner', 'conversation', 'run-two', [run.id]);
    const attached = await runs.findById(run.id);
    assert.equal(attached?.parentRunId, 'run-two');
    assert.equal(attached?.storageId, run.storageId);
    assert.equal(attached?.generation, 3);
    assert.equal(attached?.status, 'running');
    assert.equal(provider.startWorkspace.secondCall.args[0].storage?.workspace, run.storageId);

    await service.attach('owner', 'conversation', 'run-two', [run.id]);
    sinon.assert.calledTwice(provider.startWorkspace);
    await assert.rejects(service.attach('owner', 'conversation', 'run-three', [run.id]), /another Run/);
  });

  it('recovers interrupted attachment intent after lifecycle lease expiry without launching duplicate compute', async () => {
    const run = await start();
    await service.retain(run);
    await knex('workspace_runs').where({ id: run.id }).update({
      parentRunId: 'run-two', status: 'starting', runnerId: 'recovered-container', generation: 3,
      lifecycleLeaseOwner: 'dead-worker', lifecycleLeaseExpiresAt: new Date(Date.now() + 120_000),
    });
    await assert.rejects(service.attach('owner', 'conversation', 'run-two', [run.id]), WorkspaceLifecycleBusyError);
    await assert.rejects(service.attach('owner', 'conversation', 'run-three', [run.id]), /another Run/);
    await knex('workspace_runs').where({ id: run.id }).update({ lifecycleLeaseExpiresAt: new Date(0) });
    await service.reconcile();
    await service.attach('owner', 'conversation', 'run-two', [run.id]);
    assert.equal((await runs.findById(run.id))?.status, 'running');
    assert.equal((await runs.findById(run.id))?.generation, 3);
    assert.equal((await runs.findById(run.id))?.storageId, run.storageId);
    sinon.assert.calledOnce(provider.startWorkspace);
  });

  it('cooperatively aborts an in-progress attachment and retains its storage', async () => {
    const run = await start();
    await service.retain(run);
    const controller = new AbortController();
    provider.startWorkspace.callsFake(async args => {
      assert(args.abortSignal);
      controller.abort(new Error('Run cancelled during attachment'));
      args.abortSignal.throwIfAborted();
      throw new Error('Unreachable');
    });
    await assert.rejects(service.attach('owner', 'conversation', 'run-two', [run.id], controller.signal),
      /Run cancelled during attachment/);
    const retained = await runs.findById(run.id);
    assert.equal(retained?.status, 'retained');
    assert.equal(retained?.storageId, run.storageId);
    assert.equal(retained?.runnerId, null);
    sinon.assert.notCalled(provider.deleteStorage);
  });

  it('preserves a partial attachment for recovery without waiting for a lost Run lease to abort', async () => {
    const { first, second } = await retainedPair();
    assert(await durable.acquire(second.id, second.generation! + 1, 'other-lifecycle-owner', 120_000));
    await assert.rejects(service.attach('owner', 'conversation', 'run-two', [first.id, second.id],
      new AbortController().signal), WorkspaceLifecycleBusyError);
    assert.equal((await runs.findById(first.id))?.status, 'running');
    assert.equal((await runs.findById(first.id))?.generation, 3);
    await durable.release(second.id, 'other-lifecycle-owner');
    await service.attach('owner', 'conversation', 'run-two', [first.id, second.id], new AbortController().signal);
    assert.equal((await runs.findById(first.id))?.generation, 3);
    assert.equal((await runs.findById(second.id))?.status, 'running');
    assert(!provider.stopWorkspace.getCalls().some(call => call.args[0] === `${first.id}-3`));
  });

  for (const aborted of [false, true]) {
    it(`leaves partial attachments to authoritative Run terminal cleanup after ${aborted ? 'cancellation' : 'failure'}`, async () => {
      const { first, second } = await retainedPair();
      const oldAuthority = new AbortController();
      provider.startWorkspace.callsFake(async args => {
        if (args.runId === second.id) {
          if (aborted) oldAuthority.abort(new Error('Run lease lost'));
          throw new Error('Second attachment failed');
        }
        return { runnerId: `${args.runId}-${args.env.RUN_GENERATION}`, status: 'running', startedAt: new Date() };
      });
      await assert.rejects(service.attach('owner', 'conversation', 'run-two',
        [first.id, second.id], oldAuthority.signal), /Second attachment failed/);
      assert.equal((await runs.findById(first.id))?.status, 'running');
      assert.equal((await runs.findById(first.id))?.generation, 3);
      assert(!provider.stopWorkspace.getCalls().some(call => call.args[0] === `${first.id}-3`));
      parentStatus = aborted ? 'cancelled' : 'failed';
      await service.onRunTerminal('run-two', 'owner');
      const retained = await runs.findById(first.id);
      assert.equal(retained?.status, 'retained');
      assert.equal(retained?.runnerId, null);
      assert.equal(retained?.storageId, first.storageId);
      assert.equal((await runs.findById(second.id))?.status, 'retained');
      sinon.assert.notCalled(provider.deleteStorage);
    });
  }

  it('refuses idempotent adoption while an in-flight retention write owns the workspace lease', async () => {
    const { first, second } = await retainedPair();
    await service.attach('owner', 'conversation', 'run-two', [first.id, second.id]);
    const running = await service.requireOwned(first.id, 'owner');
    let releaseWrite!: () => void;
    let enterWrite!: () => void;
    const writeEntered = new Promise<void>(resolve => { enterWrite = resolve; });
    const writeReleased = new Promise<void>(resolve => { releaseWrite = resolve; });
    const update = durable.update.bind(durable);
    sinon.stub(durable, 'update').callsFake(async (id, owner, changes) => {
      if (id === first.id && changes.status === 'retained') {
        enterWrite();
        await writeReleased;
      }
      await update(id, owner, changes);
    });
    const retention = service.retain(running);
    await writeEntered;
    try {
      const pending = await knex('workspace_runs').where({ id: first.id }).first();
      assert.equal(pending.status, 'running');
      assert(pending.lifecycleLeaseOwner);
      await assert.rejects(service.attach('owner', 'conversation', 'run-two', [first.id, second.id],
        new AbortController().signal), WorkspaceLifecycleBusyError);
    } finally {
      releaseWrite();
      await retention;
    }
    assert.equal((await runs.findById(first.id))?.status, 'retained');
    await service.attach('owner', 'conversation', 'run-two', [first.id, second.id], new AbortController().signal);
    const adopted = await runs.findById(first.id);
    assert.equal(adopted?.status, 'running');
    assert.equal(adopted?.generation, 5);
    assert.equal(adopted?.storageId, first.storageId);
    assert.equal((await runs.findById(second.id))?.status, 'running');
    sinon.assert.notCalled(provider.deleteStorage);
  });

  it('rejects other owners, conversations and deletion of active workspaces', async () => {
    const run = await start();
    await assert.rejects(service.requireOwned(run.id, 'other'), /not found/);
    await assert.rejects(service.delete(run.id, 'owner'), /Stop the workspace/);
    await service.retain(run);
    await assert.rejects(service.attach('owner', 'other-conversation', 'run-two', [run.id]), /same conversation/);
    await service.delete(run.id, 'owner');
    assert(run.storageId && run.stateStorageId);
    sinon.assert.calledOnceWithExactly(provider.deleteStorage as sinon.SinonSpy, { workspace: run.storageId, state: run.stateStorageId }, { provider: 'docker' },
      sinon.match({ lease: { workspaceId: run.id, owner: sinon.match.string, generation: 2 }, abortSignal: sinon.match.instanceOf(AbortSignal) }));
    assert.equal((await runs.findById(run.id))?.status, 'deleted');
  });

  it('fences concurrent lifecycle owners and expired leases', async () => {
    const run = await start();
    const winners = await Promise.all([
      durable.acquire(run.id, 1, 'first', 120_000),
      durable.acquire(run.id, 1, 'second', 120_000),
    ]);
    assert.equal(winners.filter(Boolean).length, 1);
    await assert.rejects(durable.update(run.id, 'second', { status: 'deleted' }), /lease was lost/);
    await knex('workspace_runs').where({ id: run.id }).update({ lifecycleLeaseExpiresAt: new Date(0) });
    assert.equal(await durable.renew(run.id, 'first', 120_000), false);
    await assert.rejects(durable.update(run.id, 'first', { status: 'deleted' }), /lease was lost/);
  });

  it('replaces dead compute with the same storage, and does not expire approval waits', async () => {
    const run = await start();
    provider.isWorkspaceRunning.resolves(false);
    await service.reconcile();
    assert.equal((await runs.findById(run.id))?.generation, 2);
    assert.deepEqual(provider.startWorkspace.secondCall.args[0].storage, provider.startWorkspace.firstCall.args[0].storage);
    provider.isWorkspaceRunning.resolves(true);
    await service.reconcile();
    sinon.assert.calledTwice(provider.startWorkspace);

    parentStatus = 'completed';
    await service.reconcile();
    assert.equal((await runs.findById(run.id))?.status, 'retained');
    sinon.assert.notCalled(provider.deleteStorage);
  });

  it('keeps an explicit deadline across executor replacement', async () => {
    const run = await start();
    await knex('workspace_runs').where({ id: run.id }).update({ maxDurationMs: 1, createdAt: new Date(0) });
    await service.reconcile();
    assert.equal((await runs.findById(run.id))?.status, 'retained');
    sinon.assert.calledOnce(provider.startWorkspace);
  });

  it('retries a transient replacement startup failure with fresh credentials and the same storage', async () => {
    const run = await start();
    provider.isWorkspaceRunning.resolves(false);
    provider.startWorkspace.onSecondCall().rejects(new Error('transient replacement failure'));

    await assert.rejects(service.reconcile(), /later reconciliation/);
    const waiting = await runs.findById(run.id);
    assert.equal(waiting?.status, 'queued');
    assert.equal(waiting?.generation, 2);
    assert.equal((await knex('workspace_runs').where({ id: run.id }).first()).renewalTokenHash, null);

    provider.isWorkspaceRunning.resolves(true);
    await service.reconcile();
    const recovered = await runs.findById(run.id);
    assert.equal(recovered?.status, 'running');
    assert.equal(recovered?.generation, 3);
    assert.deepEqual(provider.startWorkspace.thirdCall.args[0].storage, provider.startWorkspace.firstCall.args[0].storage);
    assert.notEqual(provider.startWorkspace.thirdCall.args[0].env.RUN_REFRESH_TOKEN,
      provider.startWorkspace.secondCall.args[0].env.RUN_REFRESH_TOKEN);
    await service.reconcile();
    sinon.assert.calledThrice(provider.startWorkspace);
  });

  it('never adopts a failed candidate with revoked credentials when cleanup must be retried', async () => {
    const run = await start();
    const candidate = `gaia-workspace-${run.id}-2`;
    provider.isWorkspaceRunning.resolves(false);
    provider.startWorkspace.onSecondCall().rejects(new Error('candidate startup failed'));
    provider.stopWorkspace.withArgs(candidate).rejects(new Error('candidate cleanup unavailable'));

    await assert.rejects(service.reconcile(), /later reconciliation/);
    assert.equal((await runs.findById(run.id))?.runnerId, candidate);
    const refresh = provider.startWorkspace.secondCall.args[0].env.RUN_REFRESH_TOKEN;
    await assert.rejects(service.renewCredentials(run.id, refresh, 2), /authentication failed/);

    provider.isWorkspaceRunning.resolves(true);
    await assert.rejects(service.reconcile(), /later reconciliation/);
    assert.equal((await runs.findById(run.id))?.status, 'queued');
    sinon.assert.calledTwice(provider.startWorkspace);

    provider.stopWorkspace.withArgs(candidate).resolves();
    await service.reconcile();
    assert.equal((await runs.findById(run.id))?.status, 'running');
    assert.equal((await runs.findById(run.id))?.generation, 3);
    sinon.assert.calledThrice(provider.startWorkspace);
  });

  it('retains a pending retry when its parent finishes and never restarts explicit retained workspaces', async () => {
    const run = await start();
    provider.isWorkspaceRunning.resolves(false);
    provider.startWorkspace.onSecondCall().rejects(new Error('transient replacement failure'));
    await assert.rejects(service.reconcile(), /later reconciliation/);

    parentStatus = 'completed';
    await service.reconcile();
    assert.equal((await runs.findById(run.id))?.status, 'retained');
    parentStatus = 'running';
    await service.reconcile();
    sinon.assert.calledTwice(provider.startWorkspace);

    const explicitlyRetained = await start();
    await service.retain(explicitlyRetained);
    await service.reconcile();
    sinon.assert.calledThrice(provider.startWorkspace);
    assert.equal((await runs.findById(explicitlyRetained.id))?.status, 'retained');
  });

  it('retains a replacement when its parent finishes during launch even if stopping compute fails', async () => {
    const run = await start();
    provider.isWorkspaceRunning.resolves(false);
    provider.startWorkspace.onSecondCall().rejects(new Error('transient replacement failure'));
    await assert.rejects(service.reconcile(), /later reconciliation/);
    provider.startWorkspace.onThirdCall().callsFake(async () => {
      parentStatus = 'completed';
      return { runnerId: 'terminal-parent-candidate', status: 'running', startedAt: new Date() };
    });
    provider.stopWorkspace.withArgs('terminal-parent-candidate').rejects(new Error('stop unavailable'));

    await assert.rejects(service.reconcile(), /later reconciliation/);
    assert.equal((await runs.findById(run.id))?.status, 'retained');
    assert.equal((await knex('workspace_runs').where({ id: run.id }).first()).renewalTokenHash, null);
    provider.stopWorkspace.withArgs('terminal-parent-candidate').resolves();
    await service.reconcile();
    assert.equal((await runs.findById(run.id))?.runnerId, null);
    sinon.assert.calledThrice(provider.startWorkspace);
  });

  it('leaves provisioning compute starting without launching a duplicate and promotes only confirmed readiness', async () => {
    const run = await start();
    await knex('workspace_runs').where({ id: run.id }).update({ status: 'starting', lastActivityAt: new Date() });
    const inspect = sinon.stub<[string], Promise<'starting' | 'running' | 'stopped'>>().resolves('starting');
    Object.assign(provider, { inspectWorkspaceState: inspect });

    await service.reconcile();
    await service.reconcile();
    assert.equal((await runs.findById(run.id))?.status, 'starting');
    sinon.assert.calledOnce(provider.startWorkspace);
    sinon.assert.notCalled(provider.stopWorkspace);

    inspect.resolves('running');
    await service.reconcile();
    assert.equal((await runs.findById(run.id))?.status, 'running');
    sinon.assert.calledOnce(provider.startWorkspace);
  });

  it('leaves adopted compute and GUI credentials untouched when the launching owner loses its lease', async () => {
    let workspaceId = '';
    let adoptedCandidate = '';
    provider.startWorkspace.callsFake(async args => {
      workspaceId = args.runId;
      adoptedCandidate = `gaia-workspace-${args.runId}-${args.env.RUN_GENERATION}`;
      await knex('workspace_runs').where({ id: args.runId }).update({
        lifecycleLeaseOwner: 'replacement-owner', lifecycleLeaseExpiresAt: new Date(Date.now() + 120_000),
        status: 'running', runnerId: adoptedCandidate,
      });
      passwords.set(args.runId, 'replacement-owner-password');
      return { runnerId: adoptedCandidate, status: 'running', startedAt: new Date() };
    });

    await assert.rejects(service.start({
      userId: 'owner', parentRunId: 'run-one', conversationId: 'conversation',
      runnerImage: 'candidate-gui:latest', runnerProvider: 'docker', durable: true,
    }), /lease was lost/);

    sinon.assert.notCalled(provider.stopWorkspace);
    assert.equal(passwords.get(workspaceId), 'replacement-owner-password');
    const adopted = await knex('workspace_runs').where({ id: workspaceId }).first();
    assert.equal(adopted.lifecycleLeaseOwner, 'replacement-owner');
    assert.equal(adopted.status, 'running');
    assert.equal(adopted.runnerId, adoptedCandidate);
    assert(adopted.renewalTokenHash);
  });

  it('bounds a recovered startup attempt but never applies its timeout to an already active workspace', async () => {
    const run = await start();
    await knex('workspace_runs').where({ id: run.id }).update({ status: 'starting', lastActivityAt: new Date(Date.now() - 10_000) });
    const inspect = sinon.stub<[string], Promise<'starting' | 'running' | 'stopped'>>().resolves('starting');
    Object.assign(provider, { inspectWorkspaceState: inspect });

    await service.reconcile();
    assert.equal((await runs.findById(run.id))?.status, 'queued');
    assert.equal((await runs.findById(run.id))?.runnerId, null);
    sinon.assert.calledOnce(provider.startWorkspace);

    await service.reconcile();
    assert.equal((await runs.findById(run.id))?.status, 'running');
    assert.equal((await runs.findById(run.id))?.generation, 2);
    await knex('workspace_runs').where({ id: run.id }).update({ lastActivityAt: new Date(Date.now() - 10_000) });
    await service.reconcile();
    assert.equal((await runs.findById(run.id))?.status, 'running');
    sinon.assert.calledTwice(provider.startWorkspace);
    sinon.assert.calledOnce(provider.stopWorkspace);
  });

  it('leaves files retained when startup fails', async () => {
    provider.startWorkspace.rejects(new Error('test startup fault'));
    await assert.rejects(start(), /startup fault/);
    const { workspaces: [run] } = await durable.findCandidates({ userId: 'owner' });
    assert.equal(run.status, 'retained');
    sinon.assert.notCalled(provider.deleteStorage);
    await service.reconcile();
    sinon.assert.calledOnce(provider.startWorkspace);

  });

  it('refreshes GUI credential retention during renewal and rotates it on executor replacement', async () => {
    const { run, vncPassword } = await service.start({
      userId: 'owner', parentRunId: 'run-one', conversationId: 'conversation',
      runnerImage: 'candidate-gui:latest', runnerProvider: 'docker', durable: true,
    });
    assert(vncPassword);
    assert.equal(run.gui, true);
    assert.equal(provider.startWorkspace.firstCall.args[0].env.VNC_PASSWORD, vncPassword);
    const binding = { '5900/tcp': [{ HostIp: '192.0.2.10', HostPort: '' }] };
    assert.deepEqual(provider.startWorkspace.firstCall.args[0].ports?.portBindings, binding);
    const refresh = provider.startWorkspace.firstCall.args[0].env.RUN_REFRESH_TOKEN;
    await service.renewCredentials(run.id, refresh, 1);
    assert.equal(passwordWrites.length, 2);
    assert.equal(passwordWrites[1].ttl, 420);
    await service.retain(run);
    assert.equal(passwords.has(run.id), false);
    await service.attach('owner', 'conversation', 'run-two', [run.id]);
    assert.notEqual(passwords.get(run.id), vncPassword);
    assert.deepEqual(provider.startWorkspace.secondCall.args[0].ports?.portBindings, binding);
  });

  it('reports the provider filesystem and ignores user-supplied capabilities', async () => {
    const { run } = await service.start({
      userId: 'owner', parentRunId: 'run-one', conversationId: 'conversation',
      runnerImage: 'candidate:latest', runnerProvider: 'docker', durable: true,
      metadata: { filesystemCapabilities: { symbolicLinks: false } },
    });

    assert.equal(run.metadata.filesystemCapabilities.symbolicLinks, true);
    assert.equal(run.metadata.filesystemCapabilities.requiresRootImage, false);
    assert.equal(run.metadata.filesystemCapabilities.storage, 'docker-volume');
  });

  it('blocks attachment during deletion and refuses destructive work after lease loss', async () => {
    const run = await start();
    await service.retain(run);
    await knex('workspace_runs').where({ id: run.id }).update({ runnerId: 'leftover-container' });
    provider.stopWorkspace.callsFake(async () => {
      assert.equal((await runs.findById(run.id))?.status, 'deleting');
      await assert.rejects(service.attach('owner', 'conversation', 'run-two', [run.id]), /already controlled/);
      await knex('workspace_runs').where({ id: run.id }).update({ lifecycleLeaseExpiresAt: new Date(0) });
    });

    await assert.rejects(service.delete(run.id, 'owner'), /lease was lost/);
    sinon.assert.notCalled(provider.deleteStorage);
    assert.equal((await runs.findById(run.id))?.status, 'deleting');

    provider.stopWorkspace.resolves();
    await service.reconcile();
    assert.equal((await runs.findById(run.id))?.status, 'deleted');
    sinon.assert.calledOnce(provider.deleteStorage);
  });
});
