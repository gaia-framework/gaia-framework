import assert from 'node:assert/strict';
import type { Responses } from 'openai/resources/responses/responses';
import { OrdinaryVoiceReceiptTurn } from './OrdinaryVoiceReceiptTurn.js';

const context = { runId: 'order', userId: 'owner', voiceTaskCoordination: true as const, conversation: { id: 'cart' },
  selectedFunctionNames: ['edit'], ordinaryVoiceReceiptFunctions: { edit: 'Saved total and modifiers' } };
const params = { runId: 'order', userId: 'owner', conversationId: 'cart', toolExecutionContext: context };
const schema = { type: 'object', properties: { quantity: { type: 'integer' } }, required: ['quantity'], additionalProperties: false };
const tool: Responses.FunctionTool = { type: 'function', name: 'edit', strict: false, parameters: schema };
const request = { model: 'model', input: 'order', tools: [tool] };
const args = { quantity: 2 };
const wire: Responses.ResponseFunctionToolCall = { type: 'function_call', name: 'edit', call_id: 'call', status: 'completed',
  arguments: JSON.stringify({ ...args, gaia_use_saved_receipt: true }) };
const done = { type: 'tool_invocation' as const, status: 'completed' as const, toolId: 'cart', functionName: 'edit', toolInvocationId: 'inv' };
const receipt = { readVoiceReceipt: () => ({ resourceId: 'cart', revision: 2, confirmation: '5 tacos, 1 without cheese.' }) };
const response = { status: 'completed', output: [wire] } as Responses.Response;

describe('OrdinaryVoiceReceiptTurn', () => {
  it('requires the exact original Run, user and conversation with no resumed work or constrained output', () => {
    for (const extra of [{ approvalResumeCheckpoint: {} }, { assistantContentPrefix: [{}] }, { outputFormat: 'json_object' },
      { outputSchema: {} }, { requireCompleteOutput: true }, { runId: 'other' }, { userId: 'other' }, { conversationId: 'other' }])
      assert.equal(OrdinaryVoiceReceiptTurn.forRequest({ ...params, ...extra }), undefined);
    for (const extra of [{ firstToolProposal: {} as never }, { voiceAnswerOnResume: {} as never },
      { executionSession: { toolRoundBudget: { consumed: 1 } } as never }, { ordinaryVoiceReceiptFunctions: undefined }])
      assert.equal(OrdinaryVoiceReceiptTurn.forRequest({ ...params, toolExecutionContext: { ...context, ...extra } }), undefined);
  });

  it('preserves colliding, strict, ambiguous and unsupported application schemas including real arguments of the same name', () => {
    const turn = OrdinaryVoiceReceiptTurn.forRequest(params)!;
    const realProperty = { ...schema, properties: { ...schema.properties, gaia_use_saved_receipt: { type: 'boolean' } } };
    for (const tools of [[{ ...tool, strict: true }], [tool, tool], [{ ...tool, name: 'unknown' }],
      ...[realProperty, { ...schema, additionalProperties: true }, { ...schema, anyOf: [{}] },
        { ...schema, required: 'invalid' }].map(parameters => [{ ...tool, parameters }])]) {
      const outgoing = { ...request, tools };
      assert.equal(turn.offer(outgoing), outgoing);
      assert.equal(turn.canonicalCall(wire), wire);
    }
  });

  it('requires the same completed call, fresh dispatched arguments and persisted invocation', () => {
    const turn = OrdinaryVoiceReceiptTurn.forRequest(params)!;
    assert.notEqual(turn.offer(request), request);
    const call = turn.canonicalCall(wire);
    assert.deepEqual(JSON.parse(call.arguments), args);
    turn.started(call, { ...done, status: 'started' });
    assert.equal(turn.savedAnswer(response, done, receipt), undefined);
    turn.observeExecution(call)?.({ quantity: 1 });
    assert.equal(turn.savedAnswer(response, done, receipt), undefined);
    turn.observeExecution(call)?.(args);
    assert.equal(turn.savedAnswer(response, done, receipt), receipt.readVoiceReceipt().confirmation);
    for (const output of [[], [wire, wire], [wire, { type: 'web_search_call' }], [{ ...wire, status: 'incomplete' }],
      [{ ...wire, call_id: 'other' }], [{ ...wire, arguments: '{}' }]])
      assert.equal(turn.savedAnswer({ ...response, output } as Responses.Response, done, receipt), undefined);
    assert.equal(turn.savedAnswer({ ...response, status: 'incomplete' }, done, receipt), undefined);
    assert.equal(turn.savedAnswer(response, { ...done, toolInvocationId: 'unrelated' }, receipt), undefined);
    assert.equal(turn.savedAnswer(response, { ...done, status: 'failed' }, receipt), undefined);
    assert.equal(turn.savedAnswer(response, done, { readVoiceReceipt: () => undefined }), undefined);
  });

  it('reads only the declared projection of the exact successful invocation', () => {
    const turn = OrdinaryVoiceReceiptTurn.forRequest({ ...params, toolExecutionContext: {
      ...context, ordinaryVoiceReceiptFunctions: { edit: { answer: 'Current conditions' } }
    } })!;
    turn.offer(request);
    const call = turn.canonicalCall(wire);
    turn.started(call, { ...done, status: 'started' });
    const projections = { ...receipt, readVoiceAnswer: () => 'Clear in Detroit.' };
    turn.observeExecution(call)?.({ quantity: 1 });
    assert.equal(turn.savedAnswer(response, done, projections), undefined);
    turn.observeExecution(call)?.(args);
    assert.equal(turn.savedAnswer(response, done, projections), 'Clear in Detroit.');
    assert.equal(turn.savedAnswer(response, done, receipt), undefined);
    assert.equal(turn.savedAnswer(response, { ...done, status: 'failed' }, projections), undefined);
    assert.equal(turn.savedAnswer({ ...response, output: [wire, wire] }, done, projections), undefined);
  });

  it('removes invalid presentation metadata without using it as a terminal decision', () => {
    for (const argumentsObject of [{ ...args, gaia_use_saved_receipt: false }, { ...args, gaia_use_saved_receipt: 'true' },
      { quantity: 'two', gaia_use_saved_receipt: true }, { quantity: 2, extra: 1, gaia_use_saved_receipt: true }]) {
      const turn = OrdinaryVoiceReceiptTurn.forRequest(params)!;
      turn.offer(request);
      const value = { ...wire, arguments: JSON.stringify(argumentsObject) };
      const clean = turn.canonicalCall(value);
      assert.equal(Object.hasOwn(JSON.parse(clean.arguments), 'gaia_use_saved_receipt'), false);
      turn.started(clean, { ...done, status: 'started' });
      assert.equal(turn.observeExecution(clean), undefined);
      assert.equal(turn.savedAnswer({ ...response, output: [value] }, done, receipt), undefined);
    }
  });

  it('keeps malformed decorated arguments invalid without exposing the presentation field', () => {
    const turn = OrdinaryVoiceReceiptTurn.forRequest(params)!;
    turn.offer(request);
    const bare = { ...wire, arguments: '{"quantity":' };
    assert.equal(turn.canonicalCall(bare), bare);
    const clean = turn.canonicalCall({ ...wire, arguments: '{"gaia_use_saved_receipt":true,"quantity":' });
    assert.throws(() => JSON.parse(clean.arguments), SyntaxError);
    assert.equal(clean.arguments.includes('gaia_use_saved_receipt'), false);
    assert.equal(turn.observeExecution(clean), undefined);
  });
});
