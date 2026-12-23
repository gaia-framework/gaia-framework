import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import express from 'express';
import { once } from 'node:events';
import { ComputersController } from '../../../src/modules/workspaces/infrastructure/api/computers/ComputersController.js';
import { ComputersRouter } from '../../../src/modules/workspaces/infrastructure/api/computers/ComputersRouter.js';
import { KnexDurableWorkspaceRepository } from '../../../src/modules/workspaces/infrastructure/persistence/dao/knex/KnexDurableWorkspaceRepository.js';
import createKnex, { type Knex } from 'knex';
import { up as createWorkspaces } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20260221025678_create_workspace_runs_table.js';
import { up as addDurability } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261019000100_add_durable_workspaces.js';
import { up as addPlacement } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000100_add_workspace_execution_placement.js';
import { up as addComputers, down as removeComputers } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000200_add_computers.js';
import { up as addPreferences } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261125000200_computer_preferences.js';
import { up as bindPreferencesToConversations } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261125000300_computer_preference_conversations.js';
import { KnexComputerRepository } from '../../../src/modules/workspaces/infrastructure/persistence/repositories/KnexComputerRepository.js';
import { ComputerAppServiceImpl } from '../../../src/modules/workspaces/application/services/computers/ComputerAppServiceImpl.js';
import { WorkspaceExecutionProfileRegistry } from '../../../src/modules/workspaces/domain/policies/WorkspaceExecutionProfileRegistry.js';
import { KnexWorkspaceRunDao } from '../../../src/modules/workspaces/infrastructure/persistence/dao/knex/KnexWorkspaceRunDao.js';
import { WorkspaceRunRepositoryImpl } from '../../../src/modules/workspaces/infrastructure/persistence/repositories/WorkspaceRunRepositoryImpl.js';
import { KnexMediaReferenceRecorder } from '../../../src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import type { ComputerComputeProvider } from '../../../src/modules/workspaces/domain/ports/providers/computers/ComputerComputeProvider.js';
import { createConfigService } from '../../../src/config/config.js';
import { createWorkspaceExecutionProfiles } from '../../../src/modules/workspaces/infrastructure/providers/WorkspaceExecutionProfileConfig.js';
import { WorkspaceAdmissionPlacementResolver } from '../../../src/modules/workspaces/application/services/computers/WorkspaceAdmissionPlacementResolver.js';

const originalDocker = { provider: 'docker' as const, profileId: 'legacy-docker',
  profileRevision: 'fc16336df70899bb114e5420361fc1b6302ea8b2a7ce0e5eff9beb60c29f28a0' };

class ComputeFixture implements ComputerComputeProvider {
  readonly prepared = new Set<string>();
  readonly stopped = new Set<string>();
  fail = false;

  async ensureReady(_computer: unknown, operationId: string) {
    if (this.fail) throw new Error('Owned compute unavailable');
    this.prepared.add(operationId);
  }

  async stop(_computer: unknown, operationId: string) { this.stopped.add(operationId); }
}

describe('Owned Computers with persisted lifecycle and admission', () => {
  const postgresUrl = process.env.GAIA_COMPUTERS_POSTGRES_URL;
  let schema: string | undefined;
  let knex: Knex;
  let repository: KnexComputerRepository;
  let computers: ComputerAppServiceImpl;
  let runs: WorkspaceRunRepositoryImpl;
  let compute: ComputeFixture;
  const profiles = new WorkspaceExecutionProfileRegistry([{
    id: 'local', revision: 'one', provider: 'docker', enabled: true,
    capabilities: { gui: true, durableStorage: true, symbolicLinks: true, storageKind: 'docker-volume', isolation: 'host-container' }
  },
  {
    id: 'legacy-docker', revision: originalDocker.profileRevision, provider: 'docker', enabled: false,
    capabilities: { gui: true, durableStorage: true, symbolicLinks: true, storageKind: 'docker-volume', isolation: 'host-container' }
  }], 'local');

  beforeEach(async () => {
    if (postgresUrl) {
      const url = new URL(postgresUrl);
      assert(['localhost', '127.0.0.1'].includes(url.hostname) && url.pathname === '/gaia_computers', 'Computer PostgreSQL tests require the isolated local database');
      schema = `computers_${randomUUID().replaceAll('-', '')}`;
      knex = createKnex({ client: 'pg', connection: postgresUrl, searchPath: [schema] });
      await knex.raw('create schema ??', [schema]);
    } else {
      knex = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    }
    await createWorkspaces(knex);
    await addDurability(knex);
    await addPlacement(knex);
    await addComputers(knex);
    await knex.schema.createTable('conversations', table => {
      table.string('id').primary();
      table.string('userId').notNullable();
    });
    await addPreferences(knex);
    await bindPreferencesToConversations(knex);
    repository = new KnexComputerRepository(knex);
    compute = new ComputeFixture();
    runs = new WorkspaceRunRepositoryImpl(new KnexWorkspaceRunDao(knex, new KnexMediaReferenceRecorder()));
    computers = new ComputerAppServiceImpl(repository, profiles, compute, runs);
  });

  afterEach(async function() {
    if (schema && this.currentTest?.state !== 'failed') await knex.raw('drop schema ?? cascade', [schema]);
    if (schema && this.currentTest?.state === 'failed') console.log(JSON.stringify({ retainedComputerSchema: schema }));
    await knex.destroy();
  });

  it('keeps user ownership authoritative across Computer and workspace queries', async () => {
    const alice = await computers.resolveForAdmission('alice');
    const bob = await computers.resolveForAdmission('bob');
    assert.notEqual(alice.id, bob.id);
    assert.deepEqual((await computers.list('alice')).computers.map(value => value.id), [alice.id]);
    await assert.rejects(computers.inspect('bob', alice.id), /Computer not found/);
    await assert.rejects(computers.listWorkspaces('bob', alice.id), /Computer not found/);
    await assert.rejects(computers.operate('bob', alice.id, 'stop', randomUUID()), /Computer not found/);
    await assert.rejects(runs.create({
      id: randomUUID(), userId: 'bob', computerId: alice.id, placement: alice.placement,
      runnerProvider: 'docker', runnerImage: 'fixture', status: 'starting'
    }), /not accepting/);
  });

  it('creates one stable default per owner and profile under concurrent admission', async () => {
    const [first, second] = await Promise.all([computers.resolveForAdmission('owner'), computers.resolveForAdmission('owner')]);
    assert.equal(first.id, second.id);
    assert.equal(first.status, 'ready');
    assert.equal(Number((await knex('workspace_computers').count({ count: '*' }).first())?.count), 1);
  });

  it('reuses the original default Computer and preserves its binding, preferences and durable workspace after the rename', async () => {
    const id = randomUUID(), now = new Date();
    await knex('workspace_computers').insert({ id, userId: 'owner', defaultProfileId: 'legacy-docker',
      name: 'legacy-docker', placement: JSON.stringify(originalDocker), status: 'ready', createdAt: now, updatedAt: now });
    const saved = await runs.create({ id: randomUUID(), userId: 'owner', computerId: id, placement: originalDocker,
      runnerProvider: 'docker', runnerImage: 'pinned', status: 'retained', durable: true, storageId: 'files', stateStorageId: 'journal' });
    await repository.setPreference('owner', id);
    const registry = createWorkspaceExecutionProfiles(createConfigService({ nodeEnv: 'test' }));
    const service = new ComputerAppServiceImpl(repository, registry, compute, runs);
    const resolver = new WorkspaceAdmissionPlacementResolver(registry, service);
    for (const profileId of [undefined, 'legacy-docker', 'local-docker']) {
      assert.equal((await service.resolveForAdmission('owner', undefined, profileId)).id, id);
      const result = await resolver.resolve({ userId: 'owner', computerId: id, profileId, runnerProvider: 'docker', runnerImage: 'fixture' }, 'docker');
      assert.deepEqual(result.placement, originalDocker);
    }
    const page = await service.list('owner');
    assert.deepEqual(page.executionProfiles, ['local-docker']);
    assert.equal(page.defaultComputerId, id);
    assert.deepEqual(page.computers.map(item => item.name), ['Local Docker']);
    assert.deepEqual((await runs.findById(saved.id))?.placement, originalDocker);
    const binding = await knex('workspace_storage_bindings').where({ workspaceId: saved.id }).first();
    assert.deepEqual([binding.computerId, binding.workspaceStorageRef, binding.stateStorageRef], [id, 'files', 'journal']);
    await assert.rejects(service.resolveForAdmission('owner', id, 'other'), /overridden/);
  });

  it('keeps built-in and custom local-docker defaults distinct across configuration changes and binds unplaced rows once', async () => {
    const builtin = new ComputerAppServiceImpl(repository, createWorkspaceExecutionProfiles(createConfigService({ nodeEnv: 'test' })), compute, runs);
    const configured = createWorkspaceExecutionProfiles(createConfigService({ nodeEnv: 'test',
      'workspace-execution': { defaultProfile: 'local-docker', profiles: { 'local-docker': { provider: 'docker' } } },
    }));
    const custom = new ComputerAppServiceImpl(repository, configured, compute, runs);
    const first = await custom.resolveForAdmission('owner');
    const local = await builtin.resolveForAdmission('owner');
    assert.equal(first.placement.profileId, 'local-docker');
    assert.equal(first.placement.profileRevision, originalDocker.profileRevision);
    assert.equal(local.placement.profileId, 'local-docker');
    assert.equal(local.defaultProfileId, 'local-docker');
    assert.notEqual(local.placement.profileRevision, first.placement.profileRevision);
    assert.notEqual(local.id, first.id);
    assert.equal((await custom.resolveForAdmission('owner')).id, first.id);
    assert.equal((await builtin.resolveForAdmission('owner')).id, local.id);
    const inventory = await custom.list('owner');
    assert.deepEqual(inventory.computers.filter(item => item.defaultProfileId === 'local-docker').map(item => item.id), [first.id]);
    await assert.rejects(custom.resolveForAdmission('owner', local.id), { code: 'workspace_profile_disabled' });
    await assert.rejects(builtin.resolveForAdmission('owner', first.id), { code: 'workspace_profile_changed' });
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    for (const [index, placement] of [undefined, originalDocker, first.placement].entries()) {
      await runs.create({ id: ids[index], placement, userId: 'owner', runnerProvider: 'docker', runnerImage: 'pinned',
        status: 'retained', durable: true, storageId: `files-${index}`, stateStorageId: `journal-${index}` });
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.equal((await custom.list('owner')).computers.length, 2);
      assert.equal((await builtin.list('owner')).computers.length, 2);
      assert.deepEqual(await Promise.all(ids.map(async id => (await runs.findById(id))?.computerId)), [local.id, local.id, first.id]);
      assert.equal(Number((await knex('workspace_storage_bindings').count({ count: '*' }).first())?.count), 3);
    }
  });

  it('reads a complete owner-scoped workspace page without a lookup per item', async () => {
    const computer = await computers.resolveForAdmission('alice');
    const other = await computers.create('alice', { name: 'Other Computer' });
    const ids = [randomUUID(), randomUUID(), randomUUID()].sort();
    const row = {
      computerId: computer.id, userId: 'alice', runnerProvider: 'docker', runnerImage: 'fixture',
      placement: JSON.stringify(computer.placement), status: 'retained', durable: true, lifecycleLeaseOwner: 'private-lease',
    };
    await knex('workspace_runs').insert([
      ...[ids[2], ids[0], ids[1]].map(id => ({ ...row, id })),
      { ...row, id: randomUUID(), status: 'deleted' },
      { ...row, id: randomUUID(), computerId: other.id },
    ]);

    const statements: string[] = [];
    const recordQuery = (query: { sql: string }) => statements.push(query.sql);
    knex.on('query', recordQuery);
    const page = await computers.listWorkspaces('alice', computer.id, { limit: 2 });
    knex.off('query', recordQuery);

    // The legacy placement check and the page each read workspace_runs once.
    assert.equal(statements.filter(sql => sql.includes('workspace_runs')).length, 2);
    assert.deepEqual(page.workspaces.map(run => run.id), ids.slice(0, 2));
    assert.equal(page.nextCursor, ids[1]);
    assert.deepEqual(page.workspaces[0].placement, computer.placement);
    assert(page.workspaces[0].createdAt instanceof Date);
    assert.equal(page.workspaces[0].durable, true);
    assert(!('lifecycleLeaseOwner' in page.workspaces[0]));

    const last = await computers.listWorkspaces('alice', computer.id, { limit: 2, cursor: page.nextCursor });
    assert.deepEqual(last.workspaces.map(run => run.id), ids.slice(2));
    assert.equal(last.nextCursor, undefined);
    assert.deepEqual((await runs.listForComputer(computer.id, 'bob')).workspaces, []);
  });

  it('persists a new machine default as stopped instead of admitting work on local Docker', async () => {
    const machineProfiles = createWorkspaceExecutionProfiles(createConfigService({
      nodeEnv: 'test', 'workspace-execution': {
        defaultProfile: 'vm', profiles: {
          vm: {
            provider: 'docker', machine: {
              architecture: 'linux/amd64',
              supervisorImage: `sha256:${'a'.repeat(64)}`, workloadImage: `sha256:${'b'.repeat(64)}`, cpuMillis: 1000, memoryBytes: 536_870_912
            }
          }
        },
      }
    }));
    const service = new ComputerAppServiceImpl(repository, machineProfiles, compute, runs);
    await assert.rejects(service.resolveForAdmission('machine-owner'), /not accepting/);
    await assert.rejects(service.resolveForAdmission('machine-owner'), /not accepting/);
    const page = await repository.listOwned('machine-owner');
    assert.equal(page.computers.length, 1);
    assert.equal(page.computers[0].status, 'stopped');
    assert.equal(page.computers[0].assignmentGeneration, 0);
    assert.equal(compute.prepared.size, 0);
    assert.equal((await computers.resolveForAdmission('legacy-owner')).status, 'ready');
  });

  it('binds old and already-profiled workspaces without moving files or changing identities', async () => {
    const old = await runs.create({
      id: randomUUID(), userId: 'owner', runnerProvider: 'docker', runnerImage: 'fixture',
      status: 'retained', durable: true, storageId: 'existing-files', stateStorageId: 'existing-state'
    });
    const placed = await runs.create({
      id: randomUUID(), userId: 'owner', runnerProvider: 'docker', runnerImage: 'fixture', status: 'retained',
      placement: { profileId: 'local', profileRevision: 'one', provider: 'docker' }
    });
    const page = await computers.list('owner');
    assert.equal(page.computers.length, 2);
    const oldBound = await runs.findById(old.id);
    const placedBound = await runs.findById(placed.id);
    assert.equal(oldBound?.storageId, 'existing-files');
    assert.equal(oldBound?.stateStorageId, 'existing-state');
    assert.equal(oldBound?.placement?.profileId, 'legacy-docker');
    assert.equal(placedBound?.placement?.profileId, 'local');
    assert.notEqual(oldBound?.computerId, placedBound?.computerId);
    assert.equal((await knex('workspace_storage_bindings').where({ workspaceId: old.id }).first()).workspaceStorageRef, 'existing-files');
    assert.equal((await computers.list('owner')).computers.length, 2);
  });

  it('preserves unplaced files when listing Computers during deletion of their default', async () => {
    const computer = await computers.resolveForAdmission('owner');
    const retained = await runs.create({
      id: randomUUID(), userId: 'owner', runnerProvider: 'docker', runnerImage: 'fixture',
      placement: computer.placement, status: 'retained', durable: true,
      storageId: 'original-files', stateStorageId: 'original-state',
    });

    // The provider stops the old Computer after deletion acquires its lifecycle lock.
    compute.stop = async () => {
      await assert.rejects(computers.list('owner'), { code: 'computer_conflict' });
      assert.equal((await runs.findById(retained.id))?.computerId, undefined);
      assert.equal(await knex('workspace_storage_bindings').where({ workspaceId: retained.id }).first(), undefined);
    };
    await computers.operate('owner', computer.id, 'delete', randomUUID());

    const page = await computers.list('owner');
    assert.equal(page.computers.length, 1);
    const replacement = page.computers[0];
    assert.notEqual(replacement.id, computer.id);
    assert.equal((await runs.findById(retained.id))?.computerId, replacement.id);
    const binding = await knex('workspace_storage_bindings').where({ workspaceId: retained.id }).first();
    assert.equal(binding.computerId, replacement.id);
    assert.equal(binding.workspaceStorageRef, 'original-files');
    assert.equal(binding.stateStorageRef, 'original-state');
  });

  it('drains atomically, blocks new admission and refuses stopping active work', async () => {
    const computer = await computers.resolveForAdmission('owner');
    const run = await runs.create({
      id: randomUUID(), userId: 'owner', computerId: computer.id, placement: computer.placement,
      runnerProvider: 'docker', runnerImage: 'fixture', status: 'starting'
    });
    await computers.operate('owner', computer.id, 'drain', randomUUID());
    await assert.rejects(computers.resolveForAdmission('owner', computer.id), /not accepting/);
    await assert.rejects(runs.create({
      id: randomUUID(), userId: 'owner', computerId: computer.id, placement: computer.placement,
      runnerProvider: 'docker', runnerImage: 'fixture', status: 'starting'
    }), /not accepting/);
    await assert.rejects(computers.operate('owner', computer.id, 'stop', randomUUID()), /Stop active work/);
    await runs.transitionStatus(run.id, ['starting'], 'failed');
    assert.equal((await computers.operate('owner', computer.id, 'stop', randomUUID()))?.status, 'stopped');
    assert.equal((await runs.findById(run.id))?.status, 'failed');
  });

  it('preserves retained storage and requires explicit workspace deletion first', async () => {
    const computer = await computers.resolveForAdmission('owner');
    const run = await runs.create({
      id: randomUUID(), userId: 'owner', computerId: computer.id, placement: computer.placement,
      runnerProvider: 'docker', runnerImage: 'fixture', status: 'retained', durable: true, storageId: 'original-files', stateStorageId: 'original-state'
    });
    const binding = await knex('workspace_storage_bindings').where({ workspaceId: run.id }).first();
    assert.equal(binding.workspaceStorageRef, 'original-files');
    await computers.operate('owner', computer.id, 'stop', randomUUID());
    await assert.rejects(computers.operate('owner', computer.id, 'delete', randomUUID()), /explicitly delete retained workspaces/);
    assert.equal((await knex('workspace_storage_bindings').first()).workspaceStorageRef, 'original-files');
    await assert.rejects(removeComputers(knex), /persisted execution bindings/);
  });

  it('blocks retained executor restart after drain and keeps deletion bindings consistent', async () => {
    const computer = await computers.resolveForAdmission('owner');
    const run = await runs.create({
      id: randomUUID(), userId: 'owner', computerId: computer.id, placement: computer.placement,
      runnerProvider: 'docker', runnerImage: 'fixture', status: 'retained', durable: true, generation: 0,
      storageId: 'retained-files', stateStorageId: 'retained-receipts'
    });
    const durable = new KnexDurableWorkspaceRepository(knex, runs);
    assert.equal(await durable.acquire(run.id, 0, 'lease', 30_000), true);
    await computers.operate('owner', computer.id, 'drain', randomUUID());
    await assert.rejects(durable.update(run.id, 'lease', { status: 'starting' }), /not accepting/);
    assert.equal((await runs.findById(run.id))?.status, 'retained');
    await durable.update(run.id, 'lease', { status: 'deleted' });
    assert.equal((await knex('workspace_storage_bindings').where({ workspaceId: run.id }).first()).status, 'deleted');
    const deletionId = randomUUID();
    assert.equal(await computers.operate('owner', computer.id, 'delete', deletionId), null);
    assert.equal(await computers.operate('owner', computer.id, 'delete', deletionId), null);
  });

  it('exercises authenticated HTTP management and rejects forged ownership and host specifications', async () => {
    const app = express();
    app.use(express.json());
    const router = new ComputersRouter(new ComputersController(computers), {
      authenticate(req, res, next) {
        const userId = req.header('authorization');
        if (!userId) {
          res.sendStatus(401);
          return;
        }
        Object.assign(req, { userId });
        next();
      }
    });
    app.use('/computers', router.router);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address !== 'string');
    const endpoint = `http://127.0.0.1:${address.port}/computers`;
    const request = (path: string, userId: string, body?: unknown) => fetch(`${endpoint}${path}`, {
      method: body ? 'POST' : 'GET', headers: { authorization: userId, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    try {
      assert.equal((await fetch(endpoint)).status, 401);
      assert.equal((await request('', 'alice', { name: 'unsafe', hostPath: '/etc' })).status, 400);
      const creation = await request('', 'alice', { name: 'Alice Computer' });
      assert.equal(creation.status, 201);
      const computer = await creation.json() as { id: string };
      assert.equal((await request(`/${computer.id}`, 'bob')).status, 404);
      assert.equal((await request(`/${computer.id}/workspaces`, 'bob')).status, 404);
      assert.equal((await request(`/${computer.id}/operations`, 'bob', { action: 'start', operationId: randomUUID() })).status, 404);
      assert.equal((await request(`/${computer.id}/operations`, 'alice', { action: 'start', operationId: randomUUID() })).status, 200);
      const saved = await computers.inspect('alice', computer.id);
      await runs.create({
        id: randomUUID(), computerId: computer.id, placement: saved.placement, userId: 'alice',
        runnerProvider: 'docker', runnerImage: 'fixture', status: 'retained', metadata: { credential: 'PRIVATE' }
      });
      const listing = await request(`/${computer.id}/workspaces`, 'alice');
      const contents = await listing.text();
      assert(!contents.includes('PRIVATE'));
      assert(!contents.includes('metadata'));
      assert.equal((JSON.parse(contents) as { workspaces: unknown[] }).workspaces.length, 1);
      assert.equal((await request('?limit=101', 'alice')).status, 400);
      assert.equal((await request('?limit=1&limit=2', 'alice')).status, 400);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('retains failed operations and resumes an accepted operation after service restart', async () => {
    const computer = await computers.create('owner', { name: 'My Linux Computer' });
    const failedId = randomUUID();
    compute.fail = true;
    await assert.rejects(computers.operate('owner', computer.id, 'start', failedId), /Owned compute unavailable/);
    assert.equal((await computers.inspect('owner', computer.id)).status, 'recovery_required');
    compute.fail = false;
    const restarted = new ComputerAppServiceImpl(new KnexComputerRepository(knex), profiles, compute, runs);
    await assert.rejects(restarted.operate('owner', computer.id, 'start', failedId), /failed request/);
    const id = randomUUID();
    const digest = createHash('sha256').update(JSON.stringify({ userId: 'owner', id: computer.id, action: 'start' })).digest('hex');
    const accepted = await repository.beginOperation({ id, computerId: computer.id, userId: 'owner', action: 'start', requestDigest: digest });
    await compute.ensureReady(computer, accepted.id);
    assert.equal((await knex('workspace_computer_operations').where({ id }).first()).status, 'pending');
    const resumed = await restarted.operate('owner', computer.id, 'start', id);
    assert.equal(resumed?.status, 'ready');
    await restarted.operate('owner', computer.id, 'start', id);
    assert.equal(compute.prepared.size, 1);
    assert.equal((await knex('workspace_computer_operations').where({ id: failedId }).first()).status, 'failed');
  });

  it('returns the original success when a concurrent delete finishes before inspection', async () => {
    const computer = await computers.create('owner', { name: 'Disposable Computer' });
    const operationId = randomUUID();
    const replayRepository = new KnexComputerRepository(knex);
    const begin = replayRepository.beginOperation.bind(replayRepository);
    let stops = 0;
    compute.stop = async () => { stops += 1; };

    replayRepository.beginOperation = async (...args) => {
      const observed = await begin(...args);
      if (observed.status === 'pending') {
        assert.equal(await computers.operate('owner', computer.id, 'delete', operationId), null);
      }
      return observed;
    };

    const replay = new ComputerAppServiceImpl(replayRepository, profiles, compute, runs);
    assert.equal(await replay.operate('owner', computer.id, 'delete', operationId), null);
    assert.equal(stops, 1);
  });

  it('preserves the completed delete when another finisher returns or fails late', async () => {
    const computer = await computers.create('owner', { name: 'Disposable Computer' });
    const operation = await repository.beginOperation({
      id: randomUUID(), computerId: computer.id, userId: 'owner', action: 'delete', requestDigest: 'test-delete',
    });

    await repository.finishOperation(operation, 'deleted');
    await repository.failOperation(operation);
    assert.equal((await repository.finishOperation(operation, 'deleted')).status, 'deleted');
    assert.equal((await knex('workspace_computer_operations').where({ id: operation.id }).first()).status, 'succeeded');
  });

  it('serializes a late failure behind the Computer lock held by a successful finisher', async function () {
    if (!postgresUrl) this.skip();
    const computer = await computers.create('owner', { name: 'Concurrent Computer' });
    const operation = await repository.beginOperation({
      id: randomUUID(), computerId: computer.id, userId: 'owner', action: 'start', requestDigest: 'test-start',
    });

    const holder = await knex.transaction();
    let notify!: () => void;
    const attempted = new Promise<void>(resolve => { notify = resolve; });
    const observe = ({ sql }: { sql: string }) => {
      if (sql.includes('"workspace_computers"')) notify();
    };
    let failure: Promise<void> | undefined;
    try {
      await holder('workspace_computers').where({ id: computer.id }).forUpdate().first();
      knex.on('query', observe);
      failure = repository.failOperation(operation);
      await Promise.race([attempted, failure.then(() => assert.fail('Failure bypassed the Computer lock'))]);
      knex.off('query', observe);

      // While the second transaction waits for this Computer, its operation row must remain available.
      await holder('workspace_computer_operations').where({ id: operation.id }).forUpdate().noWait().first();
      await new KnexComputerRepository(holder).finishOperation(operation, 'ready');
      await holder.commit();
      await failure;
      assert.equal((await computers.inspect('owner', computer.id)).status, 'ready');
      assert.equal((await knex('workspace_computer_operations').where({ id: operation.id }).first()).status, 'succeeded');
    } finally {
      knex.off('query', observe);
      if (!holder.isCompleted()) await holder.rollback();
      await failure;
    }
  });

  it('does not reuse a lifecycle identity for another action or owner', async () => {
    const computer = await computers.create('owner', { name: 'Test' });
    const id = randomUUID();
    await computers.operate('owner', computer.id, 'start', id);
    await assert.rejects(computers.operate('owner', computer.id, 'stop', id), /Operation identity/);
    await assert.rejects(computers.operate('other', computer.id, 'start', id), /Operation identity/);
    assert.equal(compute.stopped.size, 0);
  });
});
