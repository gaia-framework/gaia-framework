import assert from 'node:assert/strict';
import sinon from 'sinon';
import { flushLatencyDiagnostics } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { voiceProposalHash } from '../../../../domain/models/voice/VoiceFirstToolProposal.js';
import type { LLMProvider, LLMResponseOptions } from '../../../../domain/ports/ai/llm/LLMProvider.js';
import type { FunctionToolSchema } from '../../../../domain/models/tools/schemas/FunctionToolSchema.js';
import type { StartRunInput } from '../../../../domain/services/runs/RunEngine.js';
import { decideFirstVoiceTool, voicePlanningContextHash } from './VoiceFirstToolDecision.js';
import type { RunApprovalCheckpoint } from '../../../../domain/models/runs/RunApproval.js';
import { resumedVoiceAnswer, voiceProposedFunctionCall } from '../../../../infrastructure/ai/llm/providers/openai/responses/VoiceProposedFunctionCall.js';

const speech = 'Look up Detroit.';
const context = {
  model: 'example/model', instructions: 'Answer the user.',
  tools: [{ name: 'lookup' }],
  trimmedMessageHistory: [{ id: 'message', role: 'user', content: [{ type: 'text', text: speech }] }]
} satisfies Parameters<typeof voicePlanningContextHash>[0];
const admission = {
  userId: 'owner', conversationId: 'conversation', triggerMessageId: 'message', runId: 'run',
  taskId: 'task', sessionId: 'session', contextRevision: 7
};
const schema: FunctionToolSchema = { name: 'lookup', description: 'Look up a city.', parameters: {
  type: 'object', required: ['city'], properties: { city: { type: 'string' } }, additionalProperties: false
} };
const tool = { action: 'tool', name: 'lookup', arguments: JSON.stringify({ city: 'Detroit' }), resultAnswersRequest: false };

function decide(result: unknown, history: StartRunInput['trimmedMessageHistory'] = context.trimmedMessageHistory,
  inspect?: (options: LLMResponseOptions) => void, receiptFunctions?: string[]) {
  const provider = {
    supportsStructuredOutput: () => true,
    async getResponse(options: LLMResponseOptions) {
      assert.deepEqual(options.tools, []);
      inspect?.(options);
      assert.equal(options.runId, undefined);
      assert.equal(options.outputSchema?.name, 'voice_first_action');

      return { role: 'assistant', content: [{ type: 'text', text: JSON.stringify(result) }] };
    }
  } satisfies Pick<LLMProvider, 'getResponse' | 'supportsStructuredOutput'>;
  return decideFirstVoiceTool(provider, { ...context, trimmedMessageHistory: history }, [schema], admission, speech, 'evidence',
    { signal: new AbortController().signal, receiptFunctions });
}

describe('Voice intent and first tool selection', () => {
  it('routes conflicting repetitions to review while preserving explicit self-corrections', async () => {
    const review = { action: 'review', name: null, arguments: null, resultAnswersRequest: false };
    const choice = await decide(review, undefined, options => {
      assert.match(options.instructions!, /cuts short a material value without a clear correction, select review/);
      assert.match(options.instructions!, /transcript can drop connecting words/);
      assert.match(options.instructions!, /clear self-correction within the same utterance use the final target/);
    });

    assert.equal(choice, undefined);
  });

  it('denies execution and avoids resource and answer readers during a shadow decision', async () => {
    const signal = new AbortController().signal;
    const readResources = sinon.stub().throws();
    const readAnswer = sinon.stub().throws();
    const getResponse = sinon.stub().resolves({ role: 'assistant', content: [
      { type: 'reasoning_text', text: 'Ignored' }, { type: 'text', text: JSON.stringify(tool) }
    ] });
    const options = { mode: 'shadow' as const, signal, readResources, readAnswer, receiptFunctions: ['lookup'] };
    const select = (safe: boolean, history: StartRunInput['trimmedMessageHistory'] = context.trimmedMessageHistory) =>
      decideFirstVoiceTool({ getResponse, supportsToolFreeCompletion: () => safe }, { ...context, trimmedMessageHistory: history },
        [schema], admission, speech, 'sample', options);

    assert.equal(await select(false), undefined);
    assert.equal(await select(true, [{ role: 'user', content: [{ type: 'image', mediaId: 'media' }] }]), undefined);
    const invocation = { type: 'tool_invocation' as const, toolInvocationId: 'inv', toolId: 'weather',
      functionName: 'lookup', status: 'completed' as const, displayResult: { value: 'Clear.' } };
    assert.equal(await select(true, [{ role: 'assistant', content: [invocation] }, ...context.trimmedMessageHistory]), undefined);
    sinon.assert.notCalled(getResponse);
    const prediction = await select(true);
    assert.equal(prediction?.firstToolProposal?.name, 'lookup');
    sinon.assert.calledOnce(getResponse);
    const request: LLMResponseOptions = getResponse.firstCall.args[0];
    assert.deepEqual(request.tools, []);
    assert.deepEqual(request.toolExecutionContext?.selectedFunctionNames, []);
    assert.equal(request.toolExecutionContext?.abortSignal, signal);
    assert.equal(request.toolExecutionContext?.runId, undefined);
    assert.equal(request.runId, undefined);
    getResponse.resolves({ role: 'assistant', content: [invocation, { type: 'text', text: JSON.stringify(tool) }] });
    assert.equal(await select(true), undefined);
    sinon.assert.notCalled(readResources);
    sinon.assert.notCalled(readAnswer);
  });

  it('keeps decision and argument checks when a structured provider prefers ordinary JSON', async () => {
    let result: unknown = tool;
    const provider = {
      supportsStructuredOutput: () => true,
      prefersVoiceDecisionJsonObject: (model: string) => model === context.model,
      async getResponse(options: LLMResponseOptions) {
        assert.equal(options.outputFormat, 'json_object');
        assert.equal(options.outputSchema, undefined);
        assert.equal(options.requireCompleteOutput, true);
        assert.match(options.instructions!, /resultAnswersRequest/);
        assert.deepEqual(options.tools, []);

        return { role: 'assistant' as const, content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
      }
    };
    const select = () => decideFirstVoiceTool(provider, context, [schema], admission, speech, 'evidence', {
      signal: new AbortController().signal,
    });

    assert.equal((await select())?.firstToolProposal?.name, 'lookup');
    for (result of [{ ...tool, consent: true }, { ...tool, arguments: '{}' }, { ...tool, name: 'unknown' }]) {
      assert.equal(await select(), undefined);
    }
  });

  it('describes available answers without granting permission to use an unsupported receipt', async () => {
    const answerCoverage = { lookup: { answer: 'Current conditions and temperature.' } };
    const provider = {
      async getResponse(options: LLMResponseOptions) {
        const message = options.messages[0].content[0];
        assert(message.type === 'text');
        const data = JSON.parse(message.text.slice(message.text.indexOf('\n') + 1));
        assert.deepEqual(data.answerCoverage, answerCoverage);
        const json = JSON.stringify({ ...tool, resultAnswersRequest: true });

        return { role: 'assistant' as const, content: [{ type: 'text' as const, text: json }] };
      }
    };

    const choice = await decideFirstVoiceTool(provider, context, [schema], admission, speech, 'review', {
      signal: new AbortController().signal, answerCoverage, receiptFunctions: []
    });
    assert.equal(choice?.firstToolProposal?.name, 'lookup');
    assert.equal(choice.firstToolProposal.receiptAnswersRequest, undefined);
  });

  it('uses the saved result only when both the tool and the request permit it', async () => {
    const simple = { ...tool, resultAnswersRequest: true };
    const direct = await decide(simple, undefined, undefined, ['lookup']);
    const furtherWork = await decide(tool, undefined, undefined, ['lookup']);
    const unsupported = await decide(simple);

    assert.equal(direct?.firstToolProposal?.receiptAnswersRequest, true);
    for (const result of [furtherWork, unsupported]) {
      assert.equal(result?.firstToolProposal?.name, 'lookup');
      assert.equal(result.firstToolProposal.receiptAnswersRequest, undefined);
    }
  });

  it('provides the same required fields for JSON-only and schema-constrained selectors', async () => {
    const dialogue = [
      { role: 'user', text: 'Look up Detroit.' },
      { role: 'assistant', text: 'Sure, checking now.' },
      { role: 'user', text: 'Tell me the temperature in Fahrenheit.' }
    ] as const;

    for (const exchange of [undefined, dialogue]) {
      const input = exchange ? exchange[0].text + '\n' + exchange[2].text : speech;
      let nativeSchema: unknown;

      for (const structured of [true, false]) {
        const response = exchange ? { ...tool, requestSource: 'across_acknowledgment' } : tool;
        const provider = {
          supportsStructuredOutput: () => structured,
          async getResponse(request: LLMResponseOptions) {
            const instructions = request.instructions ?? '';
            assert.equal(instructions.includes('Return requestSource'), !!exchange);
            if (structured) {
              nativeSchema = request.outputSchema?.schema;
              assert.ok(nativeSchema);
            } else {
              assert.equal(request.outputSchema, undefined);
              const promptedSchema = JSON.parse(instructions.split('\n').at(-1)!);
              assert.equal(promptedSchema.required.includes('requestSource'), !!exchange);
              assert.deepEqual(promptedSchema, nativeSchema);
            }

            return { role: 'assistant' as const, content: [{ type: 'text' as const, text: JSON.stringify(response) }] };
          }
        };
        const result = await decideFirstVoiceTool(provider, context, [schema], admission, input, 'review',
          { signal: new AbortController().signal, dialogue: exchange });

        assert.equal(result?.firstToolProposal?.name, 'lookup');
      }
    }
  });

  it('reports only fixed fallback reasons when a dialogue decision is unusable', async () => {
    const dialogue = [{ role: 'user', text: speech }, { role: 'assistant', text: 'Sure.' },
      { role: 'user', text: 'Tell me the temperature.' }] as const;
    const onFallback = sinon.spy();
    const valid = { ...tool, requestSource: 'across_acknowledgment' };

    for (const response of [tool, { ...valid, requestSource: 'needs_context' }, { ...valid, arguments: 'Detroit' }]) {
      const provider = { async getResponse() {
        return { role: 'assistant' as const, content: [{ type: 'text' as const, text: JSON.stringify(response) }] };
      } };
      const result = await decideFirstVoiceTool(provider, context, [schema], admission, speech, 'review',
        { signal: new AbortController().signal, dialogue, onFallback });

      assert.equal(result, undefined);
    }

    assert.deepEqual(onFallback.args, [['invalid_request_source'], ['review'], ['invalid_arguments']]);
  });

  it('passes intervening speech in order and returns ambiguous plans to ordinary review', async () => {
    const dialogue = [{ role: 'user', text: 'Look up Detroit.' }, { role: 'assistant', text: 'Today?' },
      { role: 'user', text: 'Tomorrow.' }] as const;
    const provider = { async getResponse(request: LLMResponseOptions) {
      const item = request.messages[0].content[0];
      assert(item.type === 'text');
      const input = JSON.parse(item.text.slice(item.text.indexOf('\n') + 1));
      assert.deepEqual(input.dialogue, dialogue);
      assert.equal(input.currentInput, 'Look up Detroit.\nTomorrow.');

      return { role: 'assistant' as const, content: [{ type: 'text' as const, text: JSON.stringify({
        action: 'plan', name: null, arguments: null, resultAnswersRequest: false, requestSource: 'across_acknowledgment'
      }) }] };
    } };
    const decision = await decideFirstVoiceTool(provider, context, [schema], admission, 'Look up Detroit.\nTomorrow.',
      'review', { signal: new AbortController().signal, dialogue });
    assert.equal(decision, undefined);
  });

  it('requires the joint decision to confirm an acknowledgment before proposing a tool across a reply', async () => {
    const dialogue = [{ role: 'user', text: 'Look up Monroe.' }, { role: 'assistant', text: 'Let me check.' },
      { role: 'user', text: 'Actually, use Detroit instead.' }] as const;
    const options = { signal: new AbortController().signal, dialogue };
    const select = (output: typeof tool & { requestSource?: string }) =>
      decideFirstVoiceTool({ async getResponse() {
        return { role: 'assistant' as const, content: [{ type: 'text' as const, text: JSON.stringify(output) }] };
      } }, context, [schema], admission, 'Look up Monroe.\nActually, use Detroit instead.', 'review', options);

    assert.equal(await select(tool), undefined);
    assert.equal(await select({ ...tool, requestSource: 'needs_context' }), undefined);
    assert.equal((await select({ ...tool, requestSource: 'across_acknowledgment' }))?.firstToolProposal?.arguments, tool.arguments);
  });

  it('accepts a self-contained last request after a completed conversation and keeps the full evidence', async () => {
    const dialogue = [{ role: 'user', text: 'Tell me a joke.' }, { role: 'assistant', text: 'A math joke.' },
      { role: 'user', text: speech }] as const;
    const input = dialogue.filter(part => part.role === 'user').map(part => part.text).join('\n');
    const provider = { async getResponse() {
      return { role: 'assistant' as const, content: [{ type: 'text' as const, text: JSON.stringify({
        ...tool, resultAnswersRequest: true, requestSource: 'independent_last_turn'
      }) }] };
    } };
    const result = await decideFirstVoiceTool(provider, context, [schema], admission, input, 'review',
      { signal: new AbortController().signal, dialogue, receiptFunctions: ['lookup'] });

    assert.equal(result?.requestGoal, speech);
    assert.equal(result?.firstToolProposal?.sourceHash, voiceProposalHash(input));
    assert.equal(result?.firstToolProposal?.receiptAnswersRequest, true);
  });

  it('shows provider-native choices to the selector and reserves their execution for the Run', async () => {
    const native = { name: 'web_search_preview', description: 'Search the web.' };
    const options = { signal: new AbortController().signal, providerTools: [native] };
    let action = { action: 'plan', name: null, arguments: null, resultAnswersRequest: false } as Record<string, unknown>;
    const provider = { async getResponse(request: LLMResponseOptions) {
      const item = request.messages[0].content[0];
      assert(item.type === 'text' && item.text.includes(JSON.stringify(native)));
      return { content: [{ type: 'text' as const, text: JSON.stringify(action) }], role: 'assistant' as const };
    } };
    const plan = () => decideFirstVoiceTool(provider, context, [schema], admission, speech, 'review', options);
    assert.equal((await plan())?.action, 'new');
    action = { ...tool, name: native.name };
    assert.equal(await plan(), undefined);
  });

  it('passes the entire authorized catalog, including large schemas, to one decision', async () => {
    let reads = 0;
    let requests = 0;
    const provider = {
      async getResponse(options: LLMResponseOptions) {
        const item = options.messages[0].content[0];
        assert(item.type === 'text');
        const data = JSON.parse(item.text.slice(item.text.indexOf('\n') + 1));
        assert.deepEqual(data.functions, schemas);
        assert(Buffer.byteLength(item.text) > 24000);
        requests++;

        return { role: 'assistant' as const, content: [{ type: 'text' as const, text: JSON.stringify(tool) }] };
      }
    };
    const schemas = Array.from({ length: 188 }, (_, index) => index === 187 ? schema : { ...schema, name: 'lookup_' + index });
    const select = (size: number) => decideFirstVoiceTool(provider, context, schemas.slice(0, size), admission, speech,
      'evidence', {
        signal: new AbortController().signal,
        readResources: () => {
          reads++;
          return [];
        }
      });

    assert.equal(await select(0), undefined);
    assert.deepEqual([reads, requests], [0, 0]);
    assert.equal((await select(188))?.firstToolProposal?.name, 'lookup');
    assert.deepEqual([reads, requests], [1, 1]);
  });

  it('requires a current snapshot before omitting a historical receipt from the model input', async () => {
    const receipt = { resourceId: 'cart', revision: 2, confirmation: 'Two tacos.' };
    const invocation = { type: 'tool_invocation' as const, toolInvocationId: 'inv', toolId: 'cart',
      functionName: 'lookup', status: 'completed' as const, displayResult: { value: receipt } };
    const history = [{ role: 'assistant' as const, content: [invocation] }, ...context.trimmedMessageHistory];
    const provider = { getResponse: async () => assert.fail('A stale snapshot must use ordinary review') };

    const result = await decideFirstVoiceTool(provider, { ...context, trimmedMessageHistory: history }, [schema],
      admission, speech, 'evidence', { signal: new AbortController().signal, receiptFunctions: ['lookup'],
        readResources: () => [{ ...receipt, revision: 1 }] });
    assert.equal(result, undefined);
  });

  it('binds a valid proposal to its canonical input, Run, and authorized function', async () => {
    const decision = await decide(tool);
    assert.equal(decision?.action, 'new');
    const proposal = decision?.firstToolProposal;
    assert(proposal);
    assert.equal(proposal.contextHash, voicePlanningContextHash(context));
    assert.deepEqual(JSON.parse(proposal.arguments), { city: 'Detroit' });
    const execution = { firstToolProposal: proposal, userId: 'owner', runId: 'run', voiceTaskCoordination: true as const,
      selectedFunctionNames: ['lookup'] };
    assert.equal(voiceProposedFunctionCall(execution, false)?.call_id, 'call_run');
    assert.equal(voiceProposedFunctionCall(execution, true), undefined);
    assert.equal(voiceProposedFunctionCall({ ...execution, runId: 'other' }, false), undefined);
    assert.equal(voiceProposedFunctionCall({ ...execution, selectedFunctionNames: [] }, false), undefined);
    assert.equal(voiceProposedFunctionCall({ ...execution, voiceTaskCoordination: undefined }, false), undefined);
  });

  it('can speak only the approved and consumed original call on resume', async () => {
    const result = await decide(tool);
    const proposal = { ...result!.firstToolProposal!, receiptAnswersRequest: true as const };
    const ctx = { userId: 'owner', runId: 'run', voiceAnswerOnResume: proposal, voiceTaskCoordination: true as const,
      selectedFunctionNames: ['lookup'] };
    const call = { toolName: 'lookup', providerCallId: 'call_run', approvalRequired: true,
      approvalStatus: 'approved' as const, executionStatus: 'succeeded' as const, toolArguments: { city: 'Detroit' }, toolArgumentsHash: 'hash' };
    const checkpoint = { id: 'checkpoint', runId: 'run', baseSnapshotRunId: 'run', baseMessageCount: 0, continuationDelta: [],
      createdAt: new Date(), updatedAt: new Date(), approvalRequestId: 'permission', status: 'consumed',
      provider: 'openai_responses', toolCalls: [call] } satisfies RunApprovalCheckpoint;
    const update = { type: 'tool_invocation' as const, toolInvocationId: 'i', toolId: 'weather',
      functionName: 'lookup', status: 'completed' as const };
    const service = { readVoiceAnswer: () => 'Clear.' };
    assert.equal(resumedVoiceAnswer(ctx, checkpoint, [update], service), 'Clear.');
    assert.equal(resumedVoiceAnswer(ctx, { ...checkpoint, status: 'executing', durableExecution: true }, [update], service), 'Clear.');
    assert.equal(resumedVoiceAnswer(ctx, { ...checkpoint, status: 'executing' }, [update], service), undefined);
    assert.equal(voiceProposedFunctionCall(ctx, false), undefined);
    for (const changes of [{ approvalStatus: 'rejected' as const }, { executionStatus: 'failed' as const },
      { toolArguments: { city: 'Monroe' } }, { providerCallId: 'other' }])
      assert.equal(resumedVoiceAnswer(ctx, { ...checkpoint, toolCalls: [{ ...call, ...changes }] }, [update], service), undefined);
    assert.equal(resumedVoiceAnswer(ctx, { ...checkpoint, toolCalls: [call, call] }, [update], service), undefined);
    assert.equal(resumedVoiceAnswer({ ...ctx, selectedFunctionNames: [] }, checkpoint, [update], service), undefined);
  });

  it('uses the corrected single-call receipt only after its independently planned call has been approved and saved', () => {
    const args = { city: 'Monroe' };
    const voiceAnswerOnResume = { runId: 'replacement', name: 'lookup', schemaHash: 'schema',
      sourceHash: 'corrected-request', argumentsHash: voiceProposalHash(args) };
    const ctx = { userId: 'owner', runId: 'replacement', voiceAnswerOnResume,
      selectedFunctionNames: ['lookup'], voiceTaskCoordination: true as const };
    const call = { providerCallId: 'provider-generated', toolName: 'lookup', toolArguments: args, toolArgumentsHash: 'hash',
      approvalRequired: true, approvalStatus: 'approved' as const, executionStatus: 'succeeded' as const };
    const checkpoint = { id: 'new-checkpoint', runId: 'replacement', baseSnapshotRunId: 'replacement',
      baseMessageCount: 0, continuationDelta: [], createdAt: new Date(), updatedAt: new Date(), approvalRequestId: 'new-offer',
      durableExecution: true, consumedRounds: 1, status: 'executing', provider: 'openai_responses', toolCalls: [call] } satisfies RunApprovalCheckpoint;
    const update = { type: 'tool_invocation' as const, status: 'completed' as const, functionName: 'lookup',
      toolId: 'weather', toolInvocationId: 'persisted' };
    const service = { readVoiceAnswer: () => 'Clear.' };
    assert.equal(voiceProposedFunctionCall(ctx, false), undefined);
    assert.equal(resumedVoiceAnswer(ctx, checkpoint, [update], service), 'Clear.');
    for (const changed of [{ runId: 'replaced' }, { baseSnapshotRunId: 'replaced' }, { approvalRequestId: null },
      { consumedRounds: 2 }, { toolCalls: [call, call] }, { durableExecution: false }, { status: 'waiting' as const }])
      assert.equal(resumedVoiceAnswer(ctx, { ...checkpoint, ...changed }, [update], service), undefined);
    for (const changed of [{ toolArguments: { city: 'Detroit' } }, { toolName: 'other' }, { approvalRequired: false },
      { approvalStatus: 'rejected' as const }, { executionStatus: 'failed' as const }])
      assert.equal(resumedVoiceAnswer(ctx, { ...checkpoint, toolCalls: [{ ...call, ...changed }] }, [update], service), undefined);
    assert.equal(resumedVoiceAnswer(ctx, checkpoint, [{ ...update, status: 'failed' }], service), undefined);
    assert.equal(resumedVoiceAnswer(ctx, checkpoint, [update], {}), undefined);

    const logger = { debug: sinon.spy(), isDebugEnabled: () => true };
    const differentCall = { ...call, toolArguments: { city: 'Detroit' } };
    assert.equal(resumedVoiceAnswer(ctx, { ...checkpoint, toolCalls: [differentCall] }, [update], service, logger), undefined);
    assert.equal(resumedVoiceAnswer(ctx, checkpoint, [update], service, logger), 'Clear.');
    flushLatencyDiagnostics();
    const records = logger.debug.getCalls().map(event => event.args[1]);
    assert.deepEqual(records.map(record => record.reason), ['approved_arguments_mismatch', 'used_saved_answer']);
    assert(records.every(record => record.stage === 'voice.corrected_result.resume' && record.runId === ctx.runId));
    assert.doesNotMatch(JSON.stringify(records), /Detroit|Monroe|Clear\.|city|sourceHash|argumentsHash/);
  });

  it('keeps an earlier identical request and sends the canonical trigger only once', async () => {
    const prior = { ...context.trimmedMessageHistory[0], id: 'earlier' };
    await decide(tool, [prior, ...context.trimmedMessageHistory], options => {
      const prompt = options.messages[0].content[0];
      assert(prompt.type === 'text');
      const payload = JSON.parse(prompt.text.slice(prompt.text.indexOf('\n') + 1));
      assert.equal(payload.currentInput, speech);
      assert.deepEqual(payload.history, [{ role: 'user', text: speech }]);
    });
  });

  it('returns unresolved, malformed, unavailable, and schema-invalid selections to ordinary review', async () => {
    for (const result of [{ action: 'review' }, { action: 'approve' }, { ...tool, name: 'delete' },
      { ...tool, resultAnswersRequest: undefined }, { ...tool, resultAnswersRequest: 'true' },
      { ...tool, arguments: '{}' }, { ...tool, arguments: 'malformed' }, { ...tool, arguments: '[1]' },
      { ...tool, arguments: '{"city":3}' }, { ...tool, arguments: '{"city":"Detroit","admin":true}' }]) {
      assert.equal(await decide(result), undefined);
    }
  });

  it('admits ordinary planning and distinguishes conversation without executing tools', async () => {
    assert.equal(await decide({ action: 'conversation' }), undefined);
    const planning = await decide({ action: 'plan', name: null, arguments: null, resultAnswersRequest: false });
    assert.equal(planning?.action, 'new');
    assert.equal(planning?.firstToolProposal, undefined);
  });

  it('ignores only same-session spoken acknowledgements issued after the trigger', () => {
    const voice = { sessionId: 'session', kind: 'spoken' as const };
    const trigger = { ...context.trimmedMessageHistory[0], sequence: 4, voice };
    const reply = { ...trigger, id: 'ack', role: 'assistant' as const, sequence: 5 };
    const hash = (messages: StartRunInput['trimmedMessageHistory']) =>
      voicePlanningContextHash({ ...context, trimmedMessageHistory: messages });
    assert.equal(hash([reply, trigger]), hash([trigger]));
    for (const other of [{ ...reply, role: 'user' as const }, { ...reply, sequence: 3 },
      { ...reply, voice: { ...voice, kind: 'task_result' as const } }, { ...reply, voice: undefined }]) {
      assert.notEqual(hash([other, trigger]), hash([trigger]));
    }
  });

  it('invalidates a change in message, instructions, tool selection or model', () => {
    for (const change of [{ model: 'other/model' }, { instructions: 'Other instructions' }, { tools: [] },
      { trimmedMessageHistory: [] }]) {
      assert.notEqual(voicePlanningContextHash({ ...context, ...change }), voicePlanningContextHash(context));
    }
  });
});
