import { up as lifecycle } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206002100_workflow_remote_lifecycle.js';
import { up as nonce } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206001400_temporal_admission_nonce.js';
import { up as addJournal } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206000400_workflow_effect_journal.js';
import { up as occurrences } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206002200_workflow_recovery_occurrences.js';
import { up as resources } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206002000_workflow_version_resources.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createReviewWatcher, watcherReviewMapping } from '../../acceptance/workflows/GitHubWatcherFixture.ts';
import { pullRef } from '../../acceptance/workflows/GitHubReviewFixture.ts';
import { createHmac, randomUUID } from 'node:crypto';
import createKnex, { type Knex } from 'knex';
import type { Request, Response } from 'express';
import { WorkflowService } from '../../../src/modules/workflows/application/WorkflowService.js';
import { WorkflowStepExecutor } from '../../../src/modules/workflows/application/WorkflowStepExecutor.js';
import { KnexWorkflowRepository } from '../../../src/modules/workflows/infrastructure/persistence/KnexWorkflowRepository.js';
import { WorkflowBindingService } from '../../../src/modules/workflows/infrastructure/triggers/WorkflowBindingService.js';
import { githubSourceAccess } from '../../../src/modules/workflows/infrastructure/triggers/GitHubWorkflowSource.js';
import { WorkflowError, type WorkflowDefinition } from '../../../src/modules/workflows/domain/Workflow.js';
import type { WorkflowSource } from '../../../src/modules/workflows/domain/WorkflowBinding.js';
import { up as workflows } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206000300_create_workflows.js';
import { up as bindings } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206000500_workflow_bindings_and_dispatch.js';
import { up as children } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206000900_workflow_children.js';
import { up as receipts } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206001000_workflow_activation_receipts.js';
import { up as retention } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206001100_workflow_history_retention.js';
import { up as terminalReceipt } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261207000200_workflow_terminal_receipt.js';
import { up as holds } from '../../../src/modules/workflows/infrastructure/persistence/db/knex/migrations/workflows/20261206001300_workflow_runtime_hold.js';
import { up as createWatchers } from '../../../src/modules/watchers/infrastructure/persistence/db/knex/migrations/watchers/20261206000100_create_watchers.js';
import { up as matchFacts } from '../../../src/modules/watchers/infrastructure/persistence/db/knex/migrations/watchers/20261206000200_create_watcher_match_facts.js';
import { KnexWatcherRepository } from '../../../src/modules/watchers/infrastructure/persistence/KnexWatcherRepository.js';
import {
  readDecision,
  evaluationEvidence,
} from '../../../src/modules/watchers/infrastructure/execution/WatcherEvidence.js';
import { WatcherService } from '../../../src/modules/watchers/application/WatcherService.js';
import type { WatcherRuntime } from '../../../src/modules/watchers/application/WatcherRuntime.js';
import { up as createDevices } from '../../../src/modules/devices/infrastructure/persistence/db/knex/migrations/connected_devices/20260526000100_create_connected_devices_tables.js';
import { up as evaluations } from '../../../src/modules/devices/infrastructure/persistence/db/knex/migrations/connected_devices/20260728000300_add_device_event_evaluation_queue.js';
import { up as deviceSequence } from '../../../src/modules/devices/infrastructure/persistence/db/knex/migrations/connected_devices/20261206000600_order_admitted_device_events.js';
import { KnexConnectedDeviceDao } from '../../../src/modules/devices/infrastructure/persistence/dao/knex/KnexConnectedDeviceDao.js';
import { up as webhookDeliveries } from '../../../src/modules/webhooks/infrastructure/persistence/db/knex/migrations/webhook_deliveries/20260221022219_create_webhook_deliveries_table.js';
import * as subscriptionOwners from '../../../src/modules/webhooks/infrastructure/persistence/db/knex/migrations/webhook_deliveries/20261206001500_github_subscription_owners.js';
import { up as observations } from '../../../src/modules/webhooks/infrastructure/persistence/db/knex/migrations/webhook_deliveries/20261206001200_verified_github_observations.js';
import { KnexWebhookDeliveryDao } from '../../../src/modules/webhooks/infrastructure/persistence/dao/knex/KnexWebhookDeliveryDao.js';
import { WebhookAppService } from '../../../src/modules/webhooks/application/services/WebhookAppService.js';
import { WebhookController } from '../../../src/modules/webhooks/infrastructure/api/WebhookController.js';

const echo: WorkflowDefinition = {
  schemaVersion: 1,
  entry: 'out',
  nodes: [{ id: 'out', kind: 'output', value: { from: 'input' } }],
  edges: [],
};
const profiles = { defaultProfile: 'native', profiles: { native: 'native' }, deploymentIds: {}, temporal: [] } as const;
const effects = {
  execute: async () => {
    throw new Error('Unexpected effect');
  },
  reconcile: async () => {
    throw new Error('Unexpected effect recovery');
  },
};
const never = async () => {};
const pgUrl = process.env.GAIA_WORKFLOWS_TEST_POSTGRES_URL;
const dbMigrations = [
  workflows,
  addJournal,
  resources,
  occurrences,
  bindings,
  children,
  receipts,
  nonce,
  lifecycle,
  retention,
  terminalReceipt,
  holds,
  createWatchers,
  matchFacts,
  createDevices,
  evaluations,
  deviceSequence,
  webhookDeliveries,
  observations,
];
async function upgradeLegacySubscription(db: Knex) {
  const userId = randomUUID(),
    bindingId = randomUUID(),
    sourceKey = 'github/pull_request/2/3';
  await db('users').insert({ id: userId });
  const api = new WorkflowService(new KnexWorkflowRepository(db), effects, profiles);
  const w = await api.create(userId, { name: 'Existing binding owner', draft: echo });
  await api.publish(userId, w.id, 1, 'legacy');
  const source = {
    kind: 'github_webhook',
    installationId: '2',
    repositoryId: '3',
    repository: 'owner/repo',
    event: 'pull_request',
  };
  const at = new Date().toISOString();
  await db('workflow_bindings').insert({
    id: bindingId,
    userId,
    workflowId: w.id,
    version: 1,
    runtimeProfile: 'native',
    status: 'active',
    generation: 1,
    kind: source.kind,
    source: JSON.stringify(source),
    mapping: '{}',
    cursor: 0,
    createdAt: at,
    updatedAt: at,
  });
  await db('github_webhook_streams').insert({ sourceKey });
  await db('github_webhook_subscriptions').insert({ bindingId, sourceKey });
  await subscriptionOwners.up(db);
  await subscriptionOwners.down();
  await subscriptionOwners.up(db);
  assert.equal((await db('github_webhook_subscriptions').where({ bindingId }).first()).userId, userId);
  await db('users').where({ id: userId }).del();
  assert.equal(await db('github_webhook_subscriptions').where({ bindingId }).first(), undefined);
}
function fixtureDb(dialect: string, schema: string) {
  if (dialect === 'sqlite')
    return createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
  const url = new URL(pgUrl!);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
    throw new Error('Use an isolated local PostgreSQL database');
  return createKnex({ client: 'pg', connection: url.href, searchPath: [schema] });
}
for (const dialect of ['sqlite', ...(pgUrl ? ['postgres'] : [])])
  describe('Workflow producer admissions on ' + dialect, () => {
    const schema = 'workflow_trigger_' + randomUUID().replaceAll('-', '');
    let db: Knex, service: WorkflowService, worker: WorkflowStepExecutor, sources: WorkflowBindingService;
    let owner: string, workflowId: string, at: Date, repoAllowed: boolean;
    const date = () => new Date(at);
    const clock = (iso: string) => {
      at = new Date(iso);
    };
    const advance = (ms: number) => {
      at = new Date(+at + ms);
    };
    async function executions() {
      return (await service.executionPage(owner, { workflowId })).items;
    }
    async function bind(source: WorkflowSource, mapping?: Record<string, string[]>) {
      return sources.create(owner, workflowId, { version: 1, source, mapping }, randomUUID());
    }
    before(async () => {
      db = fixtureDb(dialect, schema);
      if (dialect === 'postgres') await db.schema.createSchema(schema);
      else await db.raw('PRAGMA foreign_keys=ON');
      await db.schema.createTable('users', (t) => t.string('id').primary());
      await db.schema.createTable('projects', (t) => {
        t.string('id').primary();
        t.string('userId');
      });
      for (const migrate of dbMigrations) await migrate(db);
      await upgradeLegacySubscription(db);
    });
    beforeEach(async () => {
      owner = randomUUID();
      await db('users').insert({ id: owner });
      at = new Date('2026-12-01T00:00:00Z');
      repoAllowed = true;
      const repo = new KnexWorkflowRepository(db);
      service = new WorkflowService(repo, effects, profiles);
      worker = new WorkflowStepExecutor(repo, effects);
      sources = new WorkflowBindingService(
        db,
        service,
        { ...profiles, temporal: [] },
        {
          now: date,
          authorizeGitHub: async (user, source) => {
            assert.equal(user, owner);
            assert.equal(source.repositoryId, '22');
            if (!repoAllowed) throw new WorkflowError(403, 'workflow_repo_denied', 'Access revoked');
          },
        },
      );
      const w = await service.create(owner, { name: 'Project event', draft: echo });
      workflowId = w.id;
      await service.publish(owner, workflowId, 1, 'publish');
    });
    afterEach(async () => {
      await db('workflow_bindings').where({ userId: owner }).update({ status: 'retired', readyAt: null });
    });
    after(async () => {
      if (dialect === 'postgres') await db.schema.dropSchemaIfExists(schema, true);
      await db.destroy();
    });

    it('delivers only qualifying new PR identities, through the Watcher producer, including same-title and replay cases', async () => {
      let records = [{ id: 'pr-1', number: 1, title: 'Original' }],
        selected: string[] = [];
      const watcherRuntime: WatcherRuntime = {
        prepare: async (_owner, input) => input,
        observe: async () => records,
        deliver: async (_w, id) => id,
        evaluate: async (w, previous, current) => {
          const evidence = evaluationEvidence(w, previous, current);
          const additions = 'additions' in evidence ? (evidence.additions ?? []) : [];
          return readDecision(
            [
              {
                type: 'text',
                text: JSON.stringify({
                  decision: additions.length ? 'notify' : 'quiet',
                  summary: 'Pull request observation',
                  matchedIds: selected,
                }),
              },
            ],
            undefined,
            additions,
          );
        },
      };
      const watcher = new WatcherService(new KnexWatcherRepository(db), watcherRuntime, date);
      const w = await watcher.create(owner, {
        instruction: 'Notify me for selected new PRs',
        observe: { kind: 'tool', function: 'read_prs', arguments: {} },
        schedule: { intervalSeconds: 60 },
        matchBehavior: 'new_match',
      });
      const b = await bind(
        { kind: 'watcher', id: w.id, mode: 'per-item' },
        { title: ['item', 'title'], id: ['item', 'id'] },
      );
      async function cycle() {
        advance(60000);
        await watcher.runCycle();
        await sources.sweep();
      }
      await cycle();
      records = [{ ...records[0], title: 'Edited title' }];
      await cycle();
      assert.equal((await executions()).length, 0);
      records = [
        ...records,
        { id: 'pr-2', number: 2, title: 'Selected' },
        { id: 'pr-3', number: 3, title: 'Excluded' },
      ];
      selected = ['pr-2'];
      await cycle();
      records = [
        ...records,
        { id: 'pr-4', number: 4, title: 'Same title' },
        { id: 'pr-5', number: 5, title: 'Same title' },
      ];
      selected = ['pr-4', 'pr-5'];
      await cycle();
      const expected = ['pr-2', 'pr-4', 'pr-5'];
      const facts = await db('watcher_match_facts').where({ watcherId: w.id }).orderBy('sequence');
      const checkIds = (await executions()).map(run => run.binding?.watcherCheckId);
      assert.deepEqual(checkIds.sort(), [facts[0].checkId, facts[1].checkId, facts[1].checkId].sort());
      assert.equal(new Set((await executions()).map(run => run.binding?.eventId)).size, 3);

      assert.deepEqual((await executions()).map((r) => (r.input as { id: string }).id).sort(), expected);
      await db('workflow_bindings').where({ id: b.id }).update({ cursor: 0, readyAt: date().toISOString() });
      await sources.sweep();
      await sources.sweep();
      await cycle();
      assert.equal((await executions()).length, 3);
      while (await worker.advanceNextNative()) {
        // Advance every admitted execution through its terminal step before reading outputs.
      }
      assert.deepEqual((await executions()).map((r) => (r.output as { id: string }).id).sort(), expected);
      await db('watcher_match_facts').where({ watcherId: w.id, sequence: 1 }).del();
      await db('workflow_bindings').where({ id: b.id }).update({ cursor: 0, readyAt: date().toISOString() });
      await sources.sweep();
      assert.equal((await sources.get(owner, workflowId, b.id)).lastError, 'workflow_source_gap');
    });

    it('admits the same published PR review with an exact typed head manually and from a settled Watcher check', async () => {
      const graph = JSON.parse(
        await readFile(
          new URL('../../../../../docs/static/examples/github-pull-request-review.workflow.json', import.meta.url),
          'utf8',
        ),
      );
      const review = await service.create(owner, { name: 'Stock review', draft: graph });
      const published = await service.publish(owner, review.id, review.revision, 'publish-review');
      assert.deepEqual(published.definition, graph);
      const start = await service.start(owner, review.id, { version: 1, input: pullRef(10) }, 'manual-10');
      const watcher = await createReviewWatcher(db, owner);
      const binding = await sources.create(
        owner,
        review.id,
        { version: 1, source: { kind: 'watcher', id: watcher.id, mode: 'per-item' }, mapping: watcherReviewMapping },
        'new-review-watcher',
      );
      const baseline = { number: 11, title: 'Review stock' },
        edited = { ...baseline, title: 'Edited' };
      async function observe(rows: { number: number; title: string }[]) {
        await watcher.observe(rows);
        advance(60000);
        await sources.sweep();
      }
      await observe([baseline]);
      await observe([edited]);
      const list = async () => (await service.executionPage(owner, { workflowId: review.id })).items;
      assert.deepEqual(
        (await list()).map((e) => e.id),
        [start.id],
      );
      const rows = [
        edited,
        { number: 12, title: 'Review stock' },
        { number: 13, title: 'Other' },
        { number: 14, title: 'Review stock' },
      ];
      await observe(rows);
      const all = await list();
      assert.equal(all.length, 3);
      const items = all.filter((e) => e.binding);
      assert.deepEqual(
        items.map((e) => (e.input as { number: number }).number).sort((a, b) => a - b),
        [12, 14],
      );
      assert.equal(new Set(items.map((e) => e.binding!.eventId)).size, 2);
      for (const ex of items) {
        assert.equal(ex.version, published.version);
        assert.equal(ex.binding?.id, binding.id);
        assert.deepEqual(ex.input, pullRef((ex.input as { number: number }).number));
      }
      await db('workflow_bindings').where({ id: binding.id }).update({ cursor: 0, readyAt: date().toISOString() });
      await observe(rows);
      assert.deepEqual((await list()).map((e) => e.id).sort(), all.map((e) => e.id).sort());
    });

    it('rolls back every child admission and the cursor on a mid-batch SQL fault', async () => {
      const watcher = await createReviewWatcher(db, owner);
      const binding = await bind({ kind: 'watcher', id: watcher.id, mode: 'per-item' }, watcherReviewMapping);
      await watcher.observe([{ number: 10, title: 'Baseline' }]);
      await watcher.observe([
        { number: 10, title: 'Baseline' },
        { number: 12, title: 'Review stock' },
        { number: 14, title: 'Review stock' },
      ]);
      const guard = 'reject_second_admission';
      if (dialect === 'postgres') {
        await db.raw(
          "create function reject_second_admission() returns trigger language plpgsql as $$ begin if (new.input::jsonb ->> 'number') = '14' then raise exception 'injected fault'; end if; return NEW; end $$",
        );
        await db.raw(
          'create trigger reject_second_admission before insert on workflow_executions for each row execute function reject_second_admission()',
        );
      } else {
        await db.raw(
          "create trigger reject_second_admission before insert on workflow_executions when json_extract(NEW.input,'$.number') = 14 begin select raise(abort,'injected fault'); end",
        );
      }
      try {
        await sources.sweep();
        assert.equal((await executions()).length, 0);
        const after = await sources.get(owner, workflowId, binding.id);
        assert.equal(after.cursor, binding.cursor);
        assert.equal(after.lastError, 'workflow_delivery_retry');
      } finally {
        await db.raw('drop trigger ' + guard + (dialect === 'postgres' ? ' on workflow_executions' : ''));
      }
      advance(6000);
      await sources.sweep();
      assert.deepEqual((await executions()).map((r) => (r.input as { number: number }).number).sort(), [12, 14]);
      assert.equal((await sources.get(owner, workflowId, binding.id)).cursor, binding.cursor + 1);
    });

    it('uses admitted durable device events, matching the exact stream, expiry and current trust', async () => {
      const dao = new KnexConnectedDeviceDao(db, {
        addReferences: never,
        replaceReferences: never,
        deleteReferences: never,
        deleteReferencesForOwners: never,
      });
      const deviceId = randomUUID();
      await dao.createDevice({
        id: deviceId,
        userId: owner,
        defaultPermissions: { read: true, write: false, gui: false, shell: false },
        status: 'online',
        runtimeKind: 'local_agent',
        trusted: true,
        supportedEvents: ['motion'],
        firstSeenAt: date(),
        createdAt: date(),
        updatedAt: date(),
      });
      const source = { kind: 'device_event' as const, id: deviceId, event: 'motion', streamKey: 'front-door' };
      const emit = (id: string, streamKey: string, expires: number) =>
        dao.ingestEventWithEvaluation({
          id: randomUUID(),
          sourceEventId: id,
          sourceEventHash: 'a'.repeat(64),
          userId: owner,
          deviceId,
          sessionId: 'device-session',
          eventType: 'motion',
          streamKey,
          expiresAt: new Date(+at + expires),
          ingressTransport: 'local_agent_websocket',
          payload: { reading: id },
          severity: 'info',
          occurredAt: date(),
          receivedAt: date(),
        });
      await emit('historical', 'front-door', 60000);
      const b = await bind(source, { reading: ['payload', 'reading'] });
      assert.equal(b.cursor, 1);
      await emit('other', 'back-door', 60000);
      await emit('expired', 'front-door', -1000);
      await emit('accepted', 'front-door', 60000);
      assert.equal((await emit('accepted', 'front-door', 60000)).status, 'duplicate');
      for (let i = 0; i < 4; i++) await sources.sweep();
      assert.deepEqual(
        (await executions()).map((r) => r.input),
        [{ reading: 'accepted' }],
      );
      await emit('revoked', 'front-door', 60000);
      await dao.updateDevice(deviceId, owner, { trusted: false });
      advance(3000);
      await sources.sweep();
      assert.equal((await sources.get(owner, workflowId, b.id)).lastError, 'workflow_device_unavailable');
      await assert.rejects(sources.setState(owner, workflowId, b.id, 'active'), /trust/);
      assert.equal((await executions()).length, 1);
    });

    it('uses the shared calendar for the Lord Howe half-hour clock change', async () => {
      clock('2026-10-02T16:01:00Z');
      const binding = await bind({ kind: 'schedule', timezone: 'Australia/Lord_Howe', recurrenceRule: '30 2 * * *' });
      assert.equal(binding.readyAt, '2026-10-03T15:30:00.000Z');
      clock('2026-10-03T15:31:00Z');
      await sources.sweep();
      const [run] = await executions();
      assert.equal((run.input as { scheduledAt: string }).scheduledAt, binding.readyAt);
      assert.equal((await sources.get(owner, workflowId, binding.id)).readyAt, '2026-10-04T15:30:00.000Z');
    });
    it('keeps UTC occurrence identity through both DST transitions and bounds downtime catch-up', async () => {
      clock('2026-03-08T05:00:00Z');
      const spring = await bind({ kind: 'schedule', timezone: 'America/New_York', recurrenceRule: '30 2 * * *' });
      assert.equal(spring.readyAt, '2026-03-08T07:30:00.000Z');
      clock('2026-03-08T07:31:00Z');
      await sources.sweep();
      const springAt = (await executions())[0].input as { scheduledAt: string };
      assert.equal(springAt.scheduledAt, spring.readyAt);
      await sources.setState(owner, workflowId, spring.id, 'retired');
      clock('2026-11-01T04:00:00Z');
      const fall = await bind({ kind: 'schedule', timezone: 'America/New_York', recurrenceRule: '30 1 * * *' });
      clock('2026-11-01T06:31:00Z');
      await sources.sweep();
      const again = await sources.get(owner, workflowId, fall.id);
      assert.equal(again.readyAt, '2026-11-02T06:30:00.000Z');
      assert.equal((await executions()).length, 2);
      assert.ok(
        (await executions()).some(
          (r) => (r.input as { scheduledAt: string }).scheduledAt === '2026-11-01T05:30:00.000Z',
        ),
      );
      await sources.setState(owner, workflowId, fall.id, 'paused');
      const catchup = await bind({ kind: 'schedule', timezone: 'UTC', recurrenceRule: '* * * * *', catchUpLimit: 2 });
      advance(301000);
      await sources.sweep();
      const runInputs = (await executions())
        .filter((r) => r.binding?.id === catchup.id)
        .map((r) => r.input as { scheduledAt: string; missedFrom: string });
      assert.deepEqual(runInputs.map((r) => r.scheduledAt).sort(), [
        '2026-11-01T06:35:00.000Z',
        '2026-11-01T06:36:00.000Z',
      ]);
      assert.ok(runInputs.every((r) => r.missedFrom === catchup.readyAt));
    });

    it('fences owner-authenticated pushes, retries and disable/re-enable generations', async () => {
      const b = await bind({ kind: 'webhook', id: 'calendar' });
      await assert.rejects(sources.ingest(randomUUID(), workflowId, b.id, 'evt', {}));
      const first = await sources.ingest(owner, workflowId, b.id, 'evt', { count: 1 });
      assert.equal((await sources.ingest(owner, workflowId, b.id, 'evt', { count: 1 })).id, first.id);
      await assert.rejects(sources.ingest(owner, workflowId, b.id, 'evt', { count: 2 }), /different input/);
      await sources.setState(owner, workflowId, b.id, 'paused');
      await assert.rejects(sources.ingest(owner, workflowId, b.id, 'fresh', {}), /inactive/);
      await assert.rejects(
        service.start(
          owner,
          workflowId,
          {
            version: 1,
            input: { count: 1 },
            runtimeProfile: 'native',
            binding: { id: b.id, generation: b.generation, sourceId: 'calendar', eventId: 'fresh' },
          },
          'stale-generation',
        ),
        (error) => error instanceof WorkflowError && error.code === 'workflow_binding_inactive',
      );
      await sources.setState(owner, workflowId, b.id, 'active');
      const next = await sources.ingest(owner, workflowId, b.id, 'evt', { count: 1 });
      assert.notEqual(first.id, next.id);
      assert.equal(next.binding?.generation, 3);
    });

    it('archives active bindings and stops projected GitHub observations at the same commit', async () => {
      const source = {
        kind: 'github_webhook' as const,
        installationId: '11',
        repositoryId: '22',
        repository: 'owner/repo',
        event: 'pull_request' as const,
      };
      const b = await bind(source);
      const w = await service.get(owner, workflowId);
      const archived = await service.update(owner, workflowId, w.revision, { status: 'archived' });
      assert.equal((await sources.get(owner, workflowId, b.id)).status, 'paused');
      assert.equal(await db('github_webhook_subscriptions').where({ bindingId: b.id }).first(), undefined);
      await assert.rejects(sources.setState(owner, workflowId, b.id, 'active'), /archived/);
      await assert.rejects(service.update(owner, workflowId, w.revision, { name: 'Stale edit' }), { status: 412 });
      await assert.rejects(service.update(owner, workflowId, archived.revision, { name: 'New name' }), {
        status: 409,
        code: 'workflow_archived',
      });
      await assert.rejects(service.saveDraft(owner, workflowId, archived.revision, w.draft), {
        status: 409,
        code: 'workflow_archived',
      });
      const repeated = await service.update(owner, workflowId, archived.revision, { status: 'archived' });
      assert.deepEqual(repeated, archived);
    });
    it('removes the verified source subscription when its GAIA owner is deleted', async () => {
      const source = {
        kind: 'github_webhook' as const,
        installationId: '11',
        repositoryId: '22',
        repository: 'owner/repo',
        event: 'pull_request' as const,
      };
      const b = await bind(source);
      assert.ok(await db('github_webhook_subscriptions').where({ bindingId: b.id }).first());
      await db('users').where({ id: owner }).del();
      assert.equal(await db('github_webhook_subscriptions').where({ bindingId: b.id }).first(), undefined);
      assert.equal(await db('workflow_bindings').where({ id: b.id }).first(), undefined);
    });

    it('detaches only the deleted project runtime identity and fences a racing creation', async () => {
      const projectId = randomUUID();
      await db('projects').insert({ id: projectId, userId: owner });
      const scoped = new WorkflowService(
        new KnexWorkflowRepository(db),
        { ...effects, captureScope: async (_owner, id) => ({ version: 1, projectId: id ?? null, mode: 'default' }) },
        profiles,
      );
      const project = await scoped.create(owner, { name: 'Project automation', projectId, draft: echo });
      await scoped.publish(owner, project.id, 1, 'p');
      const execution = await scoped.start(owner, project.id, {}, 'start');
      const issuedAt = date().toISOString();
      await db('workflow_remote_lifecycles').insert({
        id: execution.id,
        executionId: execution.id,
        profile: 'test',
        deploymentId: 'qa',
        attemptedAt: issuedAt,
        runId: randomUUID(),
      });
      await db('projects').where({ id: projectId, userId: owner }).del();
      const remote = await db('workflow_remote_lifecycles').where({ id: execution.id }).first();
      assert.equal(remote.executionId, null);
      assert.ok(remote.runId);
      assert.ok(await scoped.get(owner, workflowId));
      await assert.rejects(scoped.get(owner, project.id));
      await assert.rejects(scoped.create(owner, { name: 'Stale scope', projectId }));
    });

    it('admits a signed, repository-authorized GitHub delivery once and rechecks access before each run', async () => {
      const source = {
        kind: 'github_webhook' as const,
        installationId: '11',
        repositoryId: '22',
        repository: 'owner/repo',
        event: 'pull_request' as const,
        action: 'opened',
      };
      const b = await bind(source);
      const dao = new KnexWebhookDeliveryDao(db);
      const config = {
        getBoolean: (key: string) => key !== 'objectStorage.enabled' || dialect === 'postgres',
        getOptionalString: () => 'test-signing-key',
      };
      const app = new WebhookAppService(
        config as never,
        { name: 'hooks', provider: 'local', addJob: async () => 'job' } as never,
        { upsertDelivery: dao.upsertDelivery.bind(dao), markQueued: async () => true } as never,
        { createOrGetRun: async () => ({ run: { id: randomUUID(), status: 'queued' }, created: true }) } as never,
        { uploadWebhookPayload: async () => 'test-object-ref' } as never,
      );
      const controller = new WebhookController({ error: never } as never, config as never, app);
      const payload = {
        installation: { id: 11 },
        repository: { id: 22, full_name: 'owner/repo' },
        action: 'opened',
        number: 7,
        userId: 'untrusted-other-owner',
        pull_request: {
          id: 70,
          number: 7,
          title: 'Fact title',
          state: 'open',
          head: { sha: 'a'.repeat(40) },
          base: { repo: { id: 22 } },
        },
      };
      async function post(value: unknown, externalId: string, signed = true) {
        const body = JSON.stringify(value),
          sig = createHmac('sha256', signed ? 'test-signing-key' : 'unrecognized-key')
            .update(body)
            .digest('hex');
        const req = {
          body: Buffer.from(body),
          headers: {
            'x-hub-signature-256': 'sha256=' + sig,
            'x-github-event': 'pull_request',
            'x-github-delivery': externalId,
          },
        };
        let status = 0;
        const res = {
          status(num: number) {
            status = num;
            return this;
          },
          send() {},
          sendStatus(num: number) {
            status = num;
          },
        };
        await controller.handleGithubWebhook(req as unknown as Request, res as unknown as Response);
        return status;
      }
      const id = randomUUID();
      assert.equal(await post(payload, id, false), 401);
      assert.equal(await post(payload, id), 202);
      assert.equal(await post(payload, id), 202);
      assert.equal(await post(payload, randomUUID()), 202);
      const canonical = await dao.getByProviderAndExternalId('github', id);
      if (dialect === 'sqlite') assert.deepEqual(canonical?.payload, payload);
      else assert.equal(canonical?.payloadRef, 'test-object-ref');
      await sources.sweep();
      const [run] = await executions();
      assert.equal(run.userId, owner);
      assert.equal(run.binding?.id, b.id);
      assert.equal(Object.hasOwn(run.input as object, 'userId'), false);
      assert.equal((run.input as Record<string, unknown>).installationId, '11');
      assert.equal((run.input as Record<string, unknown>).repositoryId, '22');
      assert.equal((run.input as Record<string, unknown>).headSha, 'a'.repeat(40));
      await post({ ...payload, action: 'closed' }, randomUUID());
      await sources.sweep();
      assert.equal((await executions()).length, 1);
      repoAllowed = false;
      await post({ ...payload, pull_request: { ...payload.pull_request, title: 'Next' } }, randomUUID());
      await sources.sweep();
      assert.equal((await sources.get(owner, workflowId, b.id)).lastError, 'workflow_repo_denied');
      assert.equal((await executions()).length, 1);
      assert.equal(await sources.pruneProviderEvidence(new Date(Date.now() + 86400000).toISOString()), 3);
      assert.equal((await db('github_webhook_facts').whereNotNull('payload')).length, 0);
      const verify = githubSourceAccess({
        requireLinkedInstallation: async () => ({}) as never,
        requireRepository: async () => ({ id: 'different' }) as never,
      });
      await assert.rejects(verify(owner, source), /identity changed/);
    });
  });
