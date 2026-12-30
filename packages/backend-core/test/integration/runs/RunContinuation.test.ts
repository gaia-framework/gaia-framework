import { resolveRunExecutionSettings } from '../../../src/core/application/services/runs/ResolveRunExecutionSettings.js';
import assert from 'node:assert/strict';
import knex, { type Knex } from 'knex';
import sinon from 'sinon';
import { up as createRunEvents } from '../../../src/core/infrastructure/persistence/db/knex/migrations/runs/20260322164906_create_run_events_table.js';
import { up as createProjections } from '../../../src/core/infrastructure/persistence/db/knex/migrations/runs/20260412110000_create_run_recovery_projections_table.js';
import { up as createRunSequences } from '../../../src/core/infrastructure/persistence/db/knex/migrations/runs/20261020000200_create_run_event_sequences_table.js';
import { up as approvals } from '../../../src/core/infrastructure/persistence/db/knex/migrations/runs/20260427120000_create_run_approvals_tables.js';
import { up as durable } from '../../../src/core/infrastructure/persistence/db/knex/migrations/runs/20261019001000_add_run_continuations.js';
import { KnexRunApprovalDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexRunApprovalDao.js';
import { KnexRunContinuationRepository } from '../../../src/core/infrastructure/persistence/repositories/runs/KnexRunContinuationRepository.js';
import { RunApprovalRepositoryImpl } from '../../../src/core/infrastructure/persistence/repositories/runs/RunApprovalRepositoryImpl.js';
import { DefaultRunApprovalService } from '../../../src/core/infrastructure/services/runs/approval/DefaultRunApprovalService.js';
import { DefaultToolExecutor } from '../../../src/core/infrastructure/ai/tools/executors/DefaultToolExecutor.js';
import { ApprovalCheckpointToolExecutionCoordinator } from '../../../src/core/infrastructure/services/runs/approval/ApprovalCheckpointToolExecutionCoordinator.js';
import { AesGcmRunApprovalContinuationProtector } from '../../../src/core/infrastructure/services/runs/approval/AesGcmRunApprovalContinuationProtector.js';
import { RunRecoveryRequiredError } from '../../../src/core/domain/errors/RunRecoveryRequiredError.js';
import { RunExecutionLeaseLostError } from '../../../src/core/domain/errors/RunExecutionLeaseLostError.js';
import { ToolRoundBudget } from '../../../src/core/domain/services/runs/ToolRoundBudget.js';
import type { ToolExecutionContext } from '../../../src/core/domain/models/tools/ToolExecutionContext.js';
import type { MediaReferenceRecorder } from '../../../src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import { RunExecutionSessionFactoryImpl } from '../../../src/core/application/services/runs/RunExecutionSessionFactoryImpl.js';
import { chatToolResultProjector } from '../../../src/core/infrastructure/ai/llm/context/codecs/RunToolResultCodecs.js';

import { executeCompatibleToolChat } from '../../../src/core/infrastructure/ai/llm/execution/CompatibleToolChat.js';
import { ChatCompletionService } from '../../../src/core/infrastructure/services/chat/ChatCompletionService.js';
import { ToolProcessor } from '../../../src/core/infrastructure/ai/tools/processing/ToolProcessor.js';
import { ToolRegistry } from '../../../src/core/infrastructure/ai/tools/registry/ToolRegistry.js';
import { WinstonLoggerService } from '../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';

const authority = { runId: 'run-1', ownerId: 'worker-1:acquisition-1' };

describe('Durable Run continuation against persisted claims', () => {
  let db: Knex;
  let dao: KnexRunApprovalDao;
  let service: DefaultRunApprovalService;
  let context: ToolExecutionContext;
  let media: MediaReferenceRecorder;
  let contentMedia: { storeStructuredMedia: sinon.SinonStub; resolveStructuredMedia: sinon.SinonStub };
  let protector: AesGcmRunApprovalContinuationProtector;
  let approvalEnabled: boolean;

  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });

    await db.schema.createTable('runs', table => {
      table.string('id').primary();
      table.string('status').defaultTo('running');
      table.timestamp('cancelRequestedAt').nullable();
    });
    await db('runs').insert({ id: authority.runId });
    await approvals(db);
    await db.schema.alterTable('run_approval_checkpoints', table => {
      table.string('kind').nullable();
      table.string('approvalRequestId').nullable().alter();
    });
    await durable(db);
    await createRunEvents(db);
    await createProjections(db);
    await createRunSequences(db);
    await db.schema.createTable('run_processing_leases', table => {
      table.string('runId').primary();
      table.string('ownerId');
      table.timestamp('expiresAt');
    });
    await db('run_processing_leases').insert({ ...authority, expiresAt: new Date(Date.now() + 60_000) });

    media = {
      addReferences: sinon.stub().resolves(),
      replaceReferences: sinon.stub().resolves(),
      deleteReferences: sinon.stub().resolves(),
      deleteReferencesForOwners: sinon.stub().resolves(),
    };
    dao = new KnexRunApprovalDao(db, media);
    contentMedia = {
      storeStructuredMedia: sinon.stub().callsFake(async value => value),
      resolveStructuredMedia: sinon.stub().callsFake(async value => value),
    };
    approvalEnabled = false;
    protector = new AesGcmRunApprovalContinuationProtector({ getOptionalString: () => 'ab'.repeat(32) } as never);
    service = new DefaultRunApprovalService(
      {
        getOptional: (key: string) => key === 'toolApprovals.enabled' ? approvalEnabled
          : approvalEnabled && ['toolApprovals.functions.write', 'toolApprovals.functions.note'].includes(key) ? { mode: 'always' } : undefined
      } as never,
      new RunApprovalRepositoryImpl(dao),
      {
        getArgumentDisplayPolicyForFunction: () => undefined,
        getApprovalPolicyForFunction: () => undefined,
        prepareArguments: (_name: string, args: unknown) => Promise.resolve(args),
      } as never,
      { ...contentMedia, storeDisplayMedia: async (value: unknown) => value } as never,
      protector, undefined, undefined,
      { getByRunId: async () => ({ input: { runId: authority.runId, userId: 'user-1', execution: { durable: true } } }) } as never,
    );
    context = {
      runId: authority.runId,
      userId: 'user-1',
      execution: { durable: true, maxToolCallRounds: null },
      executionSession: {
        authority,
        toolRoundBudget: new ToolRoundBudget(null),
        prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
        getPreparedInput: () => [],
        prepareRequest: async (_binding, input) => [...input],
      },
    };
  });

  afterEach(async () => {
    await db.destroy();
  });

  async function checkpoint(callId = 'call-1') {
    context.executionSession!.toolRoundBudget.consume();
    await service.evaluateToolCallBatch({
      executionSession: context.executionSession,
      runId: authority.runId,
      userId: 'user-1',
      provider: 'chat_completions',
      baseSnapshotRunId: authority.runId,
      baseMessageCount: 0,
      continuationDelta: [{ messages: ['objective', 'tool request'] }],
      toolCalls: [{ providerCallId: callId, toolName: 'write', toolArguments: { path: 'note.txt' } }],
    });

    return (await dao.getActiveCheckpointForRun(authority.runId))!;
  }

  function executor(execute: (params: unknown) => Promise<unknown>) {
    return new DefaultToolExecutor({ execute }, {
      info() { }, debug() { }, warn() { }, error() { },
    } as never, undefined, undefined, service);
  }

  function invocation(callId = 'call-1') {
    return { toolName: 'write', toolArguments: { path: 'note.txt' }, providerToolCallId: callId, context };
  }

  for (const knownWindow of [true, false]) {
    it(`resumes two approval decisions and keeps declined tools out with a ${knownWindow ? 'known' : 'missing'} window`, async () => {
      const settings = resolveRunExecutionSettings({ context: { mode: 'auto' } });
      approvalEnabled = true;
      const registry = sinon.createStubInstance(ToolRegistry);
      const functions = ['write', 'note', 'read'].map(name => ({
        name, description: name, parameters: { type: 'object' as const, properties: {} },
      }));
      registry.getSchemasForReferences.callsFake(names => names.includes('notes') ? functions : functions.filter(fn => names.includes(fn.name)));
      const model = { id: 'fixture/model', provider: 'fixture', providerModel: 'model', type: 'llm' as const, displayName: 'Fixture', maxContextLength: knownWindow ? 128_000 : undefined };
      const executed = sinon.stub().resolves('saved');
      const fetch = sinon.stub(globalThis, 'fetch');
      const offered: string[][] = [];
      fetch.callsFake(async (_url, init) => {
        const request = JSON.parse(String(init?.body)) as { tools: { function: { name: string } }[] };
        offered.push(request.tools.map(tool => tool.function.name));
        const name = ['write', 'note'][offered.length - 1];
        const message = name
          ? { role: 'assistant', content: null, tool_calls: [{ id: name + '-call', type: 'function', function: { name, arguments: '{}' } }] }
          : { role: 'assistant', content: 'Saved the note.' };
        return Response.json({ choices: [{ index: 0, finish_reason: name ? 'tool_calls' : 'stop', message }] });
      });

      const attempt = async () => {
        const sessions = new RunExecutionSessionFactoryImpl(new KnexRunContinuationRepository(db, media), service, protector, contentMedia as never);
        const executionSession = await sessions.create({
          authority, userId: context.userId, signal: new AbortController().signal,
          settings,
        });
        const chat = new ChatCompletionService(sinon.createStubInstance(WinstonLoggerService), executor(executed), new ToolProcessor(registry), service);

        return executeCompatibleToolChat({
          userId: context.userId, runId: authority.runId, model: model.id, messages: [], tools: [{ name: 'notes' }],
          toolExecutionContext: { ...context, executionSession }, approvalResumeCheckpoint: await dao.getActiveCheckpointForRun(authority.runId),
        }, model, [], chat, 'https://fixture.invalid', 'fixture');
      };

      try {
        const first = await attempt();
        assert.ok('approvalRequestId' in first);
        await service.reject(authority.runId, first.approvalRequestId, context.userId);
        const second = await attempt();
        assert.ok('approvalRequestId' in second);
        await service.approve(authority.runId, second.approvalRequestId, context.userId);
        const history = await db('run_events').where({ runId: authority.runId }).orderBy('sequence');
        assert.deepEqual(history.map(event => [event.type, JSON.parse(event.payload).approvalRequestId]), [
          ['approval.rejected', first.approvalRequestId], ['approval.approved', second.approvalRequestId],
        ]);
        const final = await attempt();
        assert.ok('content' in final);
        assert.deepEqual(final.content, [{ type: 'text', text: 'Saved the note.' }]);
        assert.deepEqual(offered, [['write', 'note', 'read'], ['note', 'read'], ['note', 'read']]);
        sinon.assert.calledOnceWithMatch(executed, { toolName: 'note' });
        assert.equal((await service.getRejectedToolNames('another-run')).size, 0);
      } finally {
        fetch.restore();
      }
      const saved = await new KnexRunContinuationRepository(db, media).get(authority.runId);
      assert.equal(saved?.contextCountingSkips, knownWindow ? 0 : 3);
    });
  }

  it('rejects stale worker cancellation without consuming the successor checkpoint', async () => {
    const saved = await checkpoint();

    await db('run_processing_leases').where({ runId: authority.runId }).update({ ownerId: 'successor' });

    await assert.rejects(service.cancelActiveCheckpoint(authority.runId, authority), RunExecutionLeaseLostError);
    assert.equal((await dao.getActiveCheckpointForRun(authority.runId))?.id, saved.id);
    assert.equal((await dao.getCheckpointById(saved.id))?.toolCalls[0].executionStatus, 'pending');

    // User cancellation is authoritative even when a worker is unavailable.
    await service.cancelActiveCheckpoint(authority.runId);
    assert.equal((await dao.getCheckpointById(saved.id))?.status, 'consumed');
  });

  it('rejects unknown continuation versions and declining execution counters', async () => {
    const repository = new KnexRunContinuationRepository(db, media);
    const first = await repository.save({
      version: 1, revision: 0, runId: authority.runId, rounds: 3, compactions: 1, contextCountingSkips: 2,
    }, authority);

    await assert.rejects(repository.save({ ...first, rounds: 2 }, authority), RunRecoveryRequiredError);
    await assert.rejects(repository.save({ ...first, compactions: 0 }, authority), RunRecoveryRequiredError);
    assert.equal((await repository.get(authority.runId))?.contextCountingSkips, 2);
    await assert.rejects(repository.save({ ...first, contextCountingSkips: 1 }, authority), RunRecoveryRequiredError);
    await db('run_continuations').where({ runId: authority.runId }).update({
      state: JSON.stringify({ ...first, version: 99 }),
    });
    await assert.rejects(repository.get(authority.runId), RunRecoveryRequiredError);
  });

  it('retains a transport fingerprint through persisted working-context reloads', async () => {
    const repository = new KnexRunContinuationRepository(db, media);
    const binding = {
      provider: 'openai_responses' as const,
      model: 'azure/team-sol',
      codecVersion: 2,
      transportIdentity: 'ab'.repeat(32)
    };

    await repository.save({ version: 1, revision: 0, runId: authority.runId, rounds: 1, compactions: 1, binding }, authority);
    assert.deepEqual((await repository.get(authority.runId))?.binding, binding);
  });

  it('round-trips a canonical input boundary without changing legacy continuation records or execution counters', async () => {
    const repository = new KnexRunContinuationRepository(db, media);
    const legacy = await repository.save({ version: 1, revision: 0, runId: authority.runId, rounds: 7, compactions: 2 }, authority);

    assert.deepEqual(await repository.get(authority.runId), legacy);
    const inputBoundary = { checkpointId: 'completion-join', fingerprint: '11'.repeat(32) };
    const saved = await repository.save({ ...legacy, inputBoundary }, authority);
    const replacement = new KnexRunContinuationRepository(db, media);

    assert.deepEqual(await replacement.get(authority.runId), saved);
    assert.deepEqual((await replacement.get(authority.runId))?.inputBoundary, inputBoundary);
    const advanced = await replacement.save({ ...saved, inputBoundary: undefined }, authority);

    assert.equal((await repository.get(authority.runId))?.inputBoundary, undefined);
    assert.equal(advanced.rounds, 7);
    assert.equal(advanced.compactions, 2);
  });

  it('rejects a malformed persisted canonical input boundary instead of dropping its identity', async () => {
    const repository = new KnexRunContinuationRepository(db, media);
    const saved = await repository.save({ version: 1, revision: 0, runId: authority.runId, rounds: 7, compactions: 2 }, authority);

    await db('run_continuations').where({ runId: authority.runId }).update({
      state: JSON.stringify({
        ...saved,
        inputBoundary: { checkpointId: 'completion-join', fingerprint: 'corrupt' },
      })
    });
    await assert.rejects(repository.get(authority.runId), RunRecoveryRequiredError);
  });

  for (const gated of [false, true]) {
    it(`protects Responses opaque execution and approval continuations against transport changes (gated=${gated})`, async () => {
      approvalEnabled = gated;
      const binding = {
        version: 3 as const,
        model: 'azure/team-sol',
        codecVersion: 2,
        transportIdentity: 'ab'.repeat(32)
      };
      const original = [{ type: 'reasoning', id: 'reason-1', summary: [], encrypted_content: 'opaque-provider-state' }];

      context.executionSession!.toolRoundBudget.consume();
      await service.evaluateToolCallBatch({
        executionSession: context.executionSession,
        runId: authority.runId,
        userId: 'user-1',
        provider: 'openai_responses',
        baseSnapshotRunId: authority.runId,
        baseMessageCount: 0,
        continuationProtection: binding,
        continuationDelta: original,
        toolCalls: [{ providerCallId: 'call-1', toolName: 'write', toolArguments: { path: 'note.txt' } }],
      });
      const saved = (await dao.getActiveCheckpointForRun(authority.runId))!;

      assert.equal(saved.durableExecution, true);
      assert.ok(!JSON.stringify(saved.continuationDelta).includes('opaque-provider-state'));
      assert.deepEqual(await service.resolveProviderContinuation(saved, binding), original);
      await assert.rejects(service.resolveProviderContinuation(saved, { ...binding, transportIdentity: 'cd'.repeat(32) }));
      assert.deepEqual((await dao.getCheckpointById(saved.id))?.continuationDelta, saved.continuationDelta);
    });
  }

  it('saves the complete batch before dispatch and restores a completed result without replay', async () => {
    const saved = await checkpoint();
    let effects = 0;
    const execute = async () => {
      assert.equal((await dao.getCheckpointById(saved.id))!.toolCalls[0].executionStatus, 'executing');
      effects += 1;

      return { file: 'note.txt', hash: 'verified' };
    };
    const result = await executor(execute).execute(invocation());
    const restored = await executor(execute).execute(invocation());

    assert.deepEqual(restored, result);
    assert.equal(effects, 1);
    assert.equal((await dao.getCheckpointById(saved.id))!.consumedRounds, 1);
  });

  it('rejects duplicate or empty call IDs before a durable batch becomes executable', async () => {
    context.executionSession!.toolRoundBudget.consume();

    for (const ids of [['same', 'same'], ['']]) {
      await assert.rejects(service.evaluateToolCallBatch({
        executionSession: context.executionSession,
        runId: authority.runId,
        userId: 'user-1',
        provider: 'chat_completions',
        baseSnapshotRunId: authority.runId,
        baseMessageCount: 0,
        continuationDelta: [],
        toolCalls: ids.map(providerCallId => ({ providerCallId, toolName: 'write', toolArguments: {} })),
      }), RunRecoveryRequiredError);
      assert.equal(await dao.getActiveCheckpointForRun(authority.runId), null);
    }
  });

  it('persists coordinated media once and never overwrites originals with model previews', async () => {
    const saved = await checkpoint();
    const original = { text: 'x'.repeat(100_000), media: { type: 'image', data: 'provider-inline-data' } };
    const canonical = { ...original, media: { type: 'image', mediaId: 'owned-media' } };

    contentMedia.storeStructuredMedia.callsFake(async value => value === original
      || JSON.stringify(value) === JSON.stringify(original) ? canonical : value);
    contentMedia.resolveStructuredMedia.callsFake(async value => JSON.stringify(value) === JSON.stringify(canonical) ? original : value);
    const execute = sinon.stub().resolves(original);
    const coordinator = new ApprovalCheckpointToolExecutionCoordinator(service, executor(execute));

    const first = await coordinator.resolveCheckpointToolCalls(saved, context);
    const persisted = (await dao.getCheckpointById(saved.id))!;

    assert.deepEqual(persisted.toolCalls[0].output, canonical);
    assert.equal((first.results[0].output as Record<string, unknown>).truncated, true);

    // Returning a saved result resolves media at the provider boundary, while the
    // canonical checkpoint remains unchanged and no upload or action is repeated.
    const resumed = await coordinator.resolveCheckpointToolCalls(persisted, context);

    assert.deepEqual(resumed.results[0].output, first.results[0].output);
    assert.deepEqual((await dao.getCheckpointById(saved.id))!.toolCalls[0].output, canonical);
    sinon.assert.calledOnce(execute);
    assert.equal(contentMedia.storeStructuredMedia.getCalls().filter(call => JSON.stringify(call.args[0]) === JSON.stringify(original)).length, 1);
  });

  for (const situation of ['unchanged', 'modified item', 'new round', 'revision', 'cancelled', 'owner changed', 'expired']) {
    it(`rechecks the first prepared continuation after counting: ${situation}`, async () => {
      const repository = new KnexRunContinuationRepository(db, media);
      const verify = sinon.spy(repository, 'confirmUnchanged');
      const factory = new RunExecutionSessionFactoryImpl(repository, service, protector, contentMedia as never);
      const session = await factory.create({ authority, userId: 'user-1', signal: new AbortController().signal,
        settings: { durable: true, maxToolCallRounds: 4, context: { mode: 'auto' } } });
      const input = [{ text: 'initial', nested: { quantity: 2 } }];
      const binding = { provider: 'chat_completions' as const, model: 'model', codecVersion: 1 };
      const adapter = { contextWindowTokens: 1000, reservedOutputTokens: 10, compact: sinon.stub().rejects(),
        countTokens: async () => {
          const saved = await repository.get(authority.runId);
          assert(saved);
          assert.equal(saved.revision, 1);
          if (situation === 'modified item') input[0].nested.quantity = 1;
          if (situation === 'new round') session.toolRoundBudget.consume();
          if (situation === 'revision') await repository.save(saved, authority);
          if (situation === 'cancelled') await db('runs').where({ id: authority.runId }).update({ cancelRequestedAt: new Date() });
          if (situation === 'owner changed') await db('run_processing_leases').update({ ownerId: 'replacement' });
          if (situation === 'expired') await db('run_processing_leases').update({ expiresAt: new Date(Date.now() - 1000) });

          return 15;
        } };
      const preparing = session.prepareRequest(binding, input, adapter);
      if (situation === 'unchanged' || situation === 'modified item' || situation === 'new round') {
        assert.deepEqual(await preparing, input);
        const saved = await repository.get(authority.runId);
        assert(saved);
        assert.equal(saved.revision, 2);
        assert.equal(saved.rounds, situation === 'new round' ? 1 : 0);
        assert.equal(contentMedia.storeStructuredMedia.callCount, situation === 'unchanged' ? 1 : 2);
      } else {
        await assert.rejects(preparing, RunRecoveryRequiredError);
        assert.equal(contentMedia.storeStructuredMedia.callCount, 1);
      }
      assert.equal(verify.callCount, situation === 'modified item' || situation === 'new round' ? 0 : 1);
      sinon.assert.notCalled(adapter.compact);
    });
  }

  it('jointly budgets eight persisted outputs and recovers without repeating their effects', async () => {
    const factory = new RunExecutionSessionFactoryImpl(new KnexRunContinuationRepository(db, media), service, protector, contentMedia as never);
    const sessionInput = {
      authority, userId: 'user-1', signal: new AbortController().signal,
      settings: { durable: true, maxToolCallRounds: null, context: { mode: 'auto' as const } },
    };
    context = { ...context, executionSession: await factory.create(sessionInput) };
    context.executionSession!.toolRoundBudget.consume();
    const values = Array.from({ length: 8 }, (_, index) => ({ index, text: `worker-${index} `.repeat(5000) }));

    await service.evaluateToolCallBatch({
      executionSession: context.executionSession, runId: authority.runId, userId: 'user-1',
      provider: 'chat_completions', baseSnapshotRunId: authority.runId, baseMessageCount: 0,
      continuationDelta: [],
      toolCalls: values.map(value => ({ providerCallId: `call-${value.index}`, toolName: 'write', toolArguments: { index: value.index } })),
    });
    const saved = (await dao.getActiveCheckpointForRun(authority.runId))!;
    let effects = 0;
    const execute = async (params: unknown) => {
      const args = (params as { toolArguments: { index: number } }).toolArguments;
      effects++;
      return values[args.index];
    };
    const coordinator = new ApprovalCheckpointToolExecutionCoordinator(service, executor(execute));
    const first = await coordinator.resolveCheckpointToolCalls(saved, context);
    const persisted = (await dao.getCheckpointById(saved.id))!;
    assert.equal(effects, 8);
    assert.deepEqual(persisted.toolCalls.map(call => call.output), values);

    // Simulate replacement after canonical results persisted, before model dispatch.
    context = { ...context, executionSession: await factory.create(sessionInput) };
    const recovered = await coordinator.resolveCheckpointToolCalls(persisted, context);
    await service.markCheckpointConsumed(saved.id, authority);
    assert.equal(effects, 8);
    assert.deepEqual(recovered.results.map(result => [result.providerCallId, result.executionStatus, result.output]),
      first.results.map(result => [result.providerCallId, result.executionStatus, result.output]));

    type NativeMessage = { role: string; content: string; tool_call_id?: string };
    const input: NativeMessage[] = recovered.results.map(result => ({ role: 'tool', tool_call_id: result.providerCallId, content: JSON.stringify(result.output) }));
    const adapter = {
      contextWindowTokens: 160_000, reservedOutputTokens: 8000,
      toolResults: chatToolResultProjector<NativeMessage>(),
      countTokens: async (items: readonly NativeMessage[]) => JSON.stringify(items).length,
      compact: async (items: readonly NativeMessage[]) => [...items],
    };
    const binding = { provider: 'chat_completions' as const, model: 'fixture', codecVersion: 1 };
    const prepared = await context.executionSession!.prepareRequest(binding, input, adapter);

    assert.ok(await adapter.countTokens(prepared) < (160_000 - 8000) * 0.75);
    assert.ok(prepared.some(message => message.content.length > 32_768));
    assert.deepEqual((await dao.getCheckpointById(saved.id))!.toolCalls.map(call => call.output), values);
    const restarted = await factory.create(sessionInput);
    assert.deepEqual(await restarted.prepareRequest(binding, [], adapter), prepared);
    assert.equal(effects, 8);
  });

  it('rejects invalid or reset round counters without consuming the previous boundary', async () => {
    const saved = await checkpoint();

    await executor(async () => 'done').execute(invocation());

    for (const consumedRounds of [undefined, 0, -1, 1.5, Number.NaN, 1]) {
      await assert.rejects(dao.createExecutionCheckpoint({
        ...saved,
        id: `invalid-${String(consumedRounds)}`,
        consumedRounds,
        toolCalls: [{ ...saved.toolCalls[0], providerCallId: 'next-call', executionStatus: 'pending' }],
      }, authority), RunRecoveryRequiredError);
      assert.equal((await dao.getActiveCheckpointForRun(authority.runId))!.id, saved.id);
    }
  });

  it('stores canonical media before encryption and refreshes it after bound decryption', async () => {
    const binding = { version: 2, model: 'google/test-model', codecVersion: 1 } as const;
    const original = [{ kind: 'google_contents', contents: [{ type: 'image', url: 'https://media.invalid/expired' }] }];
    const canonical = [{ kind: 'google_contents', contents: [{ type: 'image', mediaId: 'owned-media' }] }];
    const refreshed = [{ kind: 'google_contents', contents: [{ type: 'image', url: 'https://media.invalid/refreshed' }] }];

    contentMedia.storeStructuredMedia.callsFake(async value => value === original ? canonical : value);
    contentMedia.resolveStructuredMedia.callsFake(async value => JSON.stringify(value) === JSON.stringify(canonical) ? refreshed : value);
    context.executionSession!.toolRoundBudget.consume();

    await service.evaluateToolCallBatch({
      executionSession: context.executionSession,
      runId: authority.runId,
      userId: 'user-1',
      provider: 'google_generate_content',
      baseSnapshotRunId: authority.runId,
      baseMessageCount: 0,
      continuationProtection: binding,
      continuationDelta: original,
      toolCalls: [{ providerCallId: 'call-1', toolName: 'write', toolArguments: { path: 'note.txt' } }],
    });

    const saved = (await dao.getActiveCheckpointForRun(authority.runId))!;

    assert.deepEqual(protector.unprotect({ checkpoint: saved, binding }), canonical);
    assert.ok(!JSON.stringify(saved.continuationDelta).includes('expired'));
    assert.deepEqual(await service.resolveProviderContinuation(saved, binding), refreshed);
    await assert.rejects(service.resolveProviderContinuation(saved, { ...binding, model: 'wrong-model' }));
    await executor(async () => 'done').execute(invocation());
    sinon.assert.notCalled(media.replaceReferences as sinon.SinonStub);
    assert.ok((media.addReferences as sinon.SinonStub).getCalls().some(call => JSON.stringify(call.args[3]).includes('owned-media')));
  });

  it('preserves the originally approved argument hash while resolving the exact stored media claim', async () => {
    approvalEnabled = true;
    const original = { input: { type: 'image', url: 'https://media.invalid/original' }, operation: 'inspect' };
    const canonical = { ...original, input: { type: 'image', mediaId: 'owned-media' } };
    const refreshed = { ...original, input: { type: 'image', url: 'https://media.invalid/refreshed' } };

    contentMedia.storeStructuredMedia.callsFake(async value => value === original ? canonical : value);
    contentMedia.resolveStructuredMedia.callsFake(async value => JSON.stringify(value) === JSON.stringify(canonical) ? refreshed : value);
    context.executionSession!.toolRoundBudget.consume();
    const evaluation = await service.evaluateToolCallBatch({
      executionSession: context.executionSession,
      runId: authority.runId,
      userId: 'user-1',
      provider: 'chat_completions',
      baseSnapshotRunId: authority.runId,
      baseMessageCount: 0,
      continuationDelta: [],
      toolCalls: [{ providerCallId: 'call-1', toolName: 'write', toolArguments: original }],
    });

    assert.equal(evaluation.kind, 'approval_required');

    if (evaluation.kind !== 'approval_required') throw new Error('Approval was not created');

    const approvedHash = evaluation.approvalRequest.gatedToolCalls[0].toolArgumentsHash;

    assert.equal(approvedHash, service.hashToolArguments(original));
    assert.equal(evaluation.checkpoint.toolCalls[0].toolArgumentsStoredHash, service.hashToolArguments(canonical));
    await service.approve(authority.runId, evaluation.approvalRequest.id, 'user-1');

    const saved = (await dao.getActiveCheckpointForRun(authority.runId))!;
    const execute = sinon.stub().resolves('inspected');
    const coordinator = new ApprovalCheckpointToolExecutionCoordinator(service, executor(execute));

    await coordinator.resolveCheckpointToolCalls(saved, context);
    assert.deepEqual(execute.firstCall.args[0].toolArguments, refreshed);
    assert.equal((await dao.getCheckpointById(saved.id))!.toolCalls[0].toolArgumentsHash, approvedHash);

    await assert.rejects(coordinator.resolveCheckpointToolCalls({
      ...saved,
      toolCalls: [{ ...saved.toolCalls[0], toolArguments: { ...canonical, operation: 'delete' } }],
    }, context), /arguments changed/);
    sinon.assert.calledOnce(execute);
  });

  it('leaves a started action uncertain after a lost result and forbids duplicate delivery', async () => {
    const saved = await checkpoint();
    let effects = 0;
    const execute = async () => {
      effects += 1;

      throw new Error('connection lost after write');
    };

    await assert.rejects(executor(execute).execute(invocation()), RunRecoveryRequiredError);
    await assert.rejects(executor(execute).execute(invocation()), RunRecoveryRequiredError);
    await assert.rejects(checkpoint('call-2'), RunRecoveryRequiredError);
    assert.equal(effects, 1);
    assert.equal((await dao.getCheckpointById(saved.id))!.toolCalls[0].executionStatus, 'executing');
  });

  it('retains the previous completed boundary until the successor commits, without clearing history', async () => {
    const first = await checkpoint();

    await executor(async () => 'done').execute(invocation());
    await service.markCheckpointConsumed(first.id, authority);
    assert.equal((await dao.getActiveCheckpointForRun(authority.runId))!.id, first.id);

    const next = await checkpoint('call-2');

    assert.notEqual(next.id, first.id);
    const historical = (await dao.getCheckpointById(first.id))!;

    assert.equal(historical.status, 'consumed');
    assert.deepEqual(historical.continuationDelta, first.continuationDelta);
    assert.equal(historical.toolCalls[0].output, 'done');
  });

  it('rejects the old worker claim and late result after a new lease owner takes over', async () => {
    const saved = await checkpoint();

    await db('run_processing_leases').update({ ownerId: 'worker-2:new-acquisition' });

    await assert.rejects(dao.claimCheckpointToolCallsForExecution(saved.id, ['call-1'], authority), RunRecoveryRequiredError);
    await assert.rejects(dao.recordCheckpointToolCallResults(saved.id, [{ providerCallId: 'call-1', executionStatus: 'succeeded', output: 'late' }], authority), RunRecoveryRequiredError);
    assert.equal((await dao.getCheckpointById(saved.id))!.toolCalls[0].executionStatus, 'pending');
  });

  it('rejects dispatch after persisted cancellation even before the cancellation signal arrives', async () => {
    const saved = await checkpoint();

    await db('runs').where({ id: authority.runId }).update({ cancelRequestedAt: new Date() });
    await assert.rejects(dao.claimCheckpointToolCallsForExecution(saved.id, ['call-1'], authority), RunRecoveryRequiredError);
    assert.equal((await dao.getCheckpointById(saved.id))!.toolCalls[0].executionStatus, 'pending');
  });

  it('retains original execution records when cancellation stops further work', async () => {
    const saved = await checkpoint();

    await dao.cancelActiveCheckpointAndClearContinuation(authority.runId);
    const cancelled = (await dao.getCheckpointById(saved.id))!;

    assert.equal(cancelled.status, 'consumed');
    assert.deepEqual(cancelled.continuationDelta, saved.continuationDelta);
    await assert.rejects(executor(async () => 'must not execute').execute(invocation()), RunRecoveryRequiredError);
  });

  it('checks both lease ownership and revision when replacing the working context', async () => {
    const repository = new KnexRunContinuationRepository(db, media);
    const state = { version: 1 as const, revision: 0, runId: authority.runId, rounds: 5, compactions: 1 };
    const saved = await repository.save(state, authority);

    assert.equal(saved.revision, 1);
    await assert.rejects(repository.save(state, authority), RunRecoveryRequiredError);
    await db('run_processing_leases').update({ expiresAt: new Date(0) });
    await assert.rejects(repository.save(saved, authority), RunRecoveryRequiredError);
    assert.equal((await repository.get(authority.runId))!.rounds, 5);
  });
});
