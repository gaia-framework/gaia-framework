import { expect } from "chai";
import sinon from "sinon";
import OpenAI from "openai";
import { ConfigService } from "@gaia-framework/config";
import { OpenAIResponsesApiService } from "./OpenAIResponsesApiService.js";
import { OpenAILLMProvider } from '../OpenAILLMProvider.js';
import { DefaultChatMessageTransformer } from '../../../../../transformers/default/DefaultChatMessageTransformer.js';
import { OpenAIChatMessageMapper } from '../../../../../mappers/chat/openai/OpenAIChatMessageMapper.js';
import { OpenAIResponsesApiMessageMapper } from '../../../../../mappers/chat/openai/OpenAIResponsesApiMessageMapper.js';
import { ResponsesApiStreamService } from "../../../../../services/chat/ResponsesApiStreamService.js";
import { WinstonLoggerService } from "../../../../../services/logging/WinstonLoggerService.js";
import { ToolProcessor } from "../../../../tools/processing/ToolProcessor.js";
import { DefaultToolExecutor } from "../../../../tools/executors/DefaultToolExecutor.js";
import { RunApprovalService } from "../../../../../../domain/services/runs/RunApprovalService.js";
import { ToolInvocationService } from "../../../../../../domain/services/tools/ToolInvocationService.js";
import type { LLMResponseOptions } from "../../../../../../domain/ports/ai/llm/LLMProvider.js";
import type { Message, MessageContentInput } from "../../../../../../domain/models/messages/Message.js";
import type { LLMExecutionEvent } from "../../../../../../domain/models/messages/MessageEvent.js";
import { createToolExecutionContext } from "../../../../../../domain/services/tools/ToolExecutionContextPolicy.js";

import { ToolRoundBudget } from '../../../../../../domain/services/runs/ToolRoundBudget.js';

type Policy = NonNullable<LLMResponseOptions['beforeFinalCandidate']>;
const nativeResponse = (text: string): OpenAI.Responses.Response => ({
  id: `response-${text}`, status: "completed", output_text: text,
  output: [{ type: "message", id: `message-${text}`, role: "assistant", status: "completed",
    content: [{ type: "output_text", text, annotations: [] }] }],
} as unknown as OpenAI.Responses.Response);

const collect = async (events: AsyncIterable<LLMExecutionEvent>) => {
  const result: LLMExecutionEvent[] = [];

  for await (const event of events) result.push(event);

  return result;
};

describe("OpenAI Responses native final candidate policy", () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function fixture(maxIterations = 2) {
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const processor = sandbox.createStubInstance(ToolProcessor);
    const executor = sandbox.createStubInstance(DefaultToolExecutor);
    const config = sandbox.createStubInstance(ConfigService);
    const evaluateApproval = sandbox.stub().resolves({ kind: "allowed" });
    const approvals = { evaluateToolCallBatch: evaluateApproval, buildCompletedToolCalls: sandbox.stub().returns([]) } as unknown as RunApprovalService;
    const invocationUpdate = sandbox.stub().callsFake(async ({ providerToolCallId, status }) => ({
      type: "tool_invocation", toolInvocationId: `ti-${providerToolCallId}`, toolId: "web_open", functionName: "web_open", status,
    }));
    const invocations = { recordProviderToolInvocation: invocationUpdate, updateProviderToolInvocation: invocationUpdate } as unknown as ToolInvocationService;
    const submitted: OpenAI.Responses.ResponseInput[] = [];
    const responses = [nativeResponse("discarded"), nativeResponse("researched")];
    const create = sandbox.stub().callsFake(async (request: OpenAI.Responses.ResponseCreateParamsNonStreaming) => {
      submitted.push(structuredClone(request.input as OpenAI.Responses.ResponseInput));

      return responses[Math.min(submitted.length - 1, responses.length - 1)];
    });

    config.getNumber.returns(maxIterations);
    processor.toTools.returns([]);
    executor.execute.resolves({ content: "Actual tool evidence" });

    const service = new OpenAIResponsesApiService(logger, { baseURL: 'https://api.openai.com/v1', responses: { create } } as unknown as OpenAI,
      executor, processor, config, { defaultSystemMessage: "system", memoryMessagePrefix: "memory", conversationRecapInstructions: "recap" }, approvals, invocations);
    const streamService = new ResponsesApiStreamService(config, logger, executor, approvals, invocations);
    const stream = async function* (response: OpenAI.Responses.Response) {
      if (response.status !== "completed") {
        yield { type: "response.incomplete", response } as OpenAI.Responses.ResponseStreamEvent;

        return;
      }

      for (const item of response.output) yield { type: "response.output_item.done", item } as OpenAI.Responses.ResponseStreamEvent;

      yield { type: "response.output_text.delta", delta: response.output_text, item_id: response.output[0]?.id } as OpenAI.Responses.ResponseStreamEvent;
      yield { type: "response.completed", response } as OpenAI.Responses.ResponseStreamEvent;
    };
    const createStream = sandbox.stub().callsFake(async (params: { messages: OpenAI.Responses.ResponseInput }) => {
      submitted.push(structuredClone(params.messages));

      return stream(responses[Math.min(submitted.length - 1, responses.length - 1)]);
    });
    const params = { model: "openai/gpt-6-astra", userId: "owner", conversationId: "conversation", messages: [{ role: "user" as const, content: "Original task" }] };

    return { service, streamService, createStream, submitted, responses, params, evaluateApproval, executor, invocations,
      processor, create, stream, invocationUpdate, config, logger };
  }

  for (const presentation of [true, false, undefined]) {
    it(`stream: OpenAI provider forwards the ordinary receipt decision and verifies the result (choice=${presentation})`, async () => {
      const f = fixture();
      const needsContinuation = presentation !== true;
      const name = 'edit_order';
      f.invocationUpdate.callsFake(async ({ providerToolCallId, functionName, status }) => ({
        type: 'tool_invocation', toolInvocationId: 'ti-' + providerToolCallId, toolId: 'cart', functionName, status,
      }));
      const args = { quantity: 2, withoutCheese: 1 };
      f.executor.execute.callsFake(async params => {
        params.onFreshToolResult?.(JSON.parse(params.toolArguments));
        return { quantity: 5, withoutCheese: 1 };
      });
      const fn = { name, description: 'Save the order', parameters: { type: 'object' as const,
        properties: { quantity: { type: 'integer' }, withoutCheese: { type: 'integer' } },
        required: ['quantity', 'withoutCheese'], additionalProperties: false } };
      f.processor.toTools.returns([{ type: 'function', function: fn }]);
      const confirmation = '5 tacos, 1 without cheese.';
      f.invocations.readVoiceReceipt = item => item.status === 'completed' ? { resourceId: 'cart', revision: 2, confirmation } : undefined;
      const wire: OpenAI.Responses.ResponseFunctionToolCall = { type: 'function_call', name, call_id: 'ordinary-edit',
        status: 'completed', arguments: JSON.stringify({ ...args, gaia_use_saved_receipt: presentation }) };
      const response = { ...nativeResponse(''), output: [wire] };
      const createStream = sandbox.stub().onFirstCall().resolves(f.stream(response))
        .onSecondCall().resolves(f.stream(nativeResponse('Further requested explanation.')));
      // Exercise the actual provider request builder as well as the stream consumer.
      f.create.callsFake(createStream);
      const provider = new OpenAILLMProvider(f.logger, {} as never, f.service, {} as never, new DefaultChatMessageTransformer(),
        new OpenAIChatMessageMapper(), new OpenAIResponsesApiMessageMapper(), f.streamService, {} as never, f.config);
      const events = await collect(provider.getResponseStream({
        ...f.params, model: 'openai/gpt-6.2-sol', messages: [{ role: 'user', content: [{ type: 'text', text: 'Original task' }] }],
        runId: 'run', tools: [{ name }, { name: 'web_search_preview' }],
        toolExecutionContext: { runId: 'run', userId: f.params.userId, conversation: { id: f.params.conversationId },
          voiceTaskCoordination: true, selectedFunctionNames: [name, 'web_search_preview'],
          ordinaryVoiceReceiptFunctions: { [name]: 'Saved total and number without cheese' } },
      }));
      expect(createStream.callCount).to.equal(needsContinuation ? 2 : 1);
      const request = createStream.firstCall.args[0] as OpenAI.Responses.ResponseCreateParamsStreaming;
      expect(request.tools?.map(tool => tool.type)).to.have.members(['web_search_preview', 'function']);
      const tool = request.tools?.find(tool => tool.type === 'function');
      expect(tool?.parameters?.properties).to.have.property('gaia_use_saved_receipt');
      expect(tool?.parameters?.required).to.deep.equal([...fn.parameters.required, 'gaia_use_saved_receipt']);
      expect(JSON.stringify(fn)).not.to.include('gaia_use_saved_receipt');
      sinon.assert.calledOnce(f.evaluateApproval);
      expect(f.evaluateApproval.firstCall.args[0].toolCalls[0].toolArguments).to.deep.equal(args);
      expect(JSON.parse(f.executor.execute.firstCall.args[0].toolArguments as string)).to.deep.equal(args);
      expect(f.invocationUpdate.getCalls().map(call => call.args[0].rawArguments)).to.deep.equal([args, args]);
      expect(JSON.stringify(events)).not.to.include('gaia_use_saved_receipt');
      const completed = events.find(event => event.type === 'message.completed');
      expect(JSON.stringify(completed)).to.include(needsContinuation ? 'Further requested explanation.' : confirmation);
      if (needsContinuation) expect(JSON.stringify(createStream.secondCall.args[0])).not.to.include('gaia_use_saved_receipt');
    });
  }

  for (const maximum of [4, null]) {
    for (const surface of ['direct', 'events'] as const) {
      it(`${surface}: preserves a restored ${maximum === null ? 'unlimited' : 'finite'} shared correction budget`, async () => {
        const f = fixture(999);
        const budget = new ToolRoundBudget(maximum, 3);
        const prepareRequest = sandbox.stub().callsFake(async (_binding, input) => input);
        const session = { toolRoundBudget: budget, prepareRequest, assertBinding: sandbox.stub().resolves() };
        const policy = sandbox.stub<Parameters<Policy>, ReturnType<Policy>>()
          .onFirstCall().resolves({ kind: 'continue', instruction: 'Read the missing evidence.' })
          .onSecondCall().resolves({ kind: 'final', message: { role: 'assistant', content: [{ type: 'text', text: 'Verified answer' }] } });
        const result = await invoke(f, surface, policy, {
          toolExecutionContext: { userId: 'owner', executionSession: session as never },
        });

        expect(result.failure).to.be.undefined;
        expect(budget.consumed).to.equal(4);
        expect(policy.getCalls().map(call => call.args[1])).to.deep.equal(maximum === null ? [Infinity, Infinity] : [1, 0]);
        expect(f.submitted).to.have.length(2);
        // Each native provider dispatch prepares the current working history.
        expect(prepareRequest.callCount).to.equal(2);
      });
    }
  }

  async function invoke(f: ReturnType<typeof fixture>, surface: "direct" | "events" | "stream", policy?: Policy, extra: Partial<LLMResponseOptions> = {}) {
    const params = { ...f.params, beforeFinalCandidate: policy, abortSignal: extra.abortSignal, toolExecutionContext: extra.toolExecutionContext, runId: extra.runId };
    const events: LLMExecutionEvent[] = [];
    let failure: unknown;
    let directResult: Awaited<ReturnType<OpenAIResponsesApiService['getResponse']>> | undefined;

    try {
      if (surface === "direct") directResult = await f.service.getResponse(params, { signal: extra.abortSignal });
      else {
        const source = surface === "events"
          ? f.service.getResponseEvents(params, { signal: extra.abortSignal })
          : f.streamService.getResponseStream(f.createStream, params);

        for await (const event of source) events.push(event);
      }
    } catch (error) { failure = error; }

    return { events, failure, directResult };
  }

  for (const surface of ["direct", "events", "stream"] as const) {
    for (const needsFollowup of [false, true]) {
      it(`${surface}: a committed receipt honors the final policy (followup=${needsFollowup})`, async () => {
        const f = fixture();
        f.invocations.readVoiceReceipt = item => item.status === 'completed'
          ? { resourceId: 'cart', revision: 1, confirmation: 'Two tacos.' } : undefined;
        const policy = sandbox.stub<Parameters<Policy>, ReturnType<Policy>>().callsFake(async message => ({ kind: 'final', message }));
        if (needsFollowup) policy.onFirstCall().resolves({ kind: 'continue', instruction: 'Explain the receipt.' });
        const result = await invoke(f, surface, policy, { runId: 'order', toolExecutionContext: {
          runId: 'order', userId: f.params.userId, voiceTaskCoordination: true, selectedFunctionNames: ['web_open'],
          firstToolProposal: { runId: 'order', name: 'web_open', arguments: '{}', messageId: 'input', contextRevision: 1,
            contextHash: 'hash', sourceHash: 'source', schemaHash: 'schema', receiptAnswersRequest: true }
        } });

        expect(result.failure).to.equal(undefined);
        expect(f.submitted).to.have.length(needsFollowup ? 1 : 0);
        sinon.assert.calledOnce(f.evaluateApproval);
        sinon.assert.calledOnce(f.executor.execute);
        expect(policy.callCount).to.equal(needsFollowup ? 2 : 1);
        expect(policy.firstCall.args[0].content.flatMap(item => item.type === 'text' ? [item.text] : []))
          .to.deep.equal(['Two tacos.']);
      });
    }

    it(`${surface}: continues on the same transcript and returns only the reviewed canonical answer`, async () => {
      const f = fixture();
      const reviewed: Message<MessageContentInput> = { role: "assistant", conversationId: "conversation", content: [{ type: "text", contentItemId: "gaia_text_1", text: "Reviewed answer" }, { type: "image", url: "https://example.com/image.png" }] };
      const policy = sandbox.stub<Parameters<Policy>, ReturnType<Policy>>()
        .onFirstCall().resolves({ kind: "continue", instruction: "Read the missing definition" })
        .onSecondCall().resolves({ kind: "final", message: reviewed });
      let final: Message<MessageContentInput> | undefined;

      if (surface === "direct") {
        const result = await f.service.getResponse({ ...f.params, beforeFinalCandidate: policy });

        if (result.kind === "completed") final = result.finalMessage;
      } else {
        const events = await collect(surface === "events"
          ? f.service.getResponseEvents({ ...f.params, beforeFinalCandidate: policy })
          : f.streamService.getResponseStream(f.createStream, { ...f.params, beforeFinalCandidate: policy }));
        const completed = events.find(event => event.type === "message.completed");

        if (completed && "message" in completed) final = completed.message;

        expect(events.some(event => event.type === "message.delta")).to.equal(false);
        expect(JSON.stringify(events)).not.to.include("discarded");
      }

      expect(final).to.deep.equal(reviewed);
      expect(f.submitted).to.have.length(2);
      expect(f.submitted[1]).to.deep.equal([
        ...f.params.messages, ...f.responses[0].output,
        { role: "user", content: "Read the missing definition" },
      ]);
      expect(policy.firstCall.args[1]).to.equal(2);
      expect(policy.secondCall.args[1]).to.equal(1);
    });

    it(`${surface}: rejects another continuation once the shared budget is exhausted`, async () => {
      const f = fixture(1);
      const policy: Policy = async () => ({ kind: "continue", instruction: "More research" });
      let failed = false;

      try {
        if (surface === "direct") await f.service.getResponse({ ...f.params, beforeFinalCandidate: policy });
        else {
          const events = await collect(surface === "events"
            ? f.service.getResponseEvents({ ...f.params, beforeFinalCandidate: policy })
            : f.streamService.getResponseStream(f.createStream, { ...f.params, beforeFinalCandidate: policy }));

          failed = events.some(event => event.type === "error");

          expect(events.some(event => event.type === "message.completed")).to.equal(false);
        }
      } catch { failed = true; }

      expect(failed).to.equal(true);
      expect(f.submitted).to.have.length(2);
    });

    it(`${surface}: leaves requests and final text unchanged without a policy`, async () => {
      const f = fixture();
      const result = await invoke(f, surface);

      expect(result.failure).to.be.undefined;
      expect(f.submitted).to.have.length(1);

      if (surface === "stream") expect(result.events.some(event => event.type === "message.delta")).to.equal(true);

      if (result.directResult?.kind === "completed") expect(result.directResult.response.output_text).to.equal("discarded");
      else expect(JSON.stringify(result.events)).to.include("discarded");
    });

    it(`${surface}: shares the tool counter and retains earlier canonical tool results during research`, async () => {
      const f = fixture(2);

      f.responses.unshift({ ...nativeResponse(""), output: [{ type: "function_call", call_id: "open-call", name: "web_open", arguments: "{}" }] });

      const remaining: number[] = [];
      const policy: Policy = async (candidate, count) => {
        remaining.push(count);

        return remaining.length === 1
          ? { kind: "continue", instruction: "Research once more" }
          : { kind: "final", message: { ...candidate, content: candidate.content.filter(item => item.type !== "text").concat({ type: "text", text: "Supported" }) } };
      };
      const result = await invoke(f, surface, policy, { runId: "run" });

      expect(result.failure).to.be.undefined;
      expect(remaining).to.deep.equal([1, 0]);
      expect(f.submitted).to.have.length(3);
      expect(JSON.stringify(f.submitted[2])).to.include("Actual tool evidence").and.include("discarded").and.include("Research once more");

      const final = result.directResult?.kind === "completed" ? result.directResult.finalMessage : result.events.find(event => event.type === "message.completed");

      expect(JSON.stringify(final)).to.include('"status":"completed"').and.include("Supported");
      sinon.assert.calledOnce(f.executor.execute);
    });

    it(`${surface}: never publishes a candidate after a policy error`, async () => {
      const f = fixture();
      const result = await invoke(f, surface, async () => { throw new Error("Policy rejected"); });

      expect(!!result.failure || result.events.some(event => event.type === "error")).to.equal(true);
      expect(result.events.some(event => event.type === "message.completed" || event.type === "message.delta")).to.equal(false);
      expect(f.submitted).to.have.length(1);
    });

    for (const useContextSignal of [false, true]) {
      it(`${surface}: cancellation during review wins with a ${useContextSignal ? "tool context" : "caller"} signal`, async () => {
        const f = fixture();
        const controller = new AbortController();
        const policy: Policy = async candidate => {
          controller.abort("run_cancel_requested");

          return { kind: "final", message: candidate };
        };
        const result = await invoke(f, surface, policy, useContextSignal
          ? { toolExecutionContext: createToolExecutionContext({ userId: "owner", abortSignal: controller.signal }) }
          : { abortSignal: controller.signal });

        expect(result.events.some(event => event.type === "message.completed" || event.type === "message.delta")).to.equal(false);
        expect(result.directResult).to.be.undefined;
        expect(f.submitted).to.have.length(1);
      });
    }

    for (const instruction of [" ", "a".repeat(16001)]) {
      it(`${surface}: rejects ${instruction.length > 1 ? "oversized" : "empty"} continuation feedback`, async () => {
        const f = fixture();
        const result = await invoke(f, surface, async () => ({ kind: "continue", instruction }));

        expect(!!result.failure || result.events.some(event => event.type === "error")).to.equal(true);
        expect(result.events.some(event => event.type === "message.completed")).to.equal(false);
        expect(f.submitted).to.have.length(1);
      });
    }

    it(`${surface}: rejects native refusals with their provider failure before managed review`, async () => {
      const f = fixture();
      const refusal = { ...nativeResponse(""), output: [{ type: "message", id: "refusal", role: "assistant", status: "completed", content: [{ type: "refusal", refusal: "Cannot comply" }] }] } as OpenAI.Responses.Response;

      f.responses[0] = refusal;

      const policy = sandbox.stub<Parameters<Policy>, ReturnType<Policy>>();

      const result = await invoke(f, surface, policy);

      expect(result.failure).to.have.property("code", "provider_request_rejected");
      expect(result.directResult).to.be.undefined;
      expect(result.events.some(event => event.type === "message.completed" || event.type === "message.delta")).to.equal(false);
      sinon.assert.notCalled(policy);
      expect(f.submitted).to.have.length(1);

      const legacy = fixture();

      legacy.responses[0] = refusal;

      expect((await invoke(legacy, surface)).failure).to.be.undefined;
    });

    it(`${surface}: bypasses review and completion when the provider returns incomplete output`, async () => {
      const f = fixture();

      f.responses[0] = { ...nativeResponse("partial"), status: "incomplete", incomplete_details: { reason: "max_output_tokens" } };

      const policy = sandbox.stub<Parameters<Policy>, ReturnType<Policy>>();
      const result = await invoke(f, surface, policy);

      expect(result.failure).to.be.instanceOf(Error);
      expect(result.events.some(event => event.type === "message.completed" || event.type === "message.delta")).to.equal(false);
      sinon.assert.notCalled(policy);
      expect(f.submitted).to.have.length(1);
    });

    it(`${surface}: rejects cancellation before the first native request`, async () => {
      const f = fixture();
      const controller = new AbortController();

      controller.abort("run_cancel_requested");

      const policy = sandbox.stub<Parameters<Policy>, ReturnType<Policy>>();
      const result = await invoke(f, surface, policy, { abortSignal: controller.signal });

      expect(result.directResult).to.be.undefined;
      expect(result.events.some(event => event.type === "message.completed")).to.equal(false);
      sinon.assert.notCalled(policy);
      expect(f.submitted).to.have.length(0);
    });

    it(`${surface}: pauses for approval without running final review or another native request`, async () => {
      const f = fixture();

      f.responses[0] = { ...nativeResponse(""), output: [{ type: "function_call", call_id: "gated", name: "requires_approval", arguments: "{}" }] };
      f.evaluateApproval.resolves({ kind: "approval_required", checkpoint: { id: "checkpoint", toolCalls: [] }, approvalRequest: { id: "approval", summary: "Approval", createdAt: new Date(), gatedToolCalls: [] } });

      const policy = sandbox.stub<Parameters<Policy>, ReturnType<Policy>>();
      const result = await invoke(f, surface, policy, { runId: "run" });

      expect(result.failure).to.be.undefined;
      expect(result.directResult?.kind === "approval_required" || result.events.some(event => event.type === "approval.required")).to.equal(true);
      sinon.assert.notCalled(policy);
      sinon.assert.notCalled(f.executor.execute);
      expect(f.submitted).to.have.length(1);
    });
  }

  it("does not review or publish an interrupted candidate stream", async () => {
    const f = fixture();
    const policy = sandbox.stub<Parameters<Policy>, ReturnType<Policy>>();

    f.createStream.callsFake(async () => (async function* () {
      yield { type: "response.output_text.delta", delta: "Partial draft" } as OpenAI.Responses.ResponseStreamEvent;
    })());

    const result = await invoke(f, "stream", policy);

    expect(result.failure).to.be.instanceOf(Error);
    expect(result.events).to.deep.equal([]);
    sinon.assert.notCalled(policy);
  });
});
