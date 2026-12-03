import type Anthropic from "@anthropic-ai/sdk";
import { expect } from "chai";
import sinon from "sinon";
import { createToolExecutionContext } from "../../../../../domain/services/tools/ToolExecutionContextPolicy.js";
import type { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { DefaultToolExecutor } from "../../../tools/executors/DefaultToolExecutor.js";
import {
  TOOL_CORRECTION_INSTRUCTION,
  ToolExecutionFailure,
} from "../../../tools/executors/ToolExecutionFailure.js";
import {
  runAnthropicToolLoop,
  streamAnthropicNativeToolLoop,
  streamAnthropicToolLoop,
} from "./AnthropicToolLoop.js";
import type { ToolInvocationService } from "../../../../../domain/services/tools/ToolInvocationService.js";
import type { AnthropicMessageStream } from "./AnthropicMessageStream.js";
import type { LLMFinalCandidateDecision } from "../../../../../domain/ports/ai/llm/LLMProvider.js";

import { ToolRoundBudget } from '../../../../../domain/services/runs/ToolRoundBudget.js';
import { AnthropicApprovalCoordinator } from './AnthropicApprovalCoordinator.js';

describe("AnthropicToolLoop", () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  for (const streaming of [false, true]) {
    it(`keeps replaced prepared history instead of resurrecting or retiring it (${streaming ? 'native' : 'buffered'})`, async () => {
      const contexts: Anthropic.Messages.MessageParam[][] = [];
      let preparations = 0;
      const request = sandbox.stub().callsFake(items => {
        contexts.push(structuredClone(items));

        return message('end_turn', [{ type: 'text', text: `Draft ${contexts.length}`, citations: null }]);
      });
      const review = sandbox.stub().callsFake(async () => review.callCount < 4
        ? { kind: 'continue', instruction: `Correction ${review.callCount}` }
        : { kind: 'final', message: { role: 'assistant', content: [{ type: 'text', text: 'Final' }] } });
      const options = { messages: [{ role: 'user' as const, content: 'Original user history' }], maxIterations: 3,
        toolExecutionContext: createToolExecutionContext({ userId: 'user' }),
        toolExecutor: sandbox.createStubInstance(DefaultToolExecutor), provider: 'anthropic' as const, loggerService: logger(), beforeFinalCandidate: review,
        prepareContext: async (items: readonly Anthropic.Messages.MessageParam[]) => preparations++ === 2
          ? [{ role: 'user' as const, content: 'Prepared replacement' }, ...structuredClone(items.slice(1))] : [...items] };
      const stream = streaming ? streamAnthropicNativeToolLoop({ ...options, textContentItemId: 'text', request: items => messageStream(request(items)) })
        : streamAnthropicToolLoop({ ...options, request });

      for await (const _update of stream) { /* Drain the original allowance. */ }

      expect(contexts.map(items => items.length)).to.deep.equal([1, 3, 3, 5]);
      expect(JSON.stringify(contexts[3])).to.include('Prepared replacement').and.include('Draft 2').and.include('Draft 3');
      expect(JSON.stringify(contexts[3])).not.to.include('Original user history').and.not.to.include('Draft 1');
    });

    it(`retires the old pair at an admitted signed tool turn and preserves its approval input (${streaming ? 'native' : 'buffered'})`, async () => {
      const contexts: Anthropic.Messages.MessageParam[][] = [];
      const signed = { type: 'thinking' as const, thinking: 'Actual tool reasoning', signature: 'signed-tool' };
      const request = sandbox.stub().callsFake(items => {
        contexts.push(structuredClone(items));

        return contexts.length === 3 ? message('tool_use', [signed, toolUse('real-call', 'read_source')])
          : message('end_turn', [{ type: 'text', text: `Draft ${contexts.length}`, citations: null }]);
      });
      const review = sandbox.stub().callsFake(async () => review.callCount < 5
        ? { kind: 'continue', instruction: `Correction ${review.callCount}` }
        : { kind: 'final', message: { role: 'assistant', content: [{ type: 'text', text: 'Verified final' }] } });
      const toolExecutor = sandbox.createStubInstance(DefaultToolExecutor);

      toolExecutor.execute.resolves({ actual: 'tool result' });

      const approval = sandbox.createStubInstance(AnthropicApprovalCoordinator);
      let approvalHistory: unknown;

      approval.evaluate.callsFake(async input => {
        approvalHistory = structuredClone(input.messages);

        return null;
      });

      const options = { messages: [{ role: 'user' as const, content: 'Original task' }], maxIterations: 5,
        toolExecutionContext: createToolExecutionContext({ userId: 'user', runId: 'run' }), toolExecutor,
        provider: 'anthropic' as const, loggerService: logger(), beforeFinalCandidate: review, approvalCoordinator: approval };
      const stream = streaming ? streamAnthropicNativeToolLoop({ ...options, textContentItemId: 'text', request: items => messageStream(request(items)) })
        : streamAnthropicToolLoop({ ...options, request });

      for await (const _update of stream) { /* Drain tool and correction turns. */ }

      expect(JSON.stringify(contexts[5])).to.include('Draft 5').and.include('real-call').and.include('signed-tool').and.include('tool result');
      expect(JSON.stringify(contexts[5])).not.to.include('Draft 1').and.not.to.include('Draft 2').and.not.to.include('Draft 4');
      expect(JSON.stringify(approvalHistory)).to.include('Original task').and.include('real-call').and.include('signed-tool');
      expect(JSON.stringify(approvalHistory)).not.to.include('Draft 2').and.not.to.include('Correction 2');
      expect(review.getCalls().map(call => call.args[1])).to.deep.equal([5, 4, 2, 1, 0]);
      sinon.assert.calledOnce(toolExecutor.execute);
      sinon.assert.calledOnce(approval.evaluate);
    });

    for (const maximum of [1, 2]) {
      it(`retires a rejected pair only after tool admission and before approval pause (${streaming ? 'native' : 'buffered'}, ${maximum})`, async () => {
        const budget = new ToolRoundBudget(maximum);
        const original = { role: 'user' as const, content: 'Original task' };
        const signed = { type: 'thinking' as const, thinking: 'Pending real calls', signature: 'pending-signature' };
        const native = message('tool_use', [signed, toolUse('pending-a', 'first'), toolUse('pending-b', 'second')]);
        const request = sandbox.stub().onCall(0).returns(message('end_turn', [{ type: 'text', text: 'Rejected draft', citations: null }]))
          .onCall(1).returns(native);
        const approval = sandbox.createStubInstance(AnthropicApprovalCoordinator);
        const event = { type: 'approval.required', approvalRequestId: 'approval', checkpointId: 'checkpoint', summary: 'Approve actual calls',
          gatedToolCalls: [{ providerCallId: 'pending-a', toolName: 'first', summary: 'First' }, { providerCallId: 'pending-b', toolName: 'second', summary: 'Second' }] };

        approval.evaluate.resolves({ event, toolInvocations: [] });

        const toolExecutor = sandbox.createStubInstance(DefaultToolExecutor);
        const options = { messages: [original], maxIterations: 999,
          toolExecutionContext: createToolExecutionContext({ userId: 'user', runId: 'run', executionSession: { toolRoundBudget: budget } as never }),
          toolExecutor, provider: 'anthropic' as const, loggerService: logger(), approvalCoordinator: approval,
          beforeFinalCandidate: async () => ({ kind: 'continue' as const, instruction: 'Private correction' }) };
        const stream = streaming ? streamAnthropicNativeToolLoop({ ...options, textContentItemId: 'text', request: items => messageStream(request(items)) })
          : streamAnthropicToolLoop({ ...options, request });
        const updates = [];
        let failure: unknown;

        try { for await (const update of stream) updates.push(update); } catch (error) { failure = error; }

        expect(budget.consumed).to.equal(maximum);
        sinon.assert.notCalled(toolExecutor.execute);

        if (maximum === 1) {
          expect(failure).to.be.instanceOf(Error);
          sinon.assert.notCalled(approval.evaluate);
        } else {
          expect(failure).to.be.undefined;

          const evaluated = approval.evaluate.firstCall.args[0];

          expect(evaluated.messages).to.deep.equal([original, evaluated.assistantMessage]);
          expect(evaluated.assistantMessage.content).to.deep.equal(native.content);
          expect(evaluated.calls.map(call => call.id)).to.deep.equal(['pending-a', 'pending-b']);
          expect(updates.at(-1)).to.deep.equal({ kind: 'approval_required', event });
        }
      });
    }
  }

  for (const streaming of [false, true]) {
    for (const maximum of [5, null]) {
      it(`retires only superseded rejected pairs in ${streaming ? 'native' : 'buffered'} correction history (${maximum})`, async () => {
        const budget = new ToolRoundBudget(maximum, 2);
        const original = { role: 'user' as const, content: 'Original task and constraints' };
        const contexts: Anthropic.Messages.MessageParam[][] = [];
        const request = sandbox.stub().callsFake(context => {
          contexts.push(structuredClone(context));

          const index = contexts.length;

          return message('end_turn', [{ type: 'thinking', thinking: `Reasoning ${index}`, signature: `signature-${index}` },
          { type: 'text', text: `Draft ${index}`, citations: null }]);
        });
        const finalMessage = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Verified final' }] };
        const review = sandbox.stub().callsFake(async () => review.callCount < 4
          ? { kind: 'continue', instruction: `Correction ${review.callCount}` } : { kind: 'final', message: finalMessage });
        const options = { messages: [original], maxIterations: 999,
          toolExecutionContext: createToolExecutionContext({ userId: 'user', executionSession: { toolRoundBudget: budget } as never }),
          toolExecutor: sandbox.createStubInstance(DefaultToolExecutor), provider: 'anthropic' as const,
          loggerService: logger(), beforeFinalCandidate: review };
        const updates = [];
        const stream = streaming ? streamAnthropicNativeToolLoop({ ...options, textContentItemId: 'text',
          request: context => messageStream(request(context)) }) : streamAnthropicToolLoop({ ...options, request });

        for await (const update of stream) updates.push(update);

        expect(contexts.map(context => context.length)).to.deep.equal([1, 3, 3, 3]);
        expect(contexts[3][0]).to.deep.equal(original);
        expect(contexts[3][1].content).to.deep.equal([
          { type: 'thinking', thinking: 'Reasoning 3', signature: 'signature-3' },
          { type: 'text', text: 'Draft 3', citations: null },
        ]);
        expect(contexts[3][2]).to.deep.equal({ role: 'user', content: [{ type: 'text', text: 'Correction 3' }] });
        expect(review.getCalls().map(call => call.args[1])).to.deep.equal(maximum === null ? [Infinity, Infinity, Infinity, Infinity] : [3, 2, 1, 0]);
        expect(budget.consumed).to.equal(5);
        expect(updates.at(-1)).to.have.property('finalMessage', finalMessage);
        expect(original.content).to.equal('Original task and constraints');
        sinon.assert.notCalled(options.toolExecutor.execute);
      });
    }
  }

  for (const streaming of [false, true]) {
    for (const maximum of [4, null]) {
      it(`continues a reviewed ${streaming ? 'streaming' : 'buffered'} candidate with ${maximum === null ? 'unlimited' : 'restored'} budget without replacing its native transcript`, async () => {
        const sharedBudget = new ToolRoundBudget(maximum, 2);
        const original = { role: 'user' as const, content: 'Read evidence' };
        const finalMessage = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Verified final answer' }] };
        const review = sandbox.stub();

        review.onFirstCall().resolves({ kind: 'continue', instruction: 'Read another recorded source.' } satisfies LLMFinalCandidateDecision);
        review.onSecondCall().resolves({ kind: 'final', message: finalMessage } satisfies LLMFinalCandidateDecision);

        const contexts: unknown[] = [];
        const request = sandbox.stub().callsFake(context => {
          contexts.push(structuredClone(context));

          return message('end_turn', [{ type: 'text', text: contexts.length === 1 ? 'Discarded incomplete answer' : 'Final draft', citations: null }]);
        });
        const options = { messages: [original], maxIterations: 999, toolExecutionContext: createToolExecutionContext({ userId: 'user',
            executionSession: { toolRoundBudget: sharedBudget } as never }),
          toolExecutor: sandbox.createStubInstance(DefaultToolExecutor), provider: 'anthropic' as const,
          loggerService: logger(), beforeFinalCandidate: review };
        const updates = [];
        const stream = streaming ? streamAnthropicNativeToolLoop({ ...options, textContentItemId: 'gaia_text_1',
          request: context => messageStream(request(context)) }) : streamAnthropicToolLoop({ ...options, request });

        for await (const update of stream) updates.push(update);

        expect(contexts).to.have.length(2);
        expect(contexts[1]).to.deep.equal([original, { role: 'assistant', content: [{ type: 'text', text: 'Discarded incomplete answer', citations: null }] },
          { role: 'user', content: [{ type: 'text', text: 'Read another recorded source.' }] }]);
        expect(review.getCalls().map(call => call.args[1])).to.deep.equal(maximum === null ? [Infinity, Infinity] : [2, 1]);
        expect(sharedBudget.consumed).to.equal(3);
        expect(sharedBudget.remaining).to.equal(maximum === null ? Infinity : 1);
        expect(updates.filter(update => update.kind === 'completed')).to.have.length(1);
        expect(updates.at(-1)).to.have.property('finalMessage', finalMessage);
        expect(updates.some(update => update.kind === 'text_delta')).to.equal(false);
        sinon.assert.notCalled(options.toolExecutor.execute);
      });
    }
  }

  for (const streaming of [false, true]) {
    for (const consumed of [1, 2]) {
      it(`${streaming ? 'native' : 'buffered'}: honors the exact restored shared correction boundary at ${consumed}/2`, async () => {
        const budget = new ToolRoundBudget(2, consumed);
        const request = sandbox.stub().returns(message('end_turn', [{ type: 'text', text: 'Draft', citations: null }]));
        const review = sandbox.stub().onFirstCall().resolves({ kind: 'continue', instruction: 'Read the missing evidence.' })
          .onSecondCall().resolves({ kind: 'final', message: { role: 'assistant', content: [{ type: 'text', text: 'Verified answer' }] } });
        const options = { messages: [], maxIterations: 999, toolExecutionContext: createToolExecutionContext({ userId: 'user',
            executionSession: { toolRoundBudget: budget } as never }), toolExecutor: sandbox.createStubInstance(DefaultToolExecutor),
          provider: 'anthropic' as const, loggerService: logger(), beforeFinalCandidate: review };
        const updates = [];
        let failure: unknown;

        try {
          const stream = streaming ? streamAnthropicNativeToolLoop({ ...options, textContentItemId: 'text',
            request: context => messageStream(request(context)) }) : streamAnthropicToolLoop({ ...options, request });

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

  it('rejects continuation after the original turn allowance or cancellation during review', async () => {
    for (const cancelled of [false, true]) {
      const abort = new AbortController();
      const request = sandbox.stub().resolves(message('end_turn', [{ type: 'text', text: 'Draft', citations: null }]));
      const review = async (): Promise<LLMFinalCandidateDecision> => {
        if (cancelled) abort.abort();

        return { kind: 'continue', instruction: 'Read another recorded source.' };
      };
      let failure: unknown;

      try {
        await runAnthropicToolLoop({ messages: [], maxIterations: 1,
          toolExecutionContext: createToolExecutionContext({ userId: 'user', abortSignal: abort.signal,
            executionSession: { toolRoundBudget: new ToolRoundBudget(1, 1) } as never }),
          toolExecutor: sandbox.createStubInstance(DefaultToolExecutor), provider: 'anthropic', loggerService: logger(),
          request, beforeFinalCandidate: review });
      } catch (error) { failure = error; }

      expect(failure).to.be.instanceOf(Error);
      sinon.assert.calledOnce(request);
    }
  });

  it('retains signed native reasoning and real tool identities across a continuation', async () => {
    const request = sandbox.stub();
    const signed = { type: 'thinking' as const, thinking: 'Read first', signature: 'original-signature' };

    request.onFirstCall().resolves(message('tool_use', [signed, toolUse('first-call', 'read_source')]));
    request.onSecondCall().resolves(message('end_turn', [{ type: 'text', text: 'Insufficient draft', citations: null }]));
    request.onThirdCall().resolves(message('tool_use', [toolUse('next-call', 'read_source')]));
    request.onCall(3).resolves(message('end_turn', [{ type: 'text', text: 'Final draft', citations: null }]));

    const executor = sandbox.createStubInstance(DefaultToolExecutor);

    executor.execute.resolves({ evidence: 'actual' });

    const review = sandbox.stub();

    review.onFirstCall().resolves({ kind: 'continue', instruction: 'Read the target passage.' });

    const finalMessage = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Verified final' }] };

    review.onSecondCall().resolves({ kind: 'final', message: finalMessage });

    const result = await runAnthropicToolLoop({ messages: [{ role: 'user', content: 'Original task' }], maxIterations: 4,
      toolExecutionContext: createToolExecutionContext({ userId: 'user' }), toolExecutor: executor,
      provider: 'anthropic', loggerService: logger(), request, beforeFinalCandidate: review });

    expect(result.finalMessage).to.equal(finalMessage);
    expect(review.getCalls().map(call => call.args[1])).to.deep.equal([3, 1]);
    expect(executor.execute.getCalls().map(call => call.args[0].providerToolCallId)).to.deep.equal(['first-call', 'next-call']);

    const native = request.lastCall.args[0] as Anthropic.Messages.MessageParam[];

    expect(native[1].content).to.be.an('array').that.deep.includes(signed);
    expect(native.map(item => item.role)).to.deep.equal(['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
    expect(JSON.stringify(native)).not.to.include('Insufficient draft').and.not.to.include('Read the target passage.');
  });

  it('executes 120 tool rounds and permits the final answer at the configured boundary', async () => {
    const toolExecutor = sandbox.createStubInstance(DefaultToolExecutor);

    toolExecutor.execute.resolves({ ok: true });

    let requests = 0;
    const result = await runAnthropicToolLoop({
      messages: [{ role: 'user', content: 'Perform all checks' }],
      maxIterations: 120,
      toolExecutionContext: createToolExecutionContext({ userId: 'user' }),
      toolExecutor,
      provider: 'anthropic',
      loggerService: logger(),
      request: async () => requests++ < 120
        ? message('tool_use', [toolUse(`call-${requests}`, 'read')])
        : message('end_turn', [{ type: 'text', text: 'Finished', citations: null }]),
    });

    expect(result.message.content).to.deep.equal([{ type: 'text', text: 'Finished', citations: null }]);
    expect(toolExecutor.execute.callCount).to.equal(120);
    expect(requests).to.equal(121);
  });

  it('streams 120 tool rounds and permits the final answer at the configured boundary', async () => {
    const toolExecutor = sandbox.createStubInstance(DefaultToolExecutor);

    toolExecutor.execute.resolves({ ok: true });

    let requests = 0;
    let completed = false;
    const updates = streamAnthropicNativeToolLoop({
      messages: [{ role: 'user', content: 'Perform all checks' }],
      maxIterations: 120,
      toolExecutionContext: createToolExecutionContext({ userId: 'user' }),
      toolExecutor,
      provider: 'anthropic',
      loggerService: logger(),
      textContentItemId: 'text',
      request: () => messageStream(requests++ < 120
        ? message('tool_use', [toolUse(`call-${requests}`, 'read')])
        : message('end_turn', [{ type: 'text', text: 'Finished', citations: null }])),
    });

    for await (const update of updates) completed ||= update.kind === 'completed';

    expect(completed).to.equal(true);
    expect(toolExecutor.execute.callCount).to.equal(120);
    expect(requests).to.equal(121);
  });

  it('prepares every request without restoring uncompacted input', async () => {
    const toolExecutor = sandbox.createStubInstance(DefaultToolExecutor);

    toolExecutor.execute.resolves({ ok: true });

    const request = sandbox.stub();

    request.onCall(0).resolves(message('tool_use', [toolUse('read-1', 'read')]));
    request.onCall(1).resolves(message('end_turn', [{ type: 'text', text: 'Done', citations: null }]));

    let preparations = 0;

    await runAnthropicToolLoop({
      messages: [{ role: 'user', content: 'Original history' }],
      maxIterations: 1,
      toolExecutionContext: createToolExecutionContext({ userId: 'user' }),
      toolExecutor,
      provider: 'anthropic',
      loggerService: logger(),
      prepareContext: async items => preparations++ === 0
        ? [{ role: 'user', content: 'Compacted history' }]
        : [...items],
      request,
    });

    expect(preparations).to.equal(2);
    expect(JSON.stringify(request.secondCall.args[0])).to.contain('Compacted history');
    expect(JSON.stringify(request.secondCall.args[0])).not.to.contain('Original history');
  });

  it("round-trips thinking and corrects only the failed parallel call", async () => {
    const toolExecutor = sandbox.createStubInstance(DefaultToolExecutor);

    toolExecutor.execute.onCall(0).resolves({ value: "A" });
    toolExecutor.execute.onCall(1).rejects(new ToolExecutionFailure(
      "invalid_tool_arguments",
      true,
      "not_executed",
      "The supplied tool arguments were invalid.",
    ));
    toolExecutor.execute.onCall(2).resolves({ value: "C" });
    toolExecutor.execute.onCall(3).resolves({ value: "B2" });

    const request = sandbox.stub();

    request.onCall(0).resolves(message("tool_use", [
      { type: "thinking", thinking: "summary", signature: "opaque-signature" },
      toolUse("call-a", "tool_a"),
      toolUse("call-b", "tool_b"),
      toolUse("call-c", "tool_c"),
    ]));
    request.onCall(1).resolves(message("tool_use", [toolUse("call-b2", "tool_b")]));
    request.onCall(2).resolves(message("end_turn", [{
      type: "text",
      text: "Complete",
      citations: null,
    }]));

    const result = await runAnthropicToolLoop({
      messages: [{ role: "user", content: "Run tools" }],
      maxIterations: 5,
      toolExecutionContext: createToolExecutionContext({ userId: "user-1" }),
      toolExecutor,
      provider: "anthropic",
      loggerService: logger(),
      request,
    });

    expect(result.message).to.deep.equal({
      role: "assistant",
      content: [{ type: "text", text: "Complete", citations: null }],
    });
    expect(result.displayContent).to.deep.equal([{
      type: "reasoning_text",
      contentItemId: "gaia_reasoning_1",
      text: "summary",
    }]);
    expect(toolExecutor.execute.callCount).to.equal(4);
    expect(toolExecutor.execute.getCalls().map(call => call.args[0].toolName)).to.deep.equal([
      "tool_a",
      "tool_b",
      "tool_c",
      "tool_b",
    ]);
    expect(toolExecutor.execute.getCalls().map(call => call.args[0].providerToolCallId)).to.deep.equal([
      "call-a",
      "call-b",
      "call-c",
      "call-b2",
    ]);

    const secondRequestMessages = request.secondCall.args[0] as Anthropic.Messages.MessageParam[];

    expect(secondRequestMessages[1]).to.deep.equal({
      role: "assistant",
      content: [
        { type: "thinking", thinking: "summary", signature: "opaque-signature" },
        { ...toolUse("call-a", "tool_a"), caller: { type: "direct" } },
        { ...toolUse("call-b", "tool_b"), caller: { type: "direct" } },
        { ...toolUse("call-c", "tool_c"), caller: { type: "direct" } },
      ],
    });

    const resultMessage = secondRequestMessages[2];

    expect(resultMessage.role).to.equal("user");
    expect(resultMessage.content).to.be.an("array").with.length(4);

    const resultBlocks = resultMessage.content as Anthropic.Messages.ContentBlockParam[];

    expect(resultBlocks.slice(0, 3).map(block => block.type)).to.deep.equal([
      "tool_result",
      "tool_result",
      "tool_result",
    ]);
    expect(resultBlocks[3]).to.deep.equal({
      type: "text",
      text: TOOL_CORRECTION_INSTRUCTION,
    });
    expect(resultBlocks[1]).to.include({
      type: "tool_result",
      tool_use_id: "call-b",
      is_error: true,
    });
    expect(JSON.parse((resultBlocks[1] as Anthropic.Messages.ToolResultBlockParam).content as string)).to.deep.equal({
      ok: false,
      error: {
        code: "invalid_tool_arguments",
        message: "The supplied tool arguments were invalid.",
        retryable: true,
        outcome: "not_executed",
      },
    });
  });

  it("streams every visible turn while correcting only a failed parallel call", async () => {
    const toolExecutor = sandbox.createStubInstance(DefaultToolExecutor);

    toolExecutor.execute.onCall(0).resolves({ value: "A" });
    toolExecutor.execute.onCall(1).rejects(new ToolExecutionFailure(
      "invalid_tool_arguments",
      true,
      "not_executed",
      "The supplied tool arguments were invalid.",
    ));
    toolExecutor.execute.onCall(2).resolves({ value: "B2" });

    const request = sandbox.stub();

    request.onCall(0).returns(messageStream(message("tool_use", [
      { type: "thinking", thinking: "Choose the tools.", signature: "opaque-signature" },
      { type: "text", text: "Checking.", citations: null },
      toolUse("call-a", "tool_a"),
      toolUse("call-b", "tool_b"),
    ])));
    request.onCall(1).returns(messageStream(message("tool_use", [
      { type: "text", text: "Correcting.", citations: null },
      toolUse("call-b2", "tool_b"),
    ])));
    request.onCall(2).returns(messageStream(message("end_turn", [{
      type: "text",
      text: "Complete.",
      citations: null,
    }])));

    const updates = [];

    for await (const update of streamAnthropicNativeToolLoop({
      messages: [{ role: "user", content: "Run tools" }],
      maxIterations: 5,
      toolExecutionContext: createToolExecutionContext({ userId: "user-1" }),
      toolExecutor,
      provider: "anthropic",
      loggerService: logger(),
      textContentItemId: "gaia_text_1",
      request,
    })) {
      updates.push(update);
    }

    expect(updates.filter(update => update.kind === "text_delta").map(update => update.delta))
      .to.deep.equal(["Checking.", "\n\n", "Correcting.", "\n\n", "Complete."]);
    expect(updates.filter(update => update.kind === "tool_call").map(update => update.toolName))
      .to.deep.equal(["tool_a", "tool_b", "tool_b"]);
    expect(updates.find(update => update.kind === "reasoning_done")).to.deep.include({
      text: "Choose the tools.",
    });
    expect(updates.at(-1)).to.deep.equal({
      kind: "completed",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "Checking.\n\nCorrecting.\n\nComplete." }],
      },
    });
    expect(toolExecutor.execute.getCalls().map(call => call.args[0].toolName))
      .to.deep.equal(["tool_a", "tool_b", "tool_b"]);

    const secondRequestMessages = request.secondCall.args[0] as Anthropic.Messages.MessageParam[];

    expect(JSON.stringify(secondRequestMessages)).to.include("opaque-signature");
    expect(JSON.stringify(updates)).not.to.include("opaque-signature");

    const correctionMessage = secondRequestMessages.find(messageParam =>
      Array.isArray(messageParam.content)
      && messageParam.content.some(block =>
        block.type === "text" && block.text === TOOL_CORRECTION_INSTRUCTION));

    expect(correctionMessage).not.to.be.undefined;
    expect((correctionMessage?.content as Anthropic.Messages.ContentBlockParam[]).at(-1)).to.deep.equal({
      type: "text",
      text: TOOL_CORRECTION_INSTRUCTION,
    });
  });

  for (const provider of ["anthropic", "azure_anthropic"] as const) {
    it(`separates ${provider} visible tool turns without splitting their streamed Markdown`, async () => {
      const toolExecutor = sandbox.createStubInstance(DefaultToolExecutor);

      toolExecutor.execute.resolves({ ok: true });

      const first = "Now let me open the page:";
      const answer = "## Summary\n\nRetrieved evidence.";
      const request = sandbox.stub();

      request.onCall(0).returns(messageStream(message("tool_use", [
        { type: "text", text: first, citations: null }, toolUse("open", "web_open"),
      ]), 8));
      request.onCall(1).returns(messageStream(message("tool_use", [toolUse("find", "web_find")])));
      request.onCall(2).returns(messageStream(message("end_turn", [
        { type: "text", text: answer, citations: null },
      ]), 4));

      const updates = [];

      for await (const update of streamAnthropicNativeToolLoop({
        messages: [{ role: "user", content: "Read the page" }], maxIterations: 3,
        toolExecutionContext: createToolExecutionContext({ userId: "user-1" }),
        toolExecutor, provider, loggerService: logger(), textContentItemId: "gaia_text_1", request,
      })) updates.push(update);

      const deltas = updates.filter(update => update.kind === "text_delta");

      expect(deltas.map(update => update.delta)).to.deep.equal([
        first.slice(0, 8), first.slice(8), "\n\n", answer.slice(0, 4), answer.slice(4),
      ]);
      expect(deltas.every(update => update.contentItemId === "gaia_text_1")).to.equal(true);
      expect(updates.at(-1)).to.deep.equal({ kind: "completed", message: {
          role: "assistant", content: [{ type: "text", text: `${first}\n\n${answer}` }],
        } });

      const context = request.thirdCall.args[0] as Anthropic.Messages.MessageParam[];

      expect((context[1].content as Anthropic.Messages.TextBlockParam[])[0].text).to.equal(first);
    });
  }

  it("emits visible reasoning and durable tool lifecycle updates in order", async () => {
    const toolExecutor = sandbox.createStubInstance(DefaultToolExecutor);

    toolExecutor.execute.resolves({ temperature: 74.8 });

    const started = toolInvocation("call-weather", "started");
    const completed = toolInvocation("call-weather", "completed");
    const toolInvocationService: ToolInvocationService = {
      recordProviderToolInvocation: sandbox.stub().resolves(started),
      updateProviderToolInvocation: sandbox.stub().resolves(completed),
      pruneProviderRefsForTerminalRuns: sandbox.stub(),
    };
    const request = sandbox.stub();

    request.onCall(0).resolves(message("tool_use", [
      { type: "thinking", thinking: "I should check the weather.", signature: "opaque" },
      toolUse("call-weather", "get_current_weather"),
    ]));
    request.onCall(1).resolves(message("end_turn", [{
      type: "text",
      text: "It is 74.8 F.",
      citations: null,
    }]));

    const updates = [];

    for await (const update of streamAnthropicToolLoop({
      messages: [{ role: "user", content: "Weather" }],
      maxIterations: 2,
      toolExecutionContext: createToolExecutionContext({
        userId: "user-1",
        runId: "run-1",
      }),
      toolExecutor,
      toolInvocationService,
      provider: "anthropic",
      loggerService: logger(),
      request,
    })) {
      updates.push(update);
    }

    expect(updates).to.deep.equal([
      { kind: "reasoning_text", text: "I should check the weather." },
      { kind: "tool_invocation", toolInvocation: started },
      { kind: "tool_invocation", toolInvocation: completed },
      {
        kind: "completed",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "It is 74.8 F.", citations: null }],
        },
      },
    ]);
    expect(JSON.stringify(updates)).not.to.include("opaque");
  });

  it("preserves cancellation instead of turning it into a tool result", async () => {
    const toolExecutor = sandbox.createStubInstance(DefaultToolExecutor);
    const cancellation = new DOMException("cancelled", "AbortError");

    toolExecutor.execute.rejects(cancellation);

    try {
      await runAnthropicToolLoop({
        messages: [{ role: "user", content: "Cancel" }],
        maxIterations: 2,
        toolExecutionContext: createToolExecutionContext({ userId: "user-1" }),
        toolExecutor,
        provider: "anthropic",
        loggerService: logger(),
        request: sandbox.stub().resolves(message("tool_use", [toolUse("call-1", "cancel_tool")])),
      });
      expect.fail("Expected cancellation");
    } catch (error) {
      expect(error).to.equal(cancellation);
    }
  });

  it("enforces the configured outer tool-turn limit", async () => {
    const toolExecutor = sandbox.createStubInstance(DefaultToolExecutor);

    toolExecutor.execute.resolves({ value: "complete" });

    try {
      await runAnthropicToolLoop({
        messages: [{ role: "user", content: "Keep calling" }],
        maxIterations: 1,
        toolExecutionContext: createToolExecutionContext({ userId: "user-1" }),
        toolExecutor,
        provider: "anthropic",
        loggerService: logger(),
        request: sandbox.stub().resolves(message("tool_use", [toolUse("call-1", "tool_a")])),
      });
      expect.fail("Expected the tool-turn limit to reject the response");
    } catch (error) {
      expect(error).to.have.property('code', 'tool_round_limit_exceeded');
    }

    expect(toolExecutor.execute.callCount).to.equal(1);
  });

  it("persists started and completed provider invocation states", async () => {
    const toolExecutor = sandbox.createStubInstance(DefaultToolExecutor);

    toolExecutor.execute.resolves({ value: "complete" });

    const recordProviderToolInvocation = sandbox.stub().resolves();
    const updateProviderToolInvocation = sandbox.stub().resolves();
    const toolInvocationService: ToolInvocationService = {
      recordProviderToolInvocation,
      updateProviderToolInvocation,
      pruneProviderRefsForTerminalRuns: sandbox.stub(),
    };
    const request = sandbox.stub();

    request.onCall(0).resolves(message("tool_use", [toolUse("call-1", "tool_a")]));
    request.onCall(1).resolves(message("end_turn", [{ type: "text", text: "Done", citations: null }]));

    await runAnthropicToolLoop({
      messages: [{ role: "user", content: "Run" }],
      maxIterations: 2,
      toolExecutionContext: createToolExecutionContext({
        userId: "user-1",
        runId: "run-1",
        conversationId: "conversation-1",
      }),
      toolExecutor,
      toolInvocationService,
      provider: "anthropic",
      loggerService: logger(),
      request,
    });

    expect(recordProviderToolInvocation.callCount).to.equal(1);
    expect(recordProviderToolInvocation.firstCall.args[0]).to.deep.include({
      runId: "run-1",
      conversationId: "conversation-1",
      provider: "anthropic",
      providerToolCallId: "call-1",
      functionName: "tool_a",
      status: "started",
    });
    expect(updateProviderToolInvocation.callCount).to.equal(1);
    expect(updateProviderToolInvocation.firstCall.args[0]).to.deep.include({
      runId: "run-1",
      providerToolCallId: "call-1",
      status: "completed",
      rawResult: { value: "complete" },
    });
  });

  it("persists a bounded failed provider invocation state", async () => {
    const toolExecutor = sandbox.createStubInstance(DefaultToolExecutor);

    toolExecutor.execute.rejects(new ToolExecutionFailure(
      "invalid_tool_arguments",
      true,
      "not_executed",
      "The supplied tool arguments were invalid.",
    ));

    const recordProviderToolInvocation = sandbox.stub().resolves();
    const updateProviderToolInvocation = sandbox.stub().resolves();
    const toolInvocationService: ToolInvocationService = {
      recordProviderToolInvocation,
      updateProviderToolInvocation,
      pruneProviderRefsForTerminalRuns: sandbox.stub(),
    };
    const request = sandbox.stub();

    request.onCall(0).resolves(message("tool_use", [toolUse("call-failed", "tool_a")]));
    request.onCall(1).resolves(message("end_turn", [{ type: "text", text: "Stopped", citations: null }]));

    await runAnthropicToolLoop({
      messages: [{ role: "user", content: "Run" }],
      maxIterations: 2,
      toolExecutionContext: createToolExecutionContext({
        userId: "user-1",
        runId: "run-1",
        conversationId: "conversation-1",
      }),
      toolExecutor,
      toolInvocationService,
      provider: "azure_anthropic",
      loggerService: logger(),
      request,
    });

    expect(recordProviderToolInvocation.callCount).to.equal(1);
    expect(updateProviderToolInvocation.callCount).to.equal(1);
    expect(updateProviderToolInvocation.firstCall.args[0]).to.deep.include({
      runId: "run-1",
      provider: "azure_anthropic",
      providerToolCallId: "call-failed",
      status: "failed",
      rawResult: {
        ok: false,
        error: {
          code: "invalid_tool_arguments",
          message: "The supplied tool arguments were invalid.",
          retryable: true,
          outcome: "not_executed",
        },
      },
    });
  });

  it("records a safe sentinel when provider tool input is not JSON serializable", async () => {
    const circularInput: Record<string, unknown> = {};

    circularInput.self = circularInput;

    const toolExecutor = sandbox.createStubInstance(DefaultToolExecutor);
    const recordProviderToolInvocation = sandbox.stub().resolves();
    const updateProviderToolInvocation = sandbox.stub().resolves();
    const toolInvocationService: ToolInvocationService = {
      recordProviderToolInvocation,
      updateProviderToolInvocation,
      pruneProviderRefsForTerminalRuns: sandbox.stub(),
    };
    const request = sandbox.stub();

    request.onCall(0).resolves(message("tool_use", [
      { ...toolUse("call-circular", "tool_a"), input: circularInput },
      { ...toolUse("call-bigint", "tool_b"), input: { value: 1n } },
    ]));
    request.onCall(1).resolves(message("end_turn", [
      { type: "text", text: "Invalid inputs handled", citations: null },
    ]));

    await runAnthropicToolLoop({
      messages: [{ role: "user", content: "Run" }],
      maxIterations: 2,
      toolExecutionContext: createToolExecutionContext({
        userId: "user-1",
        runId: "run-1",
      }),
      toolExecutor,
      toolInvocationService,
      provider: "anthropic",
      loggerService: logger(),
      request,
    });

    expect(recordProviderToolInvocation.callCount).to.equal(2);
    expect(recordProviderToolInvocation.getCalls().map(call => call.args[0].rawArguments))
      .to.deep.equal(["[unserializable]", "[unserializable]"]);
    expect(updateProviderToolInvocation.callCount).to.equal(2);
    expect(toolExecutor.execute.called).to.equal(false);
  });
});

function toolUse(id: string, name: string): Anthropic.Messages.ToolUseBlock {
  return {
    type: "tool_use",
    id,
    name,
    input: {},
    caller: { type: "direct" },
  };
}

function message(
  stopReason: Anthropic.Messages.StopReason,
  content: Anthropic.Messages.ContentBlock[],
): Anthropic.Messages.Message {
  return {
    id: `message-${stopReason}`,
    container: null,
    content,
    model: "claude-sonnet-4-6",
    role: "assistant",
    stop_details: null,
    stop_reason: stopReason,
    stop_sequence: null,
    type: "message",
    diagnostics: null,
    usage: {
      cache_creation: null,
      cache_creation_input_tokens: null,
      cache_read_input_tokens: null,
      inference_geo: null,
      input_tokens: 1,
      output_tokens: 1,
      output_tokens_details: null,
      server_tool_use: null,
      service_tier: "standard",
      speed: null,
    },
  };
}

function logger(): LoggerService {
  return {
    debug: sinon.stub(),
    info: sinon.stub(),
    warn: sinon.stub(),
    error: sinon.stub(),
  };
}

function toolInvocation(
  providerCallId: string,
  status: "started" | "completed",
) {
  return {
    type: "tool_invocation" as const,
    toolInvocationId: `invocation-${providerCallId}`,
    contentItemId: `content-${providerCallId}`,
    toolId: "weather",
    functionName: "get_current_weather",
    status,
  };
}

function messageStream(finalMessage: Anthropic.Messages.Message, splitTextAt?: number): AnthropicMessageStream {
  const events: Anthropic.Messages.MessageStreamEvent[] = [{
    type: "message_start",
    message: {
      ...finalMessage,
      content: [],
      stop_reason: null,
    },
  }];

  finalMessage.content.forEach((block, index) => {
    if (block.type === "thinking") {
      events.push({
        type: "content_block_start",
        index,
        content_block: { type: "thinking", thinking: "", signature: "" },
      });
      events.push({
        type: "content_block_delta",
        index,
        delta: { type: "thinking_delta", thinking: block.thinking },
      });
      events.push({
        type: "content_block_delta",
        index,
        delta: { type: "signature_delta", signature: block.signature },
      });
    } else if (block.type === "text") {
      events.push({
        type: "content_block_start",
        index,
        content_block: { ...block, text: "" },
      });

      const deltas = splitTextAt === undefined ? [block.text]
        : [block.text.slice(0, splitTextAt), block.text.slice(splitTextAt)];

      for (const text of deltas) events.push({
        type: "content_block_delta", index, delta: { type: "text_delta", text },
      });
    } else if (block.type === "tool_use") {
      events.push({
        type: "content_block_start",
        index,
        content_block: { ...block, input: {} },
      });
      events.push({
        type: "content_block_delta",
        index,
        delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
      });
    } else {
      events.push({ type: "content_block_start", index, content_block: block });
    }

    events.push({ type: "content_block_stop", index });
  });
  events.push({
    type: "message_delta",
    delta: {
      container: null,
      stop_details: null,
      stop_reason: finalMessage.stop_reason,
      stop_sequence: finalMessage.stop_sequence,
    },
    usage: {
      cache_creation_input_tokens: null,
      cache_read_input_tokens: null,
      input_tokens: null,
      output_tokens: finalMessage.usage.output_tokens,
      output_tokens_details: null,
      server_tool_use: null,
    },
  });
  events.push({ type: "message_stop" });

  return {
    currentMessage: finalMessage,
    abort() {},
    async finalMessage() {
      return finalMessage;
    },
    async *[Symbol.asyncIterator]() {
      yield* events;
    },
  };
}
