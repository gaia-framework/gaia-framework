import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import createKnex, { type Knex } from 'knex';
import { operationDigest, type MachineOperation } from '@gaia-framework/workspace-machine-protocol';
import type { WorkspaceRun } from '../../../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type { WorkspaceRunRepository } from '../../../../domain/ports/repositories/WorkspaceRunRepository.js';
import { KnexDurableWorkspaceRepository } from './KnexDurableWorkspaceRepository.js';

/** Real SQL reads of the original launch/assignment provenance, not a replacement authority. */
describe('Knex durable GUI starting transport', () => {
  let knex: Knex, repository: KnexDurableWorkspaceRepository, run: WorkspaceRun, owner: string, machineId: string;
  let spec: Extract<MachineOperation, { kind: 'workspace.ensure' }>['spec'];
  beforeEach(async () => {
    knex = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await knex.schema.createTable('workspace_runs', table => {
      for (const name of ['id', 'userId', 'parentRunId', 'conversationId', 'computerId', 'status', 'runnerId', 'lifecycleLeaseOwner']) table.string(name);
      table.boolean('durable');
      table.boolean('gui');
      table.integer('generation');
      table.timestamp('lifecycleLeaseExpiresAt');
    });
    await knex.schema.createTable('workspace_computers', table => {
      for (const name of ['id', 'userId', 'status']) table.string(name);
      table.json('placement');
      table.integer('assignmentGeneration');
      table.integer('revision');
    });
    await knex.schema.createTable('workspace_execution_machines', table => {
      for (const name of ['id', 'computerId', 'userId', 'status']) table.string(name);
      table.integer('assignmentGeneration');
      table.integer('credentialEpoch');
    });
    await knex.schema.createTable('workspace_machine_operations', table => {
      for (const name of ['id', 'machineId', 'computerId', 'userId', 'workspaceId', 'state', 'requestDigest',
        'lifecycleLeaseOwner']) table.string(name);
      table.integer('assignmentGeneration');
      table.integer('workspaceGeneration');
      table.integer('lifecycleLeaseGeneration');
      table.json('operation');
    });
    await knex.schema.createTable('workspace_interrupted_start_fences', table => {
      table.string('parentRunId');
      table.string('userId');
      table.string('workspaceId');
    });
    for (const name of ['registrations', 'state', 'policies', 'reservations']) {
      await knex.schema.createTable(`workspace_machine_capacity_${name}`, table => {
        table.string('computerId');
        table.string('accounting');
        table.string('id');
        table.integer('cpuMillis');
        table.bigInteger('memoryBytes');
        if (name === 'reservations') {
          for (const field of ['ensureOperationId', 'machineId', 'userId', 'workspaceId', 'requestDigest', 'specDigest']) table.string(field);
          table.integer('assignmentGeneration');
          table.integer('writerGeneration');
        }
      });
    }
    owner = randomUUID();
    machineId = randomUUID();
    const placement = { provider: 'docker' as const, profileId: 'gui-vm', profileRevision: 'one' };
    run = {
      id: randomUUID(), userId: 'owner', parentRunId: randomUUID(), conversationId: 'conversation', computerId: randomUUID(),
      generation: 1, status: 'starting', durable: true, gui: true, runnerId: 'original-runner', placement,
      runnerImage: `sha256:${'a'.repeat(64)}`, runnerProvider: 'docker', createdAt: new Date()
    };
    await knex('workspace_runs').insert({
      id: run.id, userId: run.userId, parentRunId: run.parentRunId, conversationId: run.conversationId,
      computerId: run.computerId, generation: 1, status: 'starting', durable: true, gui: true, runnerId: run.runnerId,
      lifecycleLeaseOwner: owner, lifecycleLeaseExpiresAt: new Date(Date.now() + 60_000)
    });
    await knex('workspace_computers').insert({
      id: run.computerId, userId: run.userId, status: 'ready',
      placement: JSON.stringify(placement), assignmentGeneration: 1, revision: 1
    });
    await knex('workspace_execution_machines').insert({
      id: machineId, computerId: run.computerId, userId: run.userId,
      status: 'enrolled', assignmentGeneration: 1, credentialEpoch: 1
    });
    const request = {
      version: 1 as const, id: randomUUID(), kind: 'workspace.ensure' as const,
      binding: { machineId, computerId: run.computerId!, userId: run.userId, assignmentGeneration: 1, workspaceId: run.id, workspaceGeneration: 1 },
      spec: { supervisorImage: run.runnerImage, workloadImage: `sha256:${'b'.repeat(64)}`, gui: true, cpuMillis: 1000, memoryBytes: 2 * 1024 ** 3 }
    };
    const operation = { ...request, requestDigest: operationDigest(request) };
    spec = request.spec;
    await knex('workspace_machine_operations').insert({
      id: operation.id, ...operation.binding, state: 'prepared',
      requestDigest: operation.requestDigest, operation: JSON.stringify(operation),
      lifecycleLeaseOwner: owner, lifecycleLeaseGeneration: 1
    });
    repository = new KnexDurableWorkspaceRepository(knex, {} as WorkspaceRunRepository);
  });
  afterEach(async () => { await knex.destroy(); });

  it('admits the original guest-local launch without native holds', async () => {
    assert.equal(await repository.verifyStartingGuiTransport(run, spec), true);
    assert.equal(await repository.verifyStartingGuiTransport(run, { ...spec, cpuMillis: 2000 }), false);
    assert.equal(await knex.schema.hasColumn('workspace_machine_operations', 'operationVersion'), false);
  });

  it('refuses hybrid capacity rows without reading capacity authority or proof payloads', async () => {
    await knex.schema.alterTable('workspace_machine_operations', table => {
      table.integer('operationVersion').notNullable().defaultTo(1);
      table.string('capacityReservationId');
      table.json('capacityDispatchAuthority');
      table.json('capacityRetirementProof');
    });
    assert.equal(await repository.verifyStartingGuiTransport(run, spec), true);
    for (const [field, value] of Object.entries({
      operationVersion: 3, capacityReservationId: randomUUID(),
      capacityDispatchAuthority: JSON.stringify({ synthetic: true }), capacityRetirementProof: JSON.stringify({ synthetic: true })
    })) {
      await knex('workspace_machine_operations').update({ [field]: value });
      assert.equal(await repository.verifyStartingGuiTransport(run, spec), false);
      await knex('workspace_machine_operations').update({ [field]: field === 'operationVersion' ? 1 : null });
    }
  });

  it('refuses incomplete hybrid operation schemas', async () => {
    await knex.schema.alterTable('workspace_machine_operations', table => { table.integer('operationVersion').defaultTo(1); });
    assert.equal(await repository.verifyStartingGuiTransport(run, spec), false);
  });
  it('refuses a superseded lease, expired lease, wrong generation, or fenced original parent', async () => {
    assert.equal(await repository.verifyStartingGuiTransport({ ...run, generation: 2 }, spec), false);
    await knex('workspace_runs').update({ lifecycleLeaseOwner: randomUUID() });
    assert.equal(await repository.verifyStartingGuiTransport(run, spec), false);
    await knex('workspace_runs').update({ lifecycleLeaseOwner: owner, lifecycleLeaseExpiresAt: new Date(Date.now() - 1) });
    assert.equal(await repository.verifyStartingGuiTransport(run, spec), false);
    await knex('workspace_runs').update({ lifecycleLeaseExpiresAt: new Date(Date.now() + 60_000) });
    await knex('workspace_interrupted_start_fences').insert({ parentRunId: run.parentRunId, userId: run.userId, workspaceId: run.id });
    assert.equal(await repository.verifyStartingGuiTransport(run, spec), false);
  });
  it('refuses changed Computer owner/assignment/placement and a revoked original machine', async () => {
    for (const update of [{ userId: 'foreign' }, { assignmentGeneration: 2 }, { placement: JSON.stringify({ ...run.placement, profileRevision: 'changed' }) }]) {
      await knex('workspace_computers').update(update);
      assert.equal(await repository.verifyStartingGuiTransport(run, spec), false);
      await knex('workspace_computers').update({ userId: run.userId, assignmentGeneration: 1, placement: JSON.stringify(run.placement) });
    }
    await knex('workspace_execution_machines').update({ status: 'revoked' });
    assert.equal(await repository.verifyStartingGuiTransport(run, spec), false);
  });
  it('never falls back from native registration/state/policy/hold to ordinary ensure', async () => {
    for (const name of ['registrations', 'state', 'policies', 'reservations']) {
      const table = `workspace_machine_capacity_${name}`;
      await knex(table).insert({ computerId: run.computerId, accounting: 'held', id: randomUUID(), cpuMillis: 1000, memoryBytes: 2 * 1024 ** 3 });
      assert.equal(await repository.verifyStartingGuiTransport(run, spec), false);
      await knex(table).delete();
    }
  });
  it('refuses unknown operation versions, altered request digests and duplicate current ensure owners', async () => {
    const saved = await knex('workspace_machine_operations').first();
    const original = JSON.parse(saved.operation);
    for (const operation of [{ ...original, version: 2 }, { ...original, requestDigest: 'f'.repeat(64) }]) {
      await knex('workspace_machine_operations').update({ operation: JSON.stringify(operation) });
      assert.equal(await repository.verifyStartingGuiTransport(run, spec), false);
    }
    await knex('workspace_machine_operations').update({ operation: JSON.stringify(original) });
    const { requestDigest: _digest, ...request } = original;
    const replacement = { ...request, id: randomUUID() };
    const duplicate = { ...replacement, requestDigest: operationDigest(replacement) };
    await knex('workspace_machine_operations').insert({
      ...saved, id: duplicate.id,
      requestDigest: duplicate.requestDigest, operation: JSON.stringify(duplicate)
    });
    assert.equal(await repository.verifyStartingGuiTransport(run, spec), false);
  });

  for (const state of ['rejected', 'outcome_unknown'] as const) {
    it(`refuses a conflicting ${state} original ensure instead of selecting the prepared success`, async () => {
      const saved = await knex('workspace_machine_operations').first();
      const original = JSON.parse(saved.operation);
      const { requestDigest: _digest, ...request } = original;
      const replacement = { ...request, id: randomUUID() };
      const conflict = { ...replacement, requestDigest: operationDigest(replacement) };
      await knex('workspace_machine_operations').insert({
        ...saved, id: conflict.id, state,
        requestDigest: conflict.requestDigest, operation: JSON.stringify(conflict)
      });
      assert.equal(await repository.verifyStartingGuiTransport(run, spec), false);
    });
  }
  it('refuses a missing current lease and a changed original runner identity', async () => {
    assert.equal(await repository.verifyStartingGuiTransport({ ...run, runnerId: 'replacement-runner' }, spec), false);
    await knex('workspace_runs').update({ lifecycleLeaseOwner: null });
    assert.equal(await repository.verifyStartingGuiTransport(run, spec), false);
  });
});
