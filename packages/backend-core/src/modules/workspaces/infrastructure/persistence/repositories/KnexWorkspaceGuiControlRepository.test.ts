import { isWorkspaceGuiControlBeforeSend } from '../../../../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import { WorkspaceGuiControlError } from '../../../domain/models/WorkspaceGuiControl.js';
import assert from 'node:assert/strict';
import { WorkspaceExecutionProfileRegistry } from '../../../domain/policies/WorkspaceExecutionProfileRegistry.js';
import createKnex, { type Knex } from 'knex';
import { admitGuiInput, handoffGuiControl, initialGuiControl, type WorkspaceGuiBinding } from '../../../domain/models/WorkspaceGuiControl.js';
import { KnexWorkspaceGuiControlRepository } from './KnexWorkspaceGuiControlRepository.js';
import { up, down } from '../db/knex/migrations/workspace_runs/20261027000100_add_workspace_gui_control.js';

import { up as addActivities } from '../db/knex/migrations/workspace_runs/20261113001000_add_workspace_gui_activities.js';

const binding: WorkspaceGuiBinding = {
  workspaceId: '0b72cd67-cc45-433b-bb46-5fa410e66881', userId: 'owner',
  parentRunId: '614c52da-a4a1-46da-8b3e-8f859f2af084', generation: 1
};
const privateGui = {
  architecture: 'linux/amd64', supervisorImage: 'sha256:' + '1'.repeat(64),
  workloadImage: 'sha256:' + '2'.repeat(64), cpuMillis: 1000, memoryBytes: 2 * 1024 ** 3, guiProfile: 'gui-v1'
} as const;
const profile = {
  id: 'clone-gui', revision: 'reviewed', provider: 'docker', enabled: true,
  capabilities: { gui: true, durableStorage: true, symbolicLinks: true, storageKind: 'machine-ext4', isolation: 'dedicated-machine' },
  machine: { ...privateGui, guiActivityVersion: 1 }
} as const;
const legacy = { ...profile, id: 'original-gui', revision: 'original', machine: privateGui };
const profiles = new WorkspaceExecutionProfileRegistry([legacy, profile], legacy.id);
const placement = { profileId: profile.id, profileRevision: profile.revision, provider: profile.provider };
const human = { kind: 'human' as const, sessionId: 'tab-one' };

/** SQLite source tests prove durable CAS behavior; they do not qualify PostgreSQL cross-process locking. */
describe('KnexWorkspaceGuiControlRepository', () => {
  let knex: Knex;
  let repository: KnexWorkspaceGuiControlRepository;

  beforeEach(async () => {
    knex = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await knex.schema.createTable('workspace_runs', table => {
      table.uuid('id').primary();
      table.string('userId');
      table.uuid('parentRunId');
      table.string('status');
      table.boolean('durable');
      table.boolean('gui');
      table.integer('generation');
      table.timestamp('createdAt');
      table.string('computerId');
      table.json('placement');
      table.json('metadata');
      table.timestamp('expiresAt');
      table.integer('maxDurationMs');
    });
    await up(knex);
    await addActivities(knex);
    await knex('workspace_runs').insert({
      id: binding.workspaceId, userId: binding.userId, parentRunId: binding.parentRunId,
      computerId: 'computer', placement: JSON.stringify(placement),
      generation: 1, status: 'running', durable: true, gui: true, createdAt: new Date()
    });
    repository = new KnexWorkspaceGuiControlRepository(knex, profiles);
  });
  afterEach(async () => { await knex.destroy(); });

  it('brands only exact original human-control refusal before inserting an activity', async () => {
    const before = await knex('workspace_runs').first();
    assert(await repository.compareAndSwap(null, initialGuiControl(binding, human)));
    await assert.rejects(repository.beginActivity(binding, { operationId: 'held', action: 'exec', requestHash: 'a'.repeat(64) }), error =>
      error instanceof WorkspaceGuiControlError && error.code === 'control_conflict' && isWorkspaceGuiControlBeforeSend(error));
    assert.equal(await knex('workspace_gui_activities').first(), undefined);
    assert.deepEqual(await knex('workspace_runs').first(), before);
    await assert.rejects(repository.beginActivity({ ...binding, generation: 2 }, { operationId: 'held', action: 'exec', requestHash: 'a'.repeat(64) }), error =>
      error instanceof WorkspaceGuiControlError && !isWorkspaceGuiControlBeforeSend(error));
  });

  it('uses the locked placement even if metadata claims activity support on an old workspace', async () => {
    await knex('workspace_runs').where({ id: binding.workspaceId }).update({
      placement: JSON.stringify({ provider: legacy.provider, profileId: legacy.id, profileRevision: legacy.revision }),
      metadata: JSON.stringify({ guiActivityVersion: 1 }),
    });
    const activity = { operationId: 'original', action: 'github_credential', requestHash: 'e'.repeat(64) };
    assert.equal(await repository.beginActivity(binding, activity), false);
    assert.equal(await knex('workspace_gui_activities').first(), undefined);
    assert(await repository.compareAndSwap(null, initialGuiControl(binding, human)));
    await knex('workspace_runs').where({ id: binding.workspaceId }).update({
      placement: JSON.stringify({ ...placement, profileRevision: 'wrong' }),
    });
    await assert.rejects(repository.beginActivity(binding, activity), /profile changed/i);
  });

  it('creates no implicit controller during migration', async () => {
    assert.equal(await repository.find(binding), null);
    assert.equal((await knex('workspace_runs').first()).gui, 1);
  });

  it('permits exactly one competing initial claim from independent repository instances', async () => {
    const other = new KnexWorkspaceGuiControlRepository(knex, profiles);
    const outcomes = await Promise.all([
      repository.compareAndSwap(null, initialGuiControl(binding, human)),
      other.compareAndSwap(null, initialGuiControl(binding, { kind: 'human', sessionId: 'tab-two' })),
    ]);
    assert.equal(outcomes.filter(Boolean).length, 1);
    assert.equal((await repository.find(binding))?.revision, 1);
  });

  it('checks pending activities and controller changes against the same generation across repository instances', async () => {
    const other = new KnexWorkspaceGuiControlRepository(knex, profiles);
    const typed = { operationId: 'typed', action: 'write_file', requestHash: 'a'.repeat(64) };
    const shell = { operationId: 'shell', action: 'exec', requestHash: 'b'.repeat(64) };
    const first = initialGuiControl(binding, human);
    await repository.beginActivity(binding, typed);
    assert.deepEqual(await other.findUnsettledJournalActivity(binding), typed);
    await assert.rejects(other.compareAndSwap(null, first), /activity_unresolved/);
    await other.settleActivity(binding, typed);
    assert(await repository.compareAndSwap(null, first));
    await assert.rejects(other.beginActivity(binding, typed), /control_conflict/);
    const returned = handoffGuiControl(first, 1, { kind: 'run', runId: binding.parentRunId });
    assert(await other.compareAndSwap(first, returned));
    await repository.beginActivity(binding, shell);
    await assert.rejects(other.settleActivity(binding, shell), /uncontained_activity/);
    await assert.rejects(repository.compareAndSwap(returned, handoffGuiControl(returned, 2, human)), /uncontained_activity/);
    assert.deepEqual(await other.find(binding), returned);
  });

  it('permits exactly one input for the same durable revision', async () => {
    const first = initialGuiControl(binding, human);
    assert(await repository.compareAndSwap(null, first));
    const one = admitGuiInput(first, first.revision, human,
      { commandId: '1'.repeat(64), requestHash: '2'.repeat(64), action: 'gui_click', epoch: 1 });
    const two = admitGuiInput(first, first.revision, human,
      { commandId: '3'.repeat(64), requestHash: '4'.repeat(64), action: 'gui_type', epoch: 1 });
    const other = new KnexWorkspaceGuiControlRepository(knex, profiles);
    const outcomes = await Promise.all([repository.compareAndSwap(first, one), other.compareAndSwap(first, two)]);
    assert.equal(outcomes.filter(Boolean).length, 1);
    const actual = await other.find(binding);
    assert(actual?.pendingInput);
    assert.equal(actual.revision, 2);
    assert(['1'.repeat(64), '3'.repeat(64)].includes(actual.pendingInput.commandId));
  });

  it('opens a successor only after confirmed machine stop and settlement of other old activities', async () => {
    const original = initialGuiControl(binding, { kind: 'run', runId: binding.parentRunId });
    assert(await repository.compareAndSwap(null, original));
    await knex.schema.createTable('workspace_machine_operations', t => {
      t.string('id').primary();
      t.string('workspaceId');
      t.string('userId');
      t.string('computerId');
      t.integer('workspaceGeneration');
      t.json('operation');
      t.string('code');
      t.string('state');
    });
    const next = { ...binding, generation: binding.generation + 2, parentRunId: 'next-run' };
    const stop = {
      id: 'stop', workspaceId: binding.workspaceId, computerId: 'computer', userId: binding.userId,
      workspaceGeneration: binding.generation, operation: JSON.stringify({ kind: 'workspace.stop' }), code: 'ok', state: 'accepted'
    };
    const oldActivity = { workspaceId: binding.workspaceId, generation: binding.generation, requestHash: 'b'.repeat(64) };
    await knex('workspace_gui_activities').insert([{ ...oldActivity, action: 'workspace_finish', operationId: 'finish' },
    { ...oldActivity, action: 'exec', operationId: 'original-shell' }]);
    await knex('workspace_runs').where({ id: binding.workspaceId }).update({ parentRunId: next.parentRunId, generation: next.generation });
    await knex('workspace_machine_operations').insert(stop);
    const claim = initialGuiControl(next, human);
    assert.equal(await repository.compareAndSwap(null, claim), false);
    await knex('workspace_machine_operations').where({ id: stop.id }).update({ state: 'stopped' });
    assert.equal(await repository.compareAndSwap(null, claim), false);
    await knex('workspace_gui_activities').where({ operationId: 'original-shell' }).delete();
    assert(await repository.compareAndSwap(null, claim));
    assert.deepEqual(await repository.find(next), claim);
    assert(await knex('workspace_gui_activities').where({ operationId: 'finish' }).first());
  });

  for (const scenario of ['restart', 'retained re-entry']) {
    it(`recovers a ${scenario} with a stale poll only after the original writer stopped`, async () => {
      const original = initialGuiControl(binding, { kind: 'run', runId: binding.parentRunId });
      assert(await repository.compareAndSwap(null, original));
      await knex.schema.createTable('workspace_machine_operations', t => {
        for (const key of ['id', 'machineId', 'workspaceId', 'userId', 'computerId', 'state', 'code']) t.string(key);
        for (const key of ['workspaceGeneration', 'assignmentGeneration', 'createdAt', 'updatedAt']) t.integer(key);
        t.json('operation');
      });

      const next = { ...binding, generation: binding.generation + (scenario === 'restart' ? 1 : 2),
        parentRunId: scenario === 'restart' ? binding.parentRunId : 'next-run' };
      const claim = initialGuiControl(next, human);
      await knex('workspace_runs').where({ id: binding.workspaceId }).update({ generation: next.generation, parentRunId: next.parentRunId });
      const scope = { workspaceId: binding.workspaceId, userId: binding.userId, computerId: 'computer',
        machineId: 'machine', assignmentGeneration: 1, workspaceGeneration: binding.generation };
      const ops = () => knex('workspace_machine_operations');
      const observation = { ...scope, id: 'poll', operation: JSON.stringify({ kind: 'workspace.observe' }),
        code: null, state: 'prepared', createdAt: 1, updatedAt: 1 };
      const stop = { ...scope, id: 'stop', operation: JSON.stringify({ kind: 'workspace.stop' }),
        code: 'ok', state: 'stopped', createdAt: 2, updatedAt: 3 };
      await ops().insert([observation, stop]);
      assert.equal(await repository.compareAndSwap(null, claim), false);

      const ensure = { ...scope, workspaceGeneration: next.generation, id: 'ensure', machineId: 'other',
        operation: JSON.stringify({ kind: 'workspace.ensure' }), code: 'ok', state: 'running', createdAt: 4, updatedAt: 5 };
      await ops().insert(ensure);
      assert.equal(await repository.compareAndSwap(null, claim), false);
      await ops().where({ id: ensure.id }).update({ machineId: scope.machineId });
      await ops().insert({ ...observation, id: 'writer', operation: JSON.stringify({ kind: 'workspace.ensure' }) });
      assert.equal(await repository.compareAndSwap(null, claim), false);
      await ops().where({ id: 'writer' }).update({ state: 'running', code: 'ok', updatedAt: 6 });
      assert.equal(await repository.compareAndSwap(null, claim), false);
      await ops().where({ id: 'writer' }).delete();
      await ops().where({ id: observation.id }).update({ state: 'accepted' });
      assert.equal(await repository.compareAndSwap(null, claim), false);
      await ops().where({ id: observation.id }).update({ state: 'prepared' });

      assert(await repository.compareAndSwap(null, claim));
      assert.deepEqual(await repository.find(next), claim);
      assert.equal((await ops().where({ id: observation.id }).first()).state, 'prepared');
    });
  }

  it('does not discard an unresolved input on repository recreation or generation replacement', async () => {
    const first = initialGuiControl(binding, human);
    assert(await repository.compareAndSwap(null, first));
    const pending = admitGuiInput(first, 1, human,
      { commandId: '1'.repeat(64), requestHash: '2'.repeat(64), action: 'gui_click', epoch: 1 });
    assert(await repository.compareAndSwap(first, pending));
    repository = new KnexWorkspaceGuiControlRepository(knex, profiles);
    assert.deepEqual(await repository.find(binding), pending);
    await knex('workspace_runs').where({ id: binding.workspaceId }).update({ generation: 2 });
    const replacement = { ...binding, generation: 2 };
    assert.equal(await repository.find(replacement), null);
    assert.equal(await repository.compareAndSwap(null, initialGuiControl(replacement, human)), false);
    assert.deepEqual(await repository.find(binding), pending);
  });

  it('rejects a stale revision after handoff and persists the new epoch', async () => {
    const first = initialGuiControl(binding, human);
    assert(await repository.compareAndSwap(null, first));
    const next = handoffGuiControl(first, 1, { kind: 'run', runId: binding.parentRunId });
    assert(await repository.compareAndSwap(first, next));
    assert.equal(await repository.compareAndSwap(first,
      handoffGuiControl(first, 1, { kind: 'human', sessionId: 'stale-tab' })), false);
    assert.deepEqual(await repository.find(binding), next);
  });

  it('rejects attempts to overwrite a held command even with a new revision', async () => {
    const first = initialGuiControl(binding, human);
    assert(await repository.compareAndSwap(null, first));
    const pending = admitGuiInput(first, 1, human,
      { commandId: '1'.repeat(64), requestHash: '2'.repeat(64), action: 'gui_click', epoch: 1 });
    assert(await repository.compareAndSwap(first, pending));
    await assert.rejects(repository.compareAndSwap(pending,
      { ...pending, revision: 3, pendingInput: { ...pending.pendingInput!, commandId: '3'.repeat(64) } }), /control_conflict/);
    assert.deepEqual(await repository.find(binding), pending);
  });

  for (const patch of [{ userId: 'other' }, { parentRunId: 'c7c3d576-b6be-4d81-b12e-8db3f43df390' },
  { status: 'retained' }, { durable: false }, { gui: false }, { generation: 2 },
  { expiresAt: new Date(0) }, { createdAt: new Date(0), maxDurationMs: 1 }]) {
    it(`refuses creation after workspace authority changes (${Object.keys(patch).join(',')})`, async () => {
      await knex('workspace_runs').where({ id: binding.workspaceId }).update(patch);
      assert.equal(await repository.compareAndSwap(null, initialGuiControl(binding, human)), false);
      assert.equal(await repository.find(binding), null);
    });
  }

  it('returns no controller state to a different owner', async () => {
    assert(await repository.compareAndSwap(null, initialGuiControl(binding, human)));
    assert.equal(await repository.find({ ...binding, userId: 'other' }), null);
  });

  it('refuses rollback while any durable GUI authority remains', async () => {
    assert(await repository.compareAndSwap(null, initialGuiControl(binding, human)));
    await assert.rejects(down(knex), /Cannot remove retained/);
    assert(await knex.schema.hasTable('workspace_gui_controls'));
    assert(await repository.find(binding));
  });

  it('allows rollback only before any controller has been created', async () => {
    await down(knex);
    assert.equal(await knex.schema.hasTable('workspace_gui_controls'), false);
  });
});
