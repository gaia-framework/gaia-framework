import type { Message, MessageContentInput } from "../../models/messages/Message.js";
import type {
  ToolExecutionContext,
  ToolWorkingContext,
} from "../../models/tools/ToolExecutionContext.js";

export interface CreateToolExecutionContextInput {
  readonly imageEditSelection?: ToolExecutionContext['imageEditSelection'];
  readonly contextScope?: NonNullable<ToolExecutionContext['contextScope']>;
  readonly selectedFunctionNames?: readonly string[];

  readonly subagentCoordination?: true;
  readonly subagentBudget?: true;
  readonly beforeFirstModelRequest?: () => Promise<void>;
  readonly beforeModelContinuation?: () => Promise<void>;
  readonly onModelUsage?: ToolExecutionContext['onModelUsage'];
  readonly reserveAdditionalModelRequest?: ToolExecutionContext['reserveAdditionalModelRequest'];
  readonly execution?: ToolExecutionContext['execution'];
  readonly executionSession?: ToolExecutionContext['executionSession'];

  readonly firstToolProposal?: ToolExecutionContext['firstToolProposal'];
  readonly ordinaryVoiceReceiptFunctions?: ToolExecutionContext['ordinaryVoiceReceiptFunctions'];
  readonly voiceAnswerOnResume?: ToolExecutionContext['voiceAnswerOnResume'];
  readonly voiceTaskCoordination?: true;
  readonly userId: string;
  readonly runId?: string | null;
  readonly leaseOwnerId?: string | null;
  readonly abortSignal?: AbortSignal | null;
  readonly conversationId?: string | null;
  readonly workingContext?: ToolWorkingContext;
  readonly triggerImageIds?: readonly string[];
  readonly triggerAudioIds?: readonly string[];
  readonly triggerVideoIds?: readonly string[];
  readonly rangeRestrictedMediaIds?: readonly string[];
}

export function resolveToolWorkingContext(
  messages: readonly Message<MessageContentInput>[],
  conversationId?: string | null,
): ToolWorkingContext | undefined {
  const normalizedConversationId = normalizeOptionalIdentifier(conversationId);

  if (!normalizedConversationId) {
    return undefined;
  }

  const eligibleMessages = messages.filter(message => (
    (message.role === "user" || message.role === "assistant")
    && message.content.some(item => (
      item.type !== "intermediate_text"
      && item.type !== "tool_invocation"
      && item.type !== "reasoning_text"
    ))
  ));
  const messageIds: string[] = [];
  const seen = new Set<string>();

  for (const message of eligibleMessages) {
    const messageId = normalizeOptionalIdentifier(message.id);
    const messageConversationId = normalizeOptionalIdentifier(message.conversationId);

    if (!messageId || messageConversationId !== normalizedConversationId) {
      return undefined;
    }

    if (!seen.has(messageId)) {
      seen.add(messageId);
      messageIds.push(messageId);
    }
  }

  return Object.freeze({
    messageIds: Object.freeze(messageIds),
  });
}

export function createToolExecutionContext(
  input: CreateToolExecutionContextInput,
): ToolExecutionContext {
  const userId = input.userId.trim();

  if (!userId) {
    throw new Error("Tool execution context requires a nonblank user ID");
  }

  const runId = normalizeOptionalIdentifier(input.runId);
  const leaseOwnerId = normalizeOptionalIdentifier(input.leaseOwnerId);
  const conversation = createConversationContext(input.conversationId, input.workingContext);

  return Object.freeze({
    userId,
    ...(input.contextScope ? { contextScope: Object.freeze({ ...input.contextScope }) } : {}),
    ...(input.imageEditSelection ? { imageEditSelection: Object.freeze({ ...input.imageEditSelection }) } : {}),
    ...(input.triggerImageIds ? { triggerImageIds: Object.freeze([...input.triggerImageIds]) } : {}),
    ...(input.triggerAudioIds ? { triggerAudioIds: Object.freeze([...input.triggerAudioIds]) } : {}),
    ...(input.triggerVideoIds ? { triggerVideoIds: Object.freeze([...input.triggerVideoIds]) } : {}),
    ...(input.rangeRestrictedMediaIds?.length ? { rangeRestrictedMediaIds: Object.freeze([...input.rangeRestrictedMediaIds]) } : {}),
    ...(input.selectedFunctionNames ? { selectedFunctionNames: Object.freeze([...input.selectedFunctionNames]) } : {}),


    ...(leaseOwnerId ? { leaseOwnerId } : {}),
    ...(input.subagentBudget ? { subagentBudget: input.subagentBudget } : {}),
    ...(input.subagentCoordination ? { subagentCoordination: input.subagentCoordination } : {}),
    ...(input.beforeFirstModelRequest ? { beforeFirstModelRequest: input.beforeFirstModelRequest } : {}),
    ...(input.beforeModelContinuation ? { beforeModelContinuation: input.beforeModelContinuation } : {}),
    ...(input.onModelUsage ? { onModelUsage: input.onModelUsage } : {}),
    ...(input.reserveAdditionalModelRequest ? { reserveAdditionalModelRequest: input.reserveAdditionalModelRequest } : {}),
    ...(input.execution ? { execution: input.execution } : {}),
    ...(input.executionSession ? { executionSession: input.executionSession } : {}),
    ...(runId ? { runId } : {}),
    ...(input.voiceAnswerOnResume ? { voiceAnswerOnResume: input.voiceAnswerOnResume } : {}),
    ...(input.firstToolProposal ? { firstToolProposal: input.firstToolProposal } : {}),
    ...(input.ordinaryVoiceReceiptFunctions ? { ordinaryVoiceReceiptFunctions: Object.freeze({ ...input.ordinaryVoiceReceiptFunctions }) } : {}),
    ...(input.voiceTaskCoordination ? { voiceTaskCoordination: input.voiceTaskCoordination } : {}),
    ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
    ...(conversation ? { conversation } : {}),
  });
}

function createConversationContext(
  identifier: string | null | undefined,
  inputWorkingContext: ToolWorkingContext | undefined,
): ToolExecutionContext['conversation'] {
  const id = normalizeOptionalIdentifier(identifier);

  if (!id) {
    if (inputWorkingContext) {
      throw new Error("Tool working context requires an active conversation");
    }

    return undefined;
  }

  const workingContext = inputWorkingContext ? freezeWorkingContext(inputWorkingContext) : undefined;

  return Object.freeze({
    id,
    ...(workingContext ? { workingContext } : {}),
  });
}

function freezeWorkingContext(context: ToolWorkingContext): ToolWorkingContext {

  const messageIds = context.messageIds.map(messageId => {
    const normalized = messageId.trim();

    if (!normalized) {
      throw new Error("Tool working context requires nonblank message IDs");
    }

    return normalized;
  });

  return Object.freeze({ messageIds: Object.freeze([...new Set(messageIds)]) });
}

function normalizeOptionalIdentifier(value?: string | null): string | undefined {
  const normalized = value?.trim();

  return normalized || undefined;
}
