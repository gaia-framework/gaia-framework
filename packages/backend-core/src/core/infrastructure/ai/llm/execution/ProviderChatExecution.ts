import { observeChatCompletion } from '../../../services/chat/InferenceObservation.js';
import { hasMediaRetrievalTools } from '../context/MediaRetrievalAvailability.js';
import { mergeAssistantDisplayContentPrefix } from '../../../../domain/models/messages/ContentItemGuards.js';
import type { ContentItem } from '../../../../domain/models/messages/Message.js';
import type { LLMExecutionEvent } from '../../../../domain/models/messages/MessageEvent.js';
import type { LLMInfo } from '../../../../domain/models/llms/LLMInfo.js';
import type { LLMResponse, LLMResponseOptions } from '../../../../domain/ports/ai/llm/LLMProvider.js';
import type { ChatCompletion } from '../../../models/chat/completions/ChatCompletion.js';
import type { ChatCompletionMessageCodec } from '../../../models/chat/completions/ChatCompletionMessageCodec.js';
import type { ChatCompletionRequest } from '../../../models/chat/completions/ChatCompletionRequest.js';
import { ChatCompletionService, restoreChatCompletionContext } from '../../../services/chat/ChatCompletionService.js';
import type { ChatCompletionCanonicalToolTurn } from '../../../services/chat/ChatCompletionService.js';
import { getToolRoundBudget } from '../../../../domain/services/runs/ToolRoundBudget.js';
import { PortableContextAdapter, CONTEXT_SUMMARY_INSTRUCTIONS } from '../context/PortableContextAdapter.js';
import { createChatContextCodec } from '../context/codecs/PortableContextCodecs.js';
import { estimateChatRequestTokens } from '../context/counting/ChatContextTokenEstimator.js';
import { RunContextManagementError } from '../../../../domain/errors/RunContextManagementError.js';
import { chatCompletionUsage } from '../../../services/chat/ProviderRequestUsage.js';
import { contextSummaryOutputCap, providerOutputTokens, reserveContextSummary } from './ModelRequestPolicy.js';
import { withContextOverflowRecovery } from './ContextOverflowRecovery.js';

interface ChatContextMessage {
  role?: string;
  tool_calls?: readonly { id?: string }[] | null;
  tool_call_id?: string | null;
}

export async function prepareProviderSingleCall<T extends ChatContextMessage>(input: {
  messages: readonly T[];
  options: LLMResponseOptions;
  modelInfo?: LLMInfo;
  summaryMessage: (text: string) => T;
  summarize: (messages: readonly T[], maxTokens: number, signal?: AbortSignal) => Promise<string>;
}): Promise<T[]> {
  const { options, modelInfo } = input;
  const session = options.toolExecutionContext?.executionSession;

  if (!session) return [...input.messages];

  const reserved = providerOutputTokens(modelInfo, options.settings?.maxTokens, options.toolExecutionContext);
  const adapter = new PortableContextAdapter(modelInfo?.maxContextLength, reserved,
    createChatContextCodec(input.summaryMessage), {
    countTokens: messages => Promise.resolve(estimateChatRequestTokens({ messages, model: options.model, instructions: options.instructions }, modelInfo?.providerModel)),
    maxSummaryOutputTokens: contextSummaryOutputCap(modelInfo?.maxOutputTokens, reserved, options.toolExecutionContext),
    countSummaryTokens: history => Promise.resolve(estimateChatRequestTokens({ history, instructions: CONTEXT_SUMMARY_INSTRUCTIONS }, modelInfo?.providerModel)),
    summarize: input.summarize,
  });

  return session.prepareRequest({ provider: 'chat_completions', model: options.model, codecVersion: 1 }, input.messages, adapter);
}

export interface ProviderChatExecution<T extends ChatContextMessage> {
  readonly messages: readonly T[];
  readonly options: LLMResponseOptions;
  readonly modelInfo?: LLMInfo;
  readonly request: ChatCompletionRequest<T>;
  readonly codec: ChatCompletionMessageCodec<T>;
  readonly service: ChatCompletionService;
  readonly toMessage: (message: ChatCompletion['choices'][number]['message']) => LLMResponse;
}

/** Keep each provider's native messages and transport while sharing durable boundaries. */
export async function executeProviderChat<T extends ChatContextMessage>(input: ProviderChatExecution<T>): Promise<LLMResponse> {
  for await (const event of executeProviderChatEvents(input)) {
    if (event.type === 'message.completed' && 'message' in event && event.message) return event.message;

    if (event.type === 'approval.required' && 'approvalRequestId' in event) return event;
  }

  throw new Error('Durable provider returned no terminal response.');
}

function providerCompletionEvent(message: LLMResponse, display: ContentItem[]): LLMExecutionEvent {
  if (!('role' in message)) return message;

  return {
    event: 'message.completed',
    type: 'message.completed',
    message: { ...message, content: mergeAssistantDisplayContentPrefix(message.content, display) },
  };
}

export async function* executeProviderChatEvents<T extends ChatContextMessage>(input: ProviderChatExecution<T>): AsyncGenerator<LLMExecutionEvent> {
  const { options, service, codec } = input;
  const display: ContentItem[] = [...(options.assistantContentPrefix ?? [])];
  const context = options.toolExecutionContext!;
  let messages = [...input.messages];
  let tools = options.tools;
  const turns: ChatCompletionCanonicalToolTurn[] = [];

  if (options.approvalResumeCheckpoint) {
    const resumed = await service.resumeToolCompletionResponse(
      options.approvalResumeCheckpoint, options.model, codec, context, options.tools, options.abortSignal,
    );

    if (resumed.kind === 'approval_required') {
      yield resumed.event;

      return;
    }

    messages = restoreChatCompletionContext(messages, resumed.messages, options.approvalResumeCheckpoint, context);
    turns.push(...resumed.continuationTurns);

    tools = resumed.remainingTools ?? tools;
  }

  const baseMessageCount = context?.executionSession ? 0 : input.messages.length;
  const budget = getToolRoundBudget(10, context, turns.length);
  const adapter = createProviderChatContextAdapter({ ...input, toolDefinitions: service.getToolDefinitions(tools) });

  while (true) {
    if (context?.executionSession) {
      messages = await context.executionSession.prepareRequest(
        { provider: 'chat_completions', model: options.model, codecVersion: 1 }, messages, adapter,
      );
    }
    const completion = await withContextOverflowRecovery(context, () => service.getChatCompletion(
      input.request, messages, options.model, tools,
      { ...options.settings, maxTokens: adapter.reservedOutputTokens }, options.abortSignal, context,
    ), reduced => { messages = [...reduced] as T[]; });

    if (!completion.choices[0]?.message.tool_calls?.length) {
      yield providerCompletionEvent(input.toMessage(completion.choices[0].message), display);

      return;
    }

    budget.consume();
    const result = await service.handleApprovalAwareToolCompletionResponse(
      completion, options.model, codec, options.userId, options.conversationId,
      options.abortSignal, context, options.runId, tools, baseMessageCount, turns,
    );

    if (result.kind === 'approval_required') {
      yield result.event;

      return;
    }

    for (const invocation of result.toolInvocationContent ?? []) {
      display.push(invocation);
      yield {
        event: 'message.tool_invocation.updated',
        type: 'message.tool_invocation.updated',
        toolInvocation: invocation
      };
    }

    messages.push(...result.messages);
    turns.push(...result.continuationTurns);
  }
}

export function createProviderChatContextAdapter<T extends ChatContextMessage>(
  input: Pick<ProviderChatExecution<T>, 'options' | 'modelInfo' | 'request' | 'codec'> & { toolDefinitions?: unknown },
): PortableContextAdapter<T> {
  const { options, modelInfo, request, codec } = input;
  const summaryInput = (history: readonly T[]) => [
    codec.createUserMessage(CONTEXT_SUMMARY_INSTRUCTIONS), ...history,
    codec.createUserMessage('Return the historical summary JSON now.'),
  ];
  const reserved = providerOutputTokens(modelInfo, options.settings?.maxTokens, options.toolExecutionContext);

  return new PortableContextAdapter(
    modelInfo?.maxContextLength, reserved,
    createChatContextCodec<T>(text => codec.createAssistantToolCallMessage({ role: 'assistant', content: text })),
    {
      mediaRetrievalAvailable: hasMediaRetrievalTools(input.toolDefinitions),
      countTokens: messages => Promise.resolve(estimateChatRequestTokens({
        messages,
        model: options.model,
        tools: input.toolDefinitions ?? options.tools,
        settings: options.settings
      }, modelInfo?.providerModel)),
      maxSummaryOutputTokens: contextSummaryOutputCap(modelInfo?.maxOutputTokens, reserved, options.toolExecutionContext),
      countSummaryTokens: history => Promise.resolve(estimateChatRequestTokens({ messages: summaryInput(history), model: options.model }, modelInfo?.providerModel)),
      summarize: async (history, maxTokens, signal) => {
        const settle = await reserveContextSummary(maxTokens, options.toolExecutionContext);
        const response = await observeChatCompletion(options.model,
          () => request(summaryInput(history), options.model, [], { ...options.settings, maxTokens }, signal), signal);

        await settle?.(chatCompletionUsage(response.usage));
        const choice = response.choices[0];

        if (choice?.finish_reason !== 'stop' || choice.message.tool_calls?.length) throw new RunContextManagementError('invalid_compaction');

        return choice.message.content ?? '';
      },
    },
  );
}
