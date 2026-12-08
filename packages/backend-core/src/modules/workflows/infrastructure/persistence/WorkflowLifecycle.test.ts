import { up as extendBranchKeys } from './db/knex/migrations/workflows/20261207000100_workflow_branch_key_lengths.js';
import { up as addTerminalReceipt } from './db/knex/migrations/workflows/20261207000200_workflow_terminal_receipt.js';
import { digest } from './WorkflowRows.js';
import { InMemorySpanExporter, NodeTracerProvider, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-node';
import { trace } from '@opentelemetry/api';
import sinon from 'sinon';
import { WorkflowTelemetry } from '../runtime/WorkflowTelemetry.js';
import type { MetricsService } from '../../../../core/domain/ports/metrics/MetricsService.js';
import { up as occurrences } from './db/knex/migrations/workflows/20261206002200_workflow_recovery_occurrences.js';
import { up as resources } from './db/knex/migrations/workflows/20261206002000_workflow_version_resources.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import createKnex, { type Knex } from 'knex';
import { WorkflowService } from '../../application/WorkflowService.js';
import { WorkflowStepExecutor } from '../../application/WorkflowStepExecutor.js';
import { TemporalProjectionActivities } from '../../application/TemporalProjectionActivities.js';
import type { WorkflowEffects, WorkflowEffectResult } from '../../application/WorkflowEffects.js';
import { KnexWorkflowRepository } from './KnexWorkflowRepository.js';
import { up } from './db/knex/migrations/workflows/20261206000300_create_workflows.js';
import { up as addJournal } from './db/knex/migrations/workflows/20261206000400_workflow_effect_journal.js';
import { up as addRuntimeHold } from './db/knex/migrations/workflows/20261206001300_workflow_runtime_hold.js';
import { up as addRetention } from './db/knex/migrations/workflows/20261206001100_workflow_history_retention.js';
import { up as addChildren } from './db/knex/migrations/workflows/20261206000900_workflow_children.js';
import type { WorkflowDefinition } from '../../domain/Workflow.js';

const owner = 'wf-test-owner';
const graph: WorkflowDefinition = {
  schemaVersion: 1,
  entry: 'ask',
  nodes: [
    { id: 'ask', kind: 'decision', prompt: 'Proceed?' },
    {
      id: 'read',
      kind: 'tool',
      function: { kind: 'registered', name: 'read_ticket' },
      arguments: { id: { from: 'input', path: ['id'] } },
    },
    { id: 'done', kind: 'output', value: { from: 'step', nodeId: 'read' } },
    { id: 'quiet', kind: 'output', value: { literal: 'rejected' } },
  ],
  edges: [
    { id: 'a', from: 'ask', outcome: 'approve', to: 'read' },
    { id: 'r', from: 'ask', outcome: 'reject', to: 'quiet' },
    { id: 'finish', from: 'read', outcome: 'success', to: 'done' },
  ],
};
const profiles = {
  defaultProfile: 'native',
  profiles: { native: 'native', cloud: 'temporal' },
  deploymentIds: { cloud: 'cluster-v1' },
} as const;
const pgUrl = process.env.GAIA_WORKFLOWS_TEST_POSTGRES_URL;
for (const dialect of ['sqlite', ...(pgUrl ? ['postgres'] : [])])
  describe('Workflow execution on migrated ' + dialect, () => {
    let db: Knex;
    let schema: string | undefined;
    let repo: KnexWorkflowRepository;
    let service: WorkflowService;
    let worker: WorkflowStepExecutor;
    let effects: WorkflowEffects;
    let executionCalls: number;
    let reconcileCalls: number;
    let outcome: WorkflowEffectResult;
    beforeEach(async () => {
      if (dialect === 'postgres') {
        const url = new URL(pgUrl!);
        if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
          throw new Error('Use an isolated local PostgreSQL database');
        schema = 'workflow_test_' + randomUUID().replaceAll('-', '');
        db = createKnex({ client: 'pg', connection: url.href, searchPath: [schema] });
        await db.schema.createSchema(schema);
      } else {
        db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
        await db.raw('PRAGMA foreign_keys=ON');
      }
      await db.schema.createTable('users', (t) => t.string('id').primary());
      await db('users').insert({ id: owner });
      await up(db);
      await occurrences(db);
      await addJournal(db);
      await resources(db);
      await addChildren(db);
      await extendBranchKeys(db);
      await addRetention(db);
      await addTerminalReceipt(db);
      await addRuntimeHold(db);
      repo = new KnexWorkflowRepository(db);
      executionCalls = 0;
      reconcileCalls = 0;
      outcome = { status: 'completed', output: { id: 47 } };
      effects = {
        execute: async (cmd) => {
          executionCalls++;
          assert.equal(cmd.input.name, 'read_ticket');
          assert.deepEqual(cmd.input.arguments, { id: 47 });
          return outcome;
        },
        reconcile: async () => {
          reconcileCalls++;
          return outcome;
        },
      };
      service = new WorkflowService(repo, effects, profiles);
      worker = new WorkflowStepExecutor(repo, effects);
    });
    afterEach(async () => {
      if (schema) await db.schema.dropSchemaIfExists(schema, true);
      await db.destroy();
    });
    async function published(def: WorkflowDefinition = graph) {
      const w = await service.create(owner, { name: 'Review', draft: def });
      await service.publish(owner, w.id, w.revision, 'publish');
      return w;
    }
    it('rejects a resource tag from before publication without changing the draft', async () => {
      const item = await published();
      await assert.rejects(service.update(owner, item.id, item.revision, { name: 'Stale' }, 0), { status: 412 });
      assert.equal((await service.get(owner, item.id)).name, item.name);
      const updated = await service.update(owner, item.id, item.revision, { name: 'Current' }, 1);
      assert.equal(updated.name, 'Current');
    });

    it('saves incomplete drafts and applies identical validation checks before publication', async () => {
      const initial = await service.create(owner, { name: 'Unfinished' });
      const draft = { schemaVersion: 1, entry: 'review', nodes: [{ id: 'review', kind: 'agent' }], edges: [] };
      const saved = await service.saveDraft(owner, initial.id, initial.revision, draft);
      assert.deepEqual(saved.draft, draft);
      const check = await service.validateDraft(owner, saved.id, draft);
      assert.equal(check.valid, false);
      assert.equal(check.diagnostics[0].nodeId, 'review');
      await assert.rejects(
        service.publish(owner, saved.id, saved.revision, 'partial'),
        (error) =>
          !!error && typeof error === 'object' && 'message' in error && error.message === check.diagnostics[0].message,
      );
    });

    it('pins replacements independently of graph layout, groups and subsequent draft edits', async () => {
      const original: WorkflowDefinition = structuredClone(graph);
      const read = original.nodes[1];
      assert.equal(read.kind, 'tool');
      if (read.kind !== 'tool') throw new Error('Expected tool fixture');
      read.accountSlot = 'account-first';
      const saved = await service.create(owner, { name: 'Bound review', draft: original });
      const created = await service.publish(owner, saved.id, saved.revision, 'first');
      assert.deepEqual(created.resourceBindings, { read: { kind: 'account', resourceId: 'account-first' } });
      const unbound = await service.validateDraft(owner, saved.id, saved.draft, {});
      assert.equal(unbound.valid, false);
      assert.ok(unbound.diagnostics.some((item) => item.nodeId === 'read'));
      const revised = await service.saveDraft(
        owner,
        saved.id,
        saved.revision,
        {
          ...saved.draft,
          groups: [{ id: 'writes', label: 'Actions', nodeIds: ['read'], collapsed: true }],
        },
        { read: { kind: 'account', resourceId: 'account-next' } },
      );
      const second = await service.publish(owner, saved.id, revised.revision, 'second');
      assert.equal(second.semanticHash, created.semanticHash);
      assert.equal(second.resourceBindings?.read.resourceId, 'account-next');
      assert.equal((await service.version(owner, saved.id, 1)).resourceBindings?.read.resourceId, 'account-first');
    });

    it('searches workflow names before paging and treats SQL wildcard characters literally', async () => {
      const match = await service.create(owner, { name: 'Quarter ONE_100%!' });
      await service.create(owner, { name: 'Quarter one X 1000' });
      await service.create(owner, { name: 'Another recent workflow' });
      const page = await service.listPage(owner, { search: ' one_100%! ', limit: 1 });
      assert.deepEqual(
        page.items.map((workflow) => workflow.id),
        [match.id],
      );
      assert.equal(page.nextCursor, null);
    });

    async function started() {
      const w = await published();
      const ex = await service.start(owner, w.id, { input: { id: 47 } }, 'example');
      return { w, ex };
    }
    it('reuses immutable admission and version receipts, rejects a conflicting key, scopes reads', async () => {
      const { w, ex } = await started();
      await service.saveDraft(owner, w.id, w.revision, { ...graph, layout: { ask: { x: 20, y: 10 } } });
      assert.equal((await service.publish(owner, w.id, w.revision, 'publish')).version, 1);
      assert.equal((await service.publish(owner, w.id, 2, 'publish-v2')).version, 2);
      assert.equal((await service.start(owner, w.id, { input: { id: 47 } }, 'example')).id, ex.id);
      await assert.rejects(service.start(owner, w.id, { input: { id: 48 } }, 'example'), /different input/);
      await assert.rejects(service.execution('other', ex.id), /not found/);
    });
    it('recovers a parked decision, consumes it once, and records durable end results', async () => {
      const { ex } = await started();
      assert.equal(await worker.advanceNextNative(), true);
      const [wait] = await service.steps(owner, ex.id);
      assert.equal(wait.status, 'waiting');
      assert.equal(await worker.advanceNextNative(), false);
      const decision = await service.signal(owner, ex.id, { stepId: wait.id, decision: 'approve' }, 'approve');
      assert.equal(
        (await service.signal(owner, ex.id, { stepId: wait.id, decision: 'approve' }, 'approve')).id,
        decision.id,
      );
      await assert.rejects(
        service.signal(owner, ex.id, { stepId: wait.id, decision: 'reject' }, 'other'),
        /already pending/,
      );
      const restarted = new WorkflowStepExecutor(new KnexWorkflowRepository(db), effects);
      for (let i = 0; i < 3; i++) assert.equal(await restarted.advanceNextNative(), true);
      const done = await service.execution(owner, ex.id);
      assert.equal(done.status, 'completed');
      assert.deepEqual(done.output, { id: 47 });
      assert.equal(executionCalls, 1);
      const events = await service.events(owner, ex.id);
      assert.deepEqual(
        events.map((e) => e.sequence),
        events.map((_, i) => i + 1),
      );
    });
    it('recovers an interrupted external dispatch by its original operation identity without repeating the write', async () => {
      const { ex } = await started();
      await worker.advanceNextNative();
      const [ask] = await service.steps(owner, ex.id);
      await service.signal(owner, ex.id, { stepId: ask.id, decision: 'approve' }, 'yes');
      await worker.advanceNextNative();
      const c = await repo.claim('native');
      assert.ok(c);
      await repo.beginEffect(c, { name: 'read_ticket', arguments: { id: 47 } });
      await db('workflow_executions')
        .where({ id: ex.id })
        .update({ leaseUntil: new Date(0).toISOString() });
      outcome = { status: 'needs_attention', code: 'outcome_unknown', message: 'Uncertain' };
      await worker.advanceNextNative();
      assert.equal(await repo.settle(c, { kind: 'failed', reason: 'stale' }), false);
      assert.equal(executionCalls, 0);
      assert.equal(reconcileCalls, 1);
      assert.equal((await service.execution(owner, ex.id)).status, 'needs_attention');
      await service.resolve(
        owner,
        ex.id,
        { stepId: c.step.id, outcome: 'completed', evidence: 'Verified provider receipt #123', output: { id: 47 } },
        'resolve',
      );
      await worker.advanceNextNative();
      await worker.advanceNextNative();
      assert.equal((await service.execution(owner, ex.id)).status, 'completed');
      assert.equal(executionCalls, 0);
    });
    it('preserves the original uncertain operation and pins a fresh repeat to its exact input', async () => {
      const { ex } = await started();
      await worker.advanceNextNative();
      const [ask] = await service.steps(owner, ex.id);
      await service.signal(owner, ex.id, { stepId: ask.id, decision: 'approve' }, 'yes');
      await worker.advanceNextNative();
      outcome = { status: 'needs_attention', code: 'outcome_unknown', message: 'Lost receipt' };
      await worker.advanceNextNative();
      const prior = (await service.steps(owner, ex.id)).find((s) => s.nodeId === 'read')!;
      const request = {
        stepId: prior.id,
        outcome: 'repeat' as const,
        evidence: 'Operator verified uncertainty',
        acknowledgeDuplicateRisk: true,
      };
      await assert.rejects(service.resolve(owner, ex.id, { ...request, acknowledgeDuplicateRisk: false }, 'no'));
      const decision = await service.resolve(owner, ex.id, request, 'retry');
      assert.equal((await service.resolve(owner, ex.id, request, 'retry')).id, decision.id);
      await assert.rejects(service.resolve(owner, ex.id, request, 'retry-again'));
      const steps = await service.steps(owner, ex.id);
      const repeat = steps.find((s) => s.supersedesOccurrenceId === prior.id)!;
      assert.equal(steps.find((s) => s.id === prior.id)?.supersededByOccurrenceId, repeat.id);
      assert.notEqual(repeat.operationId, prior.operationId);
      effects.execute = async (cmd) => {
        assert.equal(cmd.supersedesOccurrenceId, prior.id);
        assert.deepEqual(cmd.input.arguments, { id: 47 });
        return { status: 'completed', output: { id: 47 } };
      };
      await worker.advanceNextNative();
      await worker.advanceNextNative();
      const rerun = await service.rerun(owner, ex.id, 'rerun-key');
      assert.equal(rerun.rerunOfExecutionId, ex.id);
      assert.equal(rerun.version, ex.version);
      assert.deepEqual(rerun.input, ex.input);
      assert.equal((await service.rerun(owner, ex.id, 'rerun-key')).id, rerun.id);
      assert.notEqual(rerun.id, ex.id);
      await assert.rejects(service.rerun('foreign', ex.id, 'foreign'));
    });

    it('links a replacement worker span to durable admission without exporting workflow input', async () => {
      const exporter = new InMemorySpanExporter(),
        provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
      const tracer = sinon.stub(trace, 'getTracer').returns(provider.getTracer('qualification'));
      const metrics = { incrementCounter: sinon.spy(), recordHistogram: sinon.spy() } as unknown as MetricsService;
      try {
        const telemetry = new WorkflowTelemetry(metrics),
          source = new KnexWorkflowRepository(db, telemetry);
        const producer = new WorkflowService(source, effects, profiles);
        const w = await producer.create(owner, {
          name: 'Telemetry',
          draft: {
            schemaVersion: 1,
            entry: 'out',
            nodes: [{ id: 'out', kind: 'output', value: { from: 'input' } }],
            edges: [],
          },
        });
        await producer.publish(owner, w.id, 1, 'publish');
        const input = { restricted: 'private payload that must not enter telemetry' };
        const run = await producer.start(owner, w.id, { input }, 'start');
        const replacement = new WorkflowStepExecutor(new KnexWorkflowRepository(db), effects, telemetry);
        await replacement.advanceNextNative();
        await producer.start(owner, w.id, { input }, 'start');
        await provider.forceFlush();
        const spans = exporter.getFinishedSpans(),
          admission = spans.find((s) => s.name === 'gaia.workflow.admit')!,
          step = spans.find((s) => s.name === 'gaia.workflow.step')!;
        assert.equal(step.attributes['gaia.workflow.execution.id'], run.id);
        assert.equal(step.links[0].context.spanId, admission.spanContext().spanId);
        assert(!JSON.stringify(spans.map((s) => s.attributes)).includes(input.restricted));
        sinon.assert.calledWith(metrics.incrementCounter as sinon.SinonSpy, 'workflow_duplicate_admissions', 1, {
          profile: 'native',
        });
        sinon.assert.calledWith(
          metrics.recordHistogram as sinon.SinonSpy,
          'workflow_completion_ms',
          sinon.match.number,
          { profile: 'native', outcome: 'complete' },
        );
      } finally {
        tracer.restore();
        await provider.shutdown();
      }
    });

    it('cancels a pending decision without admitting any effect', async () => {
      const { ex } = await started();
      await worker.advanceNextNative();
      await service.cancel(owner, ex.id, 'cancel');
      await worker.advanceNextNative();
      assert.equal((await service.execution(owner, ex.id)).status, 'cancelled');
      assert.equal(executionCalls, 0);
    });
    it('replays the exact Temporal Activity target and excludes Temporal admissions from native polling', async () => {
      const w = await published();
      const ex = await service.start(owner, w.id, { runtimeProfile: 'cloud', input: { id: 47 } }, 'remote');
      const a = new TemporalProjectionActivities(repo, worker);
      assert.equal(ex.runtimeDeploymentId, 'cluster-v1');
      assert.equal(await worker.advanceNextNative(), false);
      assert.equal((await a.loadPlan(ex.id)).entry, 'ask');
      assert.equal((await a.advance(ex.id, 'ask')).status, 'wait');
      const [ask] = await service.steps(owner, ex.id);
      await service.signal(owner, ex.id, { stepId: ask.id, decision: 'approve' }, 'yes');
      const advanced = await a.advance(ex.id, 'ask');
      assert.deepEqual(advanced, { status: 'completed', outcome: 'approve' });
      assert.deepEqual(await a.advance(ex.id, 'ask'), advanced);
      assert.deepEqual(await a.advance(ex.id, 'read'), { status: 'completed', outcome: 'success' });
      assert.deepEqual(await a.advance(ex.id, 'done'), { status: 'terminal' });
      assert.equal((await service.execution(owner, ex.id)).status, 'completed');
      assert.equal(executionCalls, 1);
    });

    async function driveRoot(id: string) {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const e = await service.execution(owner, id);
        if (['completed', 'failed', 'cancelled', 'needs_attention'].includes(e.status)) return e;
        if (!(await worker.advanceNextNative())) await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error('Workflow did not settle');
    }
    const echo: WorkflowDefinition = {
      schemaVersion: 1,
      entry: 'value',
      nodes: [{ kind: 'output', id: 'value', value: { from: 'input' } }],
      edges: [],
    };
    const pipeline = (node: WorkflowDefinition['nodes'][number]): WorkflowDefinition => ({
      schemaVersion: 1,
      entry: node.id,
      nodes: [node, { kind: 'output', id: 'end', value: { from: 'step', nodeId: node.id } }],
      edges: [{ id: 'end-edge', from: node.id, outcome: 'success', to: 'end' }],
    });
    it('executes pinned forEach and parallel subworkflows with stable outputs and ordered admissions', async function () {
      this.timeout(15_000);
      const leaf = await published(echo);
      const map = await published(
        pipeline({
          kind: 'forEach',
          id: 'map',
          items: { from: 'input' },
          workflowId: leaf.id,
          version: 1,
          maxConcurrency: 2,
        }),
      );
      const parent = await published(
        pipeline({
          kind: 'parallel',
          id: 'fork',
          join: 'all',
          maxConcurrency: 2,
          branches: [
            { id: 'a', workflowId: map.id, version: 1, input: { literal: [3, 1, 2] } },
            { id: 'b', workflowId: leaf.id, version: 1, input: { literal: 8 } },
          ],
        }),
      );
      const top = await published(
        pipeline({ kind: 'subworkflow', id: 'sub', workflowId: parent.id, version: 1, input: { literal: {} } }),
      );
      const execution = await service.start(owner, top.id, { input: {} }, 'tree');
      const result = await driveRoot(execution.id);
      assert.equal(result.status, 'completed');
      assert.deepEqual(result.output, [[3, 1, 2], 8]);
      const descendants = await db('workflow_executions')
        .where({ rootExecutionId: execution.id })
        .whereNot({ id: execution.id });
      assert.equal(descendants.length, 6);
      assert.equal(new Set(descendants.map((d) => d.parentStepId + ':' + d.branchKey)).size, 6);
    });
    it('joins the first success only after cancelling its admitted sibling', async function () {
      this.timeout(15_000);
      const leaf = await published(echo);
      const parked = await published(graph);
      const winnerId = 'w'.repeat(160);
      const parent = await published(
        pipeline({
          kind: 'parallel',
          id: 'fork',
          join: 'any',
          maxConcurrency: 2,
          branches: [
            { id: winnerId, workflowId: leaf.id, version: 1, input: { literal: 5 } },
            { id: 'other', workflowId: parked.id, version: 1, input: { literal: {} } },
          ],
        }),
      );
      const root = await service.start(owner, parent.id, {}, 'any');
      assert.deepEqual((await driveRoot(root.id)).output, { branchId: winnerId, output: 5 });
      const loser = await db('workflow_executions').where({ parentExecutionId: root.id, branchKey: 'other' }).first();
      assert.equal(loser.status, 'cancelled');
      const events = await repo.events(owner, loser.id, 0, 100);
      const cancellations = events.filter((event) => event.type === 'command.cancel');
      assert.equal(cancellations.length, 1, 'The parent must publish a durable wake for a parked sibling');
      const command = await db('workflow_commands').where({ executionId: loser.id, kind: 'cancel' }).first();
      assert.deepEqual(cancellations[0].payload, { commandId: command.id, parentExecutionId: root.id });
      assert.ok(
        events.some((event) => event.type === 'execution.cancelled' && event.sequence > cancellations[0].sequence),
      );
    });
    it('rejects a recursive publication and limits node fan-out before executing children', async () => {
      const leaf = await published(echo);
      const bad = await service.saveDraft(
        owner,
        leaf.id,
        1,
        pipeline({ kind: 'subworkflow', id: 'self', workflowId: leaf.id, version: 1, input: { from: 'input' } }),
      );
      await assert.rejects(service.publish(owner, bad.id, bad.revision, 'recursive'), /cycle/);
      const bounded = await published(
        pipeline({
          kind: 'forEach',
          id: 'loop',
          workflowId: leaf.id,
          version: 1,
          maxConcurrency: 2,
          items: { from: 'input' },
        }),
      );
      const root = await service.start(owner, bounded.id, { input: Array.from({ length: 33 }, (_, i) => i) }, 'cap');
      assert.equal((await driveRoot(root.id)).status, 'failed');
      assert.equal((await db('workflow_executions').where({ parentExecutionId: root.id })).length, 0);
    });
    it('distinguishes a pinned-runtime hold from a resolvable external effect', async () => {
      const w = await published(echo);
      const remote = await service.start(owner, w.id, { runtimeProfile: 'cloud' }, 'hold');
      const old = await repo.claim('temporal', remote.id, 'value');
      assert.ok(old);
      assert.ok(await repo.setRuntimeAttention(remote.id, 'runtime_identity_mismatch'));
      assert.equal(await repo.settle(old, { kind: 'complete', output: 7 }), false);
      assert.equal(await repo.claim('temporal', remote.id, 'value'), null);
      assert.equal(await repo.setRuntimeAttention(remote.id, 'runtime_identity_mismatch'), false);
      const held = await service.execution(owner, remote.id);
      assert.equal(held.status, 'needs_attention');
      assert.ok(held.runtimeHold);
      assert.equal(
        (await service.events(owner, remote.id)).filter((e) => e.type === 'execution.runtime_attention').length,
        1,
      );
    });
    it('can claim an immediate execution when the worker clock is ahead of the database', async () => {
      const w = await published(echo);
      const timer = sinon.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 });
      try {
        const run = await service.start(owner, w.id, { input: 6 }, 'clock-skew');
        assert.equal(await worker.advanceNextNative(), true);
        assert.equal((await service.execution(owner, run.id)).output, 6);
      } finally {
        timer.restore();
      }
    });

    it('caps approved safe retries, keeping the same operation identity and respecting the delay', async () => {
      const def = structuredClone(graph);
      const tool = def.nodes.find((n) => n.id === 'read')!;
      tool.retry = { maxAttempts: 2, initialDelayMs: 30_000, maxDelayMs: 30_000 };
      const w = await published(def);
      const ex = await service.start(owner, w.id, { input: { id: 47 } }, 'retry');
      await worker.advanceNextNative();
      const [ask] = await service.steps(owner, ex.id);
      await service.signal(owner, ex.id, { stepId: ask.id, decision: 'approve' }, 'yes');
      await worker.advanceNextNative();
      outcome = { status: 'retryable', code: 'tool_busy', message: 'Confirmed no dispatch' };
      await worker.advanceNextNative();
      const [first] = await db('workflow_steps').where({ executionId: ex.id, nodeId: 'read' });
      assert.equal(first.attempts, 1);
      assert.equal(await worker.advanceNextNative(), false);
      await db('workflow_executions')
        .where({ id: ex.id })
        .update({ readyAt: new Date(0).toISOString() });
      await worker.advanceNextNative();
      const [last] = await db('workflow_steps').where({ id: first.id });
      assert.equal(last.operationId, first.operationId);
      assert.equal(last.attempts, 2);
      assert.equal((await service.execution(owner, ex.id)).status, 'failed');
      assert.equal(executionCalls, 2);
    });
    it('limits leases across every workflow owned by the same user', async () => {
      await db('users').insert({ id: 'other' });
      const first = await published(echo),
        second = await published(echo);
      for (let i = 0; i < 5; i++) await service.start(owner, i % 2 ? first.id : second.id, { input: i }, 'key' + i);
      const other = await service.create('other', { name: 'Other', draft: echo });
      await service.publish('other', other.id, 1, 'other');
      const theirs = await service.start('other', other.id, {}, 'run');
      const leases = [];
      for (let i = 0; i < 5; i++) {
        const claimed = await repo.claim('native');
        assert.ok(claimed);
        leases.push(claimed.execution);
      }
      assert.equal(leases.filter((r) => r.userId === owner).length, 4);
      assert.ok(leases.some((r) => r.id === theirs.id));
      assert.equal(await repo.claim('native'), null);
    });
    it('preserves Temporal result receipts across history retention, including a delayed first read', async () => {
      const w = await published(echo);
      const original = { ticket: 47 };
      const activities = new TemporalProjectionActivities(repo, worker);
      const createExecution = async (key: string) => {
        const run = await service.start(owner, w.id, { runtimeProfile: 'cloud', input: original }, key);
        await activities.advance(run.id, 'value');
        return run;
      };
      const early = await createExecution('early-receipt');
      const delayed = await createExecution('delayed-receipt');
      const receipt = await activities.terminalReceipt(early.id);
      assert.ok(receipt);
      const [step] = await service.steps(owner, delayed.id);
      assert.equal(await repo.pruneHistory(new Date(Date.now() + 1000).toISOString(), 100), 2);
      assert.deepEqual(await activities.terminalReceipt(early.id), receipt);
      const after = await activities.terminalReceipt(delayed.id);
      assert.ok(after);
      assert.equal(after.resultHash, digest([delayed.id, w.id, 1, 'completed', step.id, original]));
      assert.equal((await service.execution(owner, delayed.id)).output, null);
      assert.ok(!('terminalReceipt' in (await service.execution(owner, delayed.id))));

      // A row compacted before receipt storage was introduced cannot attest to a result.
      await db('workflow_executions').where({ id: delayed.id }).update({ terminalReceipt: null });
      assert.equal(await activities.terminalReceipt(delayed.id), null);
    });

    it('retains the verified receipt when a restore rebuilds a terminal projection', async () => {
      const w = await published(echo);
      const input = { ticket: 52 };
      const run = await service.start(owner, w.id, { runtimeProfile: 'cloud', input }, 'restored-receipt');
      const activities = new TemporalProjectionActivities(repo, worker);
      await activities.advance(run.id, 'value');
      const receipt = await activities.terminalReceipt(run.id);
      assert.ok(receipt);

      await db('workflow_events').where({ executionId: run.id, type: 'execution.completed' }).delete();
      await db('workflow_executions').where({ id: run.id }).update({
        status: 'running',
        currentNodeId: 'value',
        output: null,
      });
      assert.equal(await activities.repairTerminal(run.id, receipt), true);
      assert.deepEqual((await service.execution(owner, run.id)).output, input);
      assert.deepEqual(await activities.terminalReceipt(run.id), receipt);

      assert.equal(await repo.pruneHistory(new Date(Date.now() + 1000).toISOString(), 100), 1);
      assert.deepEqual(await activities.terminalReceipt(run.id), receipt);
    });

    it('resumes filtered keyset pages and keeps terminal admission receipts through retention', async () => {
      const w = await published(echo);
      const ids = [];
      for (let n = 0; n < 4; n++) ids.push((await service.start(owner, w.id, { input: n }, 'run' + n)).id);
      for (let n = 0; n < 4; n++) await worker.advanceNextNative();
      const one = await service.executionPage(owner, { workflowId: w.id, status: 'completed', limit: 2 });
      assert.equal(one.items.length, 2);
      const two = await service.executionPage(owner, {
        workflowId: w.id,
        status: 'completed',
        limit: 2,
        cursor: one.nextCursor!,
      });
      assert.equal(two.nextCursor, null);
      assert.deepEqual([...one.items, ...two.items].map((e) => e.id).sort(), ids.sort());
      await assert.rejects(service.executionPage(owner, { cursor: 'invalid' }), /Invalid pagination/);
      const e = await service.start(owner, w.id, { input: 0 }, 'run0');
      const cutoff = new Date(Date.now() + 1000).toISOString();
      assert.equal(await repo.pruneHistory(cutoff, 100), 4);
      assert.equal(await repo.pruneHistory(cutoff, 100), 0);
      const recovered = await service.start(owner, w.id, { input: 0 }, 'run0');
      assert.equal(recovered.id, e.id);
      assert.equal(recovered.input, null);
      assert.equal(recovered.output, null);
      assert.equal((await service.events(owner, e.id)).length, 1);
      if (recovered.firstAvailableSequence! > 2)
        await assert.rejects(
          service.events(owner, e.id, 1),
          (e) => e instanceof Error && 'status' in e && e.status === 410,
        );
    });
    it('requires the same memory scope as the producer fact for both new and duplicate admission', async () => {
      const w = await published(echo);
      const expected = { version: 1 as const, mode: 'default' as const, projectId: null };
      await service.start(owner, w.id, { input: 42, sourceContextScope: expected }, 'scope');
      const other = { ...expected, mode: 'project-only' as const };
      await assert.rejects(
        service.start(owner, w.id, { input: 42, sourceContextScope: other }, 'scope'),
        /memory mode/,
      );
      await assert.rejects(
        service.start(owner, w.id, { input: 42, sourceContextScope: other }, 'fresh'),
        /memory mode/,
      );
      assert.equal((await service.executionPage(owner, { workflowId: w.id })).items.length, 1);
    });
    it('rejects cycles and references unavailable on incoming branches', () => {
      const bad: WorkflowDefinition = {
        ...graph,
        nodes: graph.nodes.map((n) =>
          n.id === 'quiet' ? { ...n, kind: 'output', value: { from: 'step', nodeId: 'read' } } : n,
        ),
      };
      assert.equal(service.validate(bad).valid, false);
      assert.equal(
        service.validate({ ...graph, edges: graph.edges.map((e) => (e.id === 'finish' ? { ...e, to: 'read' } : e)) })
          .valid,
        false,
      );
    });
  });
