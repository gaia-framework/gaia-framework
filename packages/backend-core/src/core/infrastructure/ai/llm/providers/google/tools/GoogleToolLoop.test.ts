import { expect } from "chai";
import sinon from "sinon";
import createKnex from 'knex';
import { createHash } from 'node:crypto';
import type { Content, GenerateContentResponse } from '@google/genai';
import type { LLMFinalCandidateDecision } from "../../../../../../domain/ports/ai/llm/LLMProvider.js";
import { TOOL_CORRECTION_INSTRUCTION, ToolExecutionFailure } from "../../../../tools/executors/ToolExecutionFailure.js";
import { LLMResponseIncompleteError } from '../../../../../../domain/errors/LLMResponseIncompleteError.js';
import {
  streamGoogleBufferedToolLoop,
  streamGoogleNativeToolLoop,
} from "./GoogleToolLoop.js";

import { ToolRoundBudget } from '../../../../../../domain/services/runs/ToolRoundBudget.js';
import { GoogleApprovalCoordinator } from './GoogleApprovalCoordinator.js';
import { buildToolInvocationId } from '../../../../../../domain/services/tools/ToolInvocationIdentity.js';
import { KnexWebRetrievalRepository } from '../../../../../persistence/repositories/web/KnexWebRetrievalRepository.js';
import { up as managedWeb } from '../../../../../persistence/db/knex/migrations/web/20261020000100_add_managed_web_retrieval.js';
import { up as canonicalSearch } from '../../../../../persistence/db/knex/migrations/web/20261023000100_add_canonical_search_request.js';

describe("GoogleToolLoop", () => {
  for (const streaming of [false, true]) {
    it(`admits distinct missing-ID web turns with stable canonical identities (${streaming ? 'native' : 'buffered'})`, async () => {
      const db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
      const scope = { userId: 'owner', conversationId: 'conversation', runId: '11111111-1111-4111-8111-111111111111' };

      try {
        await db.schema.createTable('messages', table => table.uuid('id').primary());
        await db.schema.createTable('conversations', table => {
          table.string('id').primary();
          table.string('userId');
        });
        await db.schema.createTable('runs', table => {
          table.uuid('id').primary(); table.string('userId'); table.string('conversationId');
          table.string('status'); table.timestamp('cancelRequestedAt');
        });
        await db.schema.createTable('tool_invocations', table => {
          table.string('id').primary(); table.uuid('runId'); table.string('conversationId');
        });
        await db.schema.createTable('run_processing_leases', table => {
          table.uuid('runId'); table.string('ownerId'); table.timestamp('expiresAt');
        });
        await managedWeb(db);
        await canonicalSearch(db);
        await db('conversations').insert({ id: scope.conversationId, userId: scope.userId });
        await db('runs').insert({ id: scope.runId, userId: scope.userId, conversationId: scope.conversationId, status: 'running' });

        const repository = new KnexWebRetrievalRepository(db);
        const ids: string[] = [];
        const admissions: string[] = [];
        const record = sinon.stub().callsFake(async input => {
          const toolInvocationId = buildToolInvocationId(input.runId, input.provider, input.providerToolCallId);

          await db('tool_invocations').insert({ id: toolInvocationId, runId: scope.runId, conversationId: scope.conversationId }).onConflict('id').ignore();

          return { type: 'tool_invocation', toolInvocationId, functionName: input.functionName, status: input.status };
        });
        const update = sinon.stub().callsFake(async input => ({ type: 'tool_invocation',
          toolInvocationId: buildToolInvocationId(input.runId, input.provider, input.providerToolCallId),
          functionName: input.functionName, status: input.status }));
        const execute = sinon.stub().callsFake(async params => {
          ids.push(params.providerToolCallId);

          const toolInvocationId = buildToolInvocationId(scope.runId, params.invocationProvider, params.providerToolCallId);
          const requestHash = createHash('sha256').update(params.toolArguments).digest('hex');
          const reservation = await repository.reserve({ scope, toolInvocationId, operation: 'web_search', requestHash });

          admissions.push(reservation.status);

          if (reservation.status === 'reserved') {
            const version = await repository.markDispatched(scope, toolInvocationId, reservation.claimVersion!);

            await repository.accept(scope, toolInvocationId, version!, [], { results: [] });
          }

          return reservation;
        });
        let turn = 0;
        const next = () => {
          turn++;

          return { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: turn < 3
            ? [{ functionCall: { name: 'web_search', args: { query: `Distinct topic ${turn}` } } },
              { functionCall: { id: `native-${turn}`, name: 'web_search', args: { query: `Native topic ${turn}` } } }]
            : [{ text: 'Done' }] } }] } as GenerateContentResponse;
        };
        const options = { contents: [], maxIterations: 2, toolExecutionContext: { userId: scope.userId, runId: scope.runId },
          toolExecutor: { execute } as never, toolInvocationService: { recordProviderToolInvocation: record, updateProviderToolInvocation: update } as never,
          loggerService: { warn: sinon.stub() } as never };
        const events = streaming ? streamGoogleNativeToolLoop({ ...options, textContentItemId: 'text', request: async () => chunks([next()]) })
          : streamGoogleBufferedToolLoop({ ...options, request: async () => next() });

        for await (const _event of events) { /* Complete both independently admitted tool turns. */ }

        expect(admissions).to.deep.equal(['reserved', 'reserved', 'reserved', 'reserved']);
        expect(new Set(ids).size).to.equal(4);
        expect(ids[1]).to.equal('native-1');
        expect(ids[3]).to.equal('native-2');
        expect(record.getCalls().map(call => call.args[0].providerToolCallId)).to.deep.equal(ids);
        expect(update.getCalls().map(call => call.args[0].providerToolCallId)).to.deep.equal(ids);
        expect(await db('web_retrieval_operations').count({ count: '*' }).first()).to.deep.equal({ count: 4 });
      } finally { await db.destroy(); }
    });
  }

  for (const streaming of [false, true]) {
    it(`keeps replaced prepared history instead of resurrecting or retiring it (${streaming ? 'native' : 'buffered'})`, async () => {
      const contexts: Content[][] = [];
      let preparations = 0;
      const request = sinon.stub().callsFake(async items => {
        contexts.push(structuredClone(items));

        return response([{ text: `Draft ${contexts.length}` }]);
      });
      const review = sinon.stub().callsFake(async () => review.callCount < 4
        ? { kind: 'continue', instruction: `Correction ${review.callCount}` }
        : { kind: 'final', message: { role: 'assistant', content: [{ type: 'text', text: 'Final' }] } });
      const options = { contents: [{ role: 'user', parts: [{ text: 'Original user history' }] }], maxIterations: 3,
        toolExecutionContext: { userId: 'user' }, toolExecutor: { execute: sinon.stub() } as never,
        loggerService: { warn: sinon.stub() } as never, beforeFinalCandidate: review,
        prepareContext: async (items: readonly Content[]) => preparations++ === 2
          ? [{ role: 'user', parts: [{ text: 'Prepared replacement' }] }, ...structuredClone(items.slice(1))] : [...items] };
      const stream = streaming ? streamGoogleNativeToolLoop({ ...options, textContentItemId: 'text', request: async items => chunks([await request(items)]) })
        : streamGoogleBufferedToolLoop({ ...options, request });

      for await (const _update of stream) { /* Drain the original allowance. */ }

      expect(contexts.map(items => items.length)).to.deep.equal([1, 3, 3, 5]);
      expect(JSON.stringify(contexts[3])).to.include('Prepared replacement').and.include('Draft 2').and.include('Draft 3');
      expect(JSON.stringify(contexts[3])).not.to.include('Original user history').and.not.to.include('Draft 1');
    });

    it(`retires the old pair at an admitted signed tool turn and preserves its approval input (${streaming ? 'native' : 'buffered'})`, async () => {
      const contexts: Content[][] = [];
      const request = sinon.stub().callsFake(async items => {
        contexts.push(structuredClone(items));

        return contexts.length === 3 ? response([{ text: 'Actual tool reasoning', thought: true, thoughtSignature: 'signed-tool' },
        { functionCall: { id: 'real-call', name: 'read_source', args: {} } }]) : response([{ text: `Draft ${contexts.length}` }]);
      });
      const review = sinon.stub().callsFake(async () => review.callCount < 5
        ? { kind: 'continue', instruction: `Correction ${review.callCount}` }
        : { kind: 'final', message: { role: 'assistant', content: [{ type: 'text', text: 'Verified final' }] } });
      const execute = sinon.stub().resolves({ actual: 'tool result' });
      const approval = sinon.createStubInstance(GoogleApprovalCoordinator);
      let approvalHistory: unknown;

      approval.evaluate.callsFake(async input => {
        approvalHistory = structuredClone(input.continuationContents);

        return null;
      });

      const options = { contents: [{ role: 'user', parts: [{ text: 'Original task' }] }], maxIterations: 5,
        toolExecutionContext: { userId: 'user', runId: 'run' }, toolExecutor: { execute } as never,
        loggerService: { warn: sinon.stub() } as never, beforeFinalCandidate: review, approvalCoordinator: approval };
      const stream = streaming ? streamGoogleNativeToolLoop({ ...options, textContentItemId: 'text', request: async items => chunks([await request(items)]) })
        : streamGoogleBufferedToolLoop({ ...options, request });

      for await (const _update of stream) { /* Drain tool and correction turns. */ }

      expect(JSON.stringify(contexts[5])).to.include('Draft 5').and.include('real-call').and.include('signed-tool').and.include('tool result');
      expect(JSON.stringify(contexts[5])).not.to.include('Draft 1').and.not.to.include('Draft 2').and.not.to.include('Draft 4');
      expect(JSON.stringify(approvalHistory)).to.include('Original task').and.include('real-call').and.include('signed-tool');
      expect(JSON.stringify(approvalHistory)).not.to.include('Draft 2').and.not.to.include('Correction 2');
      expect(review.getCalls().map(call => call.args[1])).to.deep.equal([5, 4, 2, 1, 0]);
      sinon.assert.calledOnce(execute);
      sinon.assert.calledOnce(approval.evaluate);
    });

    for (const maximum of [1, 2]) {
      it(`retires a rejected pair only after tool admission and before approval pause (${streaming ? 'native' : 'buffered'}, ${maximum})`, async () => {
        const budget = new ToolRoundBudget(maximum);
        const original = { role: 'user', parts: [{ text: 'Original task' }] };
        const parts = [{ text: 'Pending real calls', thought: true, thoughtSignature: 'pending-signature' },
        { inlineData: { mimeType: 'image/png', data: 'pending-media' } },
        { functionCall: { id: 'pending-a', name: 'first', args: {} } }, { functionCall: { id: 'pending-b', name: 'second', args: {} } }];
        const request = sinon.stub().onCall(0).resolves(response([{ text: 'Rejected draft' }])).onCall(1).resolves(response(parts));
        const approval = sinon.createStubInstance(GoogleApprovalCoordinator);
        const event = { type: 'approval.required', approvalRequestId: 'approval', checkpointId: 'checkpoint', summary: 'Approve actual calls',
          gatedToolCalls: [{ providerCallId: 'pending-a', toolName: 'first', summary: 'First' }, { providerCallId: 'pending-b', toolName: 'second', summary: 'Second' }] };

        approval.evaluate.resolves(event);

        const execute = sinon.stub();
        const options = { contents: [original], maxIterations: 999,
          toolExecutionContext: { userId: 'user', runId: 'run', executionSession: { toolRoundBudget: budget } as never },
          toolExecutor: { execute } as never, loggerService: { warn: sinon.stub() } as never, approvalCoordinator: approval,
          beforeFinalCandidate: async () => ({ kind: 'continue' as const, instruction: 'Private correction' }) };
        const stream = streaming ? streamGoogleNativeToolLoop({ ...options, textContentItemId: 'text', request: async items => chunks([await request(items)]) })
          : streamGoogleBufferedToolLoop({ ...options, request });
        const updates = [];
        let failure: unknown;

        try { for await (const update of stream) updates.push(update); } catch (error) { failure = error; }

        expect(budget.consumed).to.equal(maximum);
        sinon.assert.notCalled(execute);

        if (maximum === 1) {
          expect(failure).to.be.instanceOf(Error);
          sinon.assert.notCalled(approval.evaluate);
        } else {
          expect(failure).to.be.undefined;

          const evaluated = approval.evaluate.firstCall.args[0];

          expect(evaluated.continuationContents).to.deep.equal([original, { role: 'model', parts }]);
          expect(evaluated.calls.map(call => call.internalId)).to.deep.equal(['pending-a', 'pending-b']);
          expect(updates.at(-1)).to.deep.equal({ kind: 'approval_required', event });
        }
      });
    }

    it(`keeps media-bearing rejected turns in ${streaming ? 'native' : 'buffered'} history`, async () => {
      const contexts: Content[][] = [];
      const image = { inlineData: { mimeType: 'image/png', data: 'actual-image' } };
      const request = sinon.stub().callsFake(async items => {
        contexts.push(structuredClone(items));

        return response(contexts.length === 1 ? [image, { text: 'Draft 1' }] : [{ text: `Draft ${contexts.length}` }]);
      });
      const review = sinon.stub().onCall(0).resolves({ kind: 'continue', instruction: 'Correction 1' })
        .onCall(1).resolves({ kind: 'continue', instruction: 'Correction 2' });
      const options = { contents: [{ role: 'user', parts: [{ text: 'Original task' }] }], maxIterations: 2,
        toolExecutionContext: { userId: 'user' }, toolExecutor: { execute: sinon.stub() } as never,
        loggerService: { warn: sinon.stub() } as never, beforeFinalCandidate: review };
      const stream = streaming ? streamGoogleNativeToolLoop({ ...options, textContentItemId: 'text', request: async items => chunks([await request(items)]) })
        : streamGoogleBufferedToolLoop({ ...options, request });

      for await (const _update of stream) { /* Preserve generated media independently from rejected text. */ }

      expect(contexts.map(items => items.length)).to.deep.equal([1, 3, 5]);
      expect(contexts[2][1].parts).to.deep.include(image);
    });
  }

  for (const streaming of [false, true]) {
    for (const maximum of [5, null]) {
      it(`retires only superseded rejected pairs in ${streaming ? 'native' : 'buffered'} correction history (${maximum})`, async () => {
        const budget = new ToolRoundBudget(maximum, 2);
        const original = { role: 'user', parts: [{ text: 'Original task and constraints' }] };
        const contexts: Content[][] = [];
        const request = sinon.stub().callsFake(async context => {
          contexts.push(structuredClone(context));

          const index = contexts.length;

          return response([{ text: `Reasoning ${index}`, thought: true, thoughtSignature: `signature-${index}` }, { text: `Draft ${index}` }]);
        });
        const finalMessage = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Verified final' }] };
        const review = sinon.stub().callsFake(async () => review.callCount < 4
          ? { kind: 'continue', instruction: `Correction ${review.callCount}` } : { kind: 'final', message: finalMessage });
        const execute = sinon.stub();
        const options = { contents: [original], maxIterations: 999,
          toolExecutionContext: { userId: 'user', executionSession: { toolRoundBudget: budget } as never },
          toolExecutor: { execute } as never, loggerService: { warn: sinon.stub() } as never, beforeFinalCandidate: review };
        const updates = [];
        const stream = streaming ? streamGoogleNativeToolLoop({ ...options, textContentItemId: 'text',
          request: async context => chunks([await request(context)]) }) : streamGoogleBufferedToolLoop({ ...options, request });

        for await (const update of stream) updates.push(update);

        expect(contexts.map(context => context.length)).to.deep.equal([1, 3, 3, 3]);
        expect(contexts[3][0]).to.deep.equal(original);
        expect(contexts[3][1].parts).to.deep.equal([
          { text: 'Reasoning 3', thought: true, thoughtSignature: 'signature-3' }, { text: 'Draft 3' },
        ]);
        expect(contexts[3][2]).to.deep.equal({ role: 'user', parts: [{ text: 'Correction 3' }] });
        expect(review.getCalls().map(call => call.args[1])).to.deep.equal(maximum === null ? [Infinity, Infinity, Infinity, Infinity] : [3, 2, 1, 0]);
        expect(budget.consumed).to.equal(5);
        expect(updates.at(-1)).to.have.property('finalMessage', finalMessage);
        expect(original.parts).to.deep.equal([{ text: 'Original task and constraints' }]);
        sinon.assert.notCalled(execute);
      });
    }
  }

  for (const streaming of [false, true]) {
    for (const finishReason of ['MAX_TOKENS', 'SAFETY']) {
      it(`rejects ${finishReason} before final review without an explicit strict-output flag (${streaming ? 'native' : 'buffered'})`, async () => {
        const execute = sinon.stub();
        const review = sinon.stub().resolves({ kind: 'final', message: { role: 'assistant', content: [{ type: 'text', text: 'Accepted partial' }] } });
        const native = response([{ text: 'Partial answer' }], 'partial', finishReason);
        const options = { contents: [], maxIterations: 1,
          toolExecutionContext: { userId: 'user' }, toolExecutor: { execute } as never,
          loggerService: { warn: sinon.stub() } as never, beforeFinalCandidate: review };
        const stream = streaming ? streamGoogleNativeToolLoop({ ...options, textContentItemId: 'text', request: async () => chunks([native]) })
          : streamGoogleBufferedToolLoop({ ...options, request: async () => native });
        const updates = [];
        let failure: unknown;

        try { for await (const update of stream) updates.push(update); } catch (error) { failure = error; }

        expect(failure).to.be.instanceOf(LLMResponseIncompleteError)
          .with.property('reason', finishReason === 'MAX_TOKENS' ? 'max_output_tokens' : 'google_safety');
        expect(updates).to.deep.equal([]);
        sinon.assert.notCalled(review);
        sinon.assert.notCalled(execute);
      });
    }

    it(`does not dispatch a truncated strict ${streaming ? 'native stream' : 'buffered turn'} or expose previews`, async () => {
      const execute = sinon.stub();
      const review = sinon.stub();
      const record = sinon.stub();
      const native = response([{ text: 'Private reasoning', thought: true }, { text: 'Truncated answer' },
      { functionCall: { id: 'truncated-call', name: 'read_source', args: { sourceRef: 'page' } } }], 'truncated', 'MAX_TOKENS');
      const options = { contents: [], maxIterations: 2, requireCompleteOutput: true,
        toolExecutionContext: { userId: 'user' }, toolExecutor: { execute } as never,
        toolInvocationService: { recordProviderToolInvocation: record } as never,
        loggerService: { warn: sinon.stub() } as never, beforeFinalCandidate: review };
      const stream = streaming ? streamGoogleNativeToolLoop({ ...options, textContentItemId: 'text', request: async () => chunks([native]) })
        : streamGoogleBufferedToolLoop({ ...options, request: async () => native });
      const updates = [];
      let failure: unknown;

      try { for await (const update of stream) updates.push(update); } catch (error) { failure = error; }

      expect(failure).to.be.instanceOf(LLMResponseIncompleteError).with.property('reason', 'max_output_tokens');
      expect(updates).to.deep.equal([]);
      sinon.assert.notCalled(execute);
      sinon.assert.notCalled(review);
      sinon.assert.notCalled(record);
    });

    it(`preserves strict terminal errors and blocked empty responses in ${streaming ? 'streaming' : 'buffered'} turns`, async () => {
      for (const [native, expected] of [
        [{}, { code: 'EGAIA_LLM_RESPONSE_INCOMPLETE', reason: 'google_response_missing_content' }],
        [{ candidates: [{ content: { role: 'model', parts: [{ text: 'No terminal reason' }] } }] },
        { code: 'EGAIA_LLM_RESPONSE_INCOMPLETE', reason: 'google_missing_finish_reason' }],
        [{ promptFeedback: { blockReason: 'SAFETY' } }, { code: 'provider_request_rejected' }],
        [response([], 'empty'), { code: 'EGAIA_LLM_RESPONSE_INCOMPLETE', reason: 'google_response_missing_content' }],
        [response([], 'empty-limit', 'MAX_TOKENS'), { code: 'EGAIA_LLM_RESPONSE_INCOMPLETE', reason: 'max_output_tokens' }],
        [response([{ text: 'Restricted partial' }], 'safety', 'SAFETY'), { code: 'EGAIA_LLM_RESPONSE_INCOMPLETE', reason: 'google_safety' }],
      ] as const) {
        const options = { contents: [], maxIterations: 1, requireCompleteOutput: true,
          toolExecutionContext: { userId: 'user' }, toolExecutor: { execute: sinon.stub() } as never,
          loggerService: { warn: sinon.stub() } as never };
        const stream = streaming ? streamGoogleNativeToolLoop({ ...options, textContentItemId: 'text',
          request: async () => chunks([native as GenerateContentResponse]) })
          : streamGoogleBufferedToolLoop({ ...options, request: sinon.stub().resolves(native) });
        const updates = [];
        let failure: unknown;

        try { for await (const update of stream) updates.push(update); } catch (error) { failure = error; }

        expect(failure).to.include(expected);
        expect(updates).to.deep.equal([]);
      }
    });

    it(`executes a valid strict STOP tool turn within the original ${streaming ? 'streaming' : 'buffered'} allowance`, async () => {
      const execute = sinon.stub().resolves({ value: 'Shown result' });
      const request = sinon.stub();

      request.onFirstCall().resolves(response([{ functionCall: { id: 'original-call', name: 'read_source', args: { value: 1 } } }]));
      request.onSecondCall().resolves(response([{ text: 'Complete answer' }]));

      const options = { contents: [], maxIterations: 2, requireCompleteOutput: true,
        toolExecutionContext: { userId: 'user' }, toolExecutor: { execute } as never, loggerService: { warn: sinon.stub() } as never };
      const stream = streaming ? streamGoogleNativeToolLoop({ ...options, textContentItemId: 'text',
        request: async context => chunks([await request(context)]) }) : streamGoogleBufferedToolLoop({ ...options, request });
      const updates = [];

      for await (const update of stream) updates.push(update);

      sinon.assert.calledOnce(execute);
      sinon.assert.calledTwice(request);
      expect(execute.firstCall.args[0]).to.include({ providerToolCallId: 'original-call', toolName: 'read_source' });
      expect(updates.filter(update => update.kind === 'completed')).to.have.length(1);
      expect(updates.some(update => update.kind === 'text_delta')).to.equal(false);
    });
  }

  it('holds strict multi-chunk previews until the last STOP and retains completed reasoning and answer', async () => {
    const updates = [];

    for await (const update of streamGoogleNativeToolLoop({ contents: [], maxIterations: 1, requireCompleteOutput: true,
      toolExecutionContext: { userId: 'user' }, toolExecutor: {} as never, loggerService: {} as never,
      textContentItemId: 'text', request: async () => chunks([
        { candidates: [{ content: { role: 'model', parts: [{ thought: true, text: 'Reasoning' }] } }] } as GenerateContentResponse,
        { candidates: [{ content: { role: 'model', parts: [{ text: 'Hello ' }] } }] } as GenerateContentResponse,
        response([{ text: 'world' }]),
      ]) })) updates.push(update);

    expect(updates.map(update => update.kind)).to.deep.equal(['reasoning_done', 'completed']);
    expect(updates.at(-1)).to.deep.equal({ kind: 'completed', content: { role: 'model', parts: [{ text: 'Hello world' }] } });
  });

  for (const streaming of [false, true]) {
    for (const maximum of [4, null]) {
      it(`continues a reviewed candidate inside the original ${streaming ? 'streaming' : 'buffered'} transcript with ${maximum === null ? 'unlimited' : 'restored'} budget`, async () => {
        const sharedBudget = new ToolRoundBudget(maximum, 2);
        const original = { role: 'user', parts: [{ text: 'Read evidence' }] };
        const contexts: unknown[] = [];
        const finalMessage = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Verified final answer' }] };
        const review = sinon.stub();

        review.onFirstCall().resolves({ kind: 'continue', instruction: 'Read another recorded source.' } satisfies LLMFinalCandidateDecision);
        review.onSecondCall().resolves({ kind: 'final', message: finalMessage } satisfies LLMFinalCandidateDecision);

        const execute = sinon.stub();
        const options = {
          contents: [original], maxIterations: 999, toolExecutionContext: { userId: 'user',
            executionSession: { toolRoundBudget: sharedBudget } as never },
          toolExecutor: { execute } as never, loggerService: { warn: sinon.stub() } as never,
          beforeFinalCandidate: review,
        };
        const request = sinon.stub<[readonly Content[]], Promise<GenerateContentResponse>>().callsFake(async context => {
          contexts.push(structuredClone(context));

          return response([{ text: contexts.length === 1 ? 'Discarded incomplete answer' : 'Final draft' }]);
        });
        const updates = [];
        const stream = streaming ? streamGoogleNativeToolLoop({ ...options, textContentItemId: 'gaia_text_1',
          request: async context => chunks([await request(context)]) }) : streamGoogleBufferedToolLoop({ ...options, request });

        for await (const update of stream) updates.push(update);

        expect(contexts).to.have.length(2);
        expect(contexts[1]).to.deep.equal([original, { role: 'model', parts: [{ text: 'Discarded incomplete answer' }] },
          { role: 'user', parts: [{ text: 'Read another recorded source.' }] }]);
        expect(review.getCalls().map(call => call.args[1])).to.deep.equal(maximum === null ? [Infinity, Infinity] : [2, 1]);
        expect(sharedBudget.consumed).to.equal(3);
        expect(sharedBudget.remaining).to.equal(maximum === null ? Infinity : 1);
        expect(updates.filter(update => update.kind === 'completed')).to.have.length(1);
        expect(updates.at(-1)).to.have.property('finalMessage', finalMessage);
        expect(updates.some(update => update.kind === 'text_delta')).to.equal(false);
        sinon.assert.notCalled(execute);
      });
    }
  }

  for (const streaming of [false, true]) {
    for (const consumed of [1, 2]) {
      it(`${streaming ? 'native' : 'buffered'}: honors the exact restored shared correction boundary at ${consumed}/2`, async () => {
        const budget = new ToolRoundBudget(2, consumed);
        const request = sinon.stub().resolves(response([{ text: 'Draft' }]));
        const review = sinon.stub().onFirstCall().resolves({ kind: 'continue', instruction: 'Read the missing evidence.' })
          .onSecondCall().resolves({ kind: 'final', message: { role: 'assistant', content: [{ type: 'text', text: 'Verified answer' }] } });
        const options = { contents: [], maxIterations: 999, toolExecutionContext: { userId: 'user',
            executionSession: { toolRoundBudget: budget } as never }, toolExecutor: { execute: sinon.stub() } as never,
          loggerService: { warn: sinon.stub() } as never, beforeFinalCandidate: review };
        const updates = [];
        let failure: unknown;

        try {
          const stream = streaming ? streamGoogleNativeToolLoop({ ...options, textContentItemId: 'text',
            request: async context => chunks([await request(context)]) }) : streamGoogleBufferedToolLoop({ ...options, request });

          for await (const update of stream) updates.push(update);
        } catch (error) { failure = error; }

        expect(review.getCalls().map(call => call.args[1])).to.deep.equal(consumed === 1 ? [1, 0] : [0]);
        expect(budget.consumed).to.equal(2);
        expect(request.callCount).to.equal(consumed === 1 ? 2 : 1);
        expect(updates.filter(update => update.kind === 'completed')).to.have.length(consumed === 1 ? 1 : 0);

        if (consumed === 1) expect(failure).to.be.undefined;
        else expect(failure).to.be.instanceOf(Error);
      });
    }
  }

  it('rejects continuation after the original iteration allowance and cancellation during review', async () => {
    for (const cancelled of [false, true]) {
      const abort = new AbortController();
      const request = sinon.stub().resolves(response([{ text: 'Draft' }]));
      const review = async (): Promise<LLMFinalCandidateDecision> => {
        if (cancelled) abort.abort();

        return { kind: 'continue', instruction: 'Try another source' };
      };
      const stream = streamGoogleBufferedToolLoop({ contents: [], maxIterations: 1,
        toolExecutionContext: { userId: 'user', abortSignal: abort.signal,
          executionSession: { toolRoundBudget: new ToolRoundBudget(1, 1) } as never },
        toolExecutor: { execute: sinon.stub() } as never, loggerService: { warn: sinon.stub() } as never,
        request, beforeFinalCandidate: review });
      let failure: unknown;

      try { for await (const _update of stream) { /* Drain. */ } } catch (error) { failure = error; }

      expect(failure).to.be.instanceOf(Error);
      sinon.assert.calledOnce(request);
    }
  });

  it('preserves native signatures, tool identities and media while removing a discarded completion', async () => {
    const signed = { text: 'Read first', thought: true, thoughtSignature: 'original-signature' };
    const image = { inlineData: { mimeType: 'image/png', data: 'fixture' } };
    const request = sinon.stub();

    request.onFirstCall().resolves(response([signed, image, { functionCall: { id: 'first-call', name: 'read_source', args: {} } }]));
    request.onSecondCall().resolves(response([{ text: 'Discarded incomplete answer' }]));
    request.onThirdCall().resolves(response([{ functionCall: { id: 'next-call', name: 'read_source', args: {} } }]));
    request.onCall(3).resolves(response([{ text: 'Final draft' }]));

    const execute = sinon.stub().resolves({ evidence: 'actual' });
    const review = sinon.stub();

    review.onFirstCall().resolves({ kind: 'continue', instruction: 'Read the target passage.' });
    review.onSecondCall().resolves({ kind: 'final', message: { role: 'assistant', content: [{ type: 'text', text: 'Verified final' }] } });

    const updates = [];

    for await (const update of streamGoogleBufferedToolLoop({ contents: [{ role: 'user', parts: [{ text: 'Original task' }] }], maxIterations: 4,
      toolExecutionContext: { userId: 'user' }, toolExecutor: { execute } as never, loggerService: { warn: sinon.stub() } as never,
      request, beforeFinalCandidate: review })) updates.push(update);

    expect(execute.getCalls().map(call => call.args[0].providerToolCallId)).to.deep.equal(['first-call', 'next-call']);
    expect(review.getCalls().map(call => call.args[1])).to.deep.equal([3, 1]);

    const terminal = updates.at(-1);

    if (!terminal || terminal.kind !== 'completed') expect.fail('Expected one completed result');

    expect(terminal.content.parts).to.deep.include(image);
    expect(JSON.stringify(terminal.content)).not.to.include('Discarded incomplete answer');
    expect(request.lastCall.args[0][1].parts[0]).to.deep.equal(signed);
  });

  for (const streaming of [false, true]) {
    it(`executes 120 tool rounds and permits the final answer in ${streaming ? 'streaming' : 'buffered'} mode`, async () => {
      let requests = 0;
      const execute = sinon.stub().resolves({ ok: true });
      const nextResponse = () => requests++ < 120
        ? response([{ functionCall: { id: `call-${requests}`, name: 'read', args: {} } }])
        : response([{ text: 'Finished' }]);
      const options = {
        contents: [{ role: 'user', parts: [{ text: 'Perform all checks' }] }],
        maxIterations: 120,
        toolExecutionContext: { userId: 'user' },
        toolExecutor: { execute } as never,
        loggerService: { warn: sinon.stub() } as never,
      };
      const updates = streaming
        ? streamGoogleNativeToolLoop({ ...options, textContentItemId: 'text', request: async () => chunks([nextResponse()]) })
        : streamGoogleBufferedToolLoop({ ...options, request: async () => nextResponse() });
      let completed = false;

      for await (const update of updates) completed ||= update.kind === 'completed';

      expect(completed).to.equal(true);
      expect(execute.callCount).to.equal(120);
      expect(requests).to.equal(121);
    });
  }

  it('uses prepared working context on every round without restoring the original history', async () => {
    const original = [{ role: 'user', parts: [{ text: 'Original history' }] }];
    const inputs: unknown[] = [];
    let rounds = 0;
    const request = sinon.stub().callsFake(async contents => {
      inputs.push(structuredClone(contents));

      return rounds++ === 0
        ? response([{ functionCall: { id: 'read', name: 'read', args: {} } }])
        : response([{ text: 'Finished' }]);
    });
    let preparations = 0;

    for await (const _update of streamGoogleBufferedToolLoop({
      contents: original,
      maxIterations: 1,
      toolExecutionContext: { userId: 'user' },
      toolExecutor: { execute: sinon.stub().resolves({ ok: true }) } as never,
      loggerService: { warn: sinon.stub() } as never,
      prepareContext: async contents => preparations++ === 0
        ? [{ role: 'user', parts: [{ text: 'Compacted history' }] }]
        : [...contents],
      request,
    })) { /* Consume the complete tool loop. */ }

    expect(preparations).to.equal(2);
    expect(JSON.stringify(inputs)).not.to.contain('Original history');
    expect(JSON.stringify(inputs[1])).to.contain('Compacted history');
    expect(original[0].parts[0].text).to.equal('Original history');
  });

  it("preserves signed provider parts and returns parallel success and failure together", async () => {
    const requests: unknown[] = [];
    const request = sinon.stub().callsFake(async (contents) => {
      requests.push(contents);

      if (requests.length === 1) {
        return response([
          { text: "checking", thought: true, thoughtSignature: "real-signature" },
          { functionCall: { id: "call-ok", name: "ok_tool", args: { value: 1 } } },
          { functionCall: { id: "call-fail", name: "fail_tool", args: { value: 2 } } },
        ], "response-1");
      }

      return response([{ text: "finished" }], "response-2");
    });
    const execute = sinon.stub();

    execute.withArgs(sinon.match.has("toolName", "ok_tool")).resolves({ ok: true });
    execute.withArgs(sinon.match.has("toolName", "fail_tool")).rejects(new ToolExecutionFailure(
      "invalid_tool_arguments",
      true,
      "not_executed",
      "The supplied tool arguments were invalid.",
    ));

    const updates = [];

    for await (const update of streamGoogleBufferedToolLoop({
      contents: [{ role: "user", parts: [{ text: "start" }] }],
      maxIterations: 3,
      toolExecutionContext: { userId: "user-1" },
      toolExecutor: { execute } as never,
      loggerService: { warn: sinon.stub() } as never,
      request,
    })) {
      updates.push(update);
    }

    expect(updates.at(-1)).to.deep.equal({
      kind: "completed",
      content: { role: "model", parts: [{ text: "finished" }] },
    });
    expect(execute.callCount).to.equal(2);
    expect(execute.getCalls().map(call => call.args[0].providerToolCallId)).to.deep.equal(["call-ok", "call-fail"]);

    const secondContents = requests[1] as Array<{ role: string; parts: Array<Record<string, unknown>> }>;

    expect(secondContents[1].parts[0]).to.deep.include({
      thoughtSignature: "real-signature",
    });
    expect(secondContents[2].parts.filter(part => "functionResponse" in part)).to.have.length(2);
    expect(secondContents[2].parts.at(-1)).to.deep.equal({
      text: TOOL_CORRECTION_INSTRUCTION,
    });
  });

  it("projects ordered text and reasoning deltas and completes once", async () => {
    const updates = [];

    for await (const update of streamGoogleNativeToolLoop({
      contents: [{ role: "user", parts: [{ text: "hello" }] }],
      maxIterations: 2,
      toolExecutionContext: { userId: "user-1" },
      toolExecutor: { execute: sinon.stub() } as never,
      loggerService: { warn: sinon.stub() } as never,
      textContentItemId: "gaia_text_1",
      request: async () => chunks([
        response([{ text: "thinking ", thought: true }]),
        response([{ text: "carefully", thought: true, thoughtSignature: "signature" }]),
        response([{ text: "Hello " }]),
        response([{ text: "world" }]),
      ]),
    })) {
      updates.push(update);
    }

    expect(updates.map(update => update.kind)).to.deep.equal([
      "reasoning_delta",
      "reasoning_delta",
      "text_delta",
      "text_delta",
      "reasoning_done",
      "completed",
    ]);
    expect(updates.at(-1)).to.deep.equal({
      kind: "completed",
      content: { role: "model", parts: [{ text: "Hello world" }] },
    });
  });
});

function response(parts: unknown[], responseId = "response", finishReason = 'STOP'): never {
  return {
    responseId,
    candidates: [{ content: { role: "model", parts }, finishReason }],
  } as never;
}

async function* chunks(values: GenerateContentResponse[]) {
  for (const value of values) yield value;
}
