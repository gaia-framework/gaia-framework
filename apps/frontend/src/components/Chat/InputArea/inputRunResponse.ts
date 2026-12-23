import type { useMessages } from '../../../hooks/useMessages';
import type { useConversation } from '../../../hooks/useConversation';
import type { useRunActivity } from '../../../hooks/useRunActivity';
import type { RunChatStreamResponse } from '../../../services/RunChatService';
import type { MessageContentItem } from '../../../types';
import { hasViewableWebSources } from '../../../utils/messageWebSources';
import { createRunFailureNotice, formatStoppedOutput, getRunResponseMetadata } from '../../../utils/runMessageUtils';

export interface RunResponseState {
  conversationId: string;
  currentRunId: string;
  streamedText: string;
  completedMessageContent?: MessageContentItem[];
  completedMessageId?: string;
  retryDraft?: string;
}

export type RunResponseActions = Pick<ReturnType<typeof useMessages>,
  'completeStreamingAssistantMessage' | 'markRunAssistantMessageIncomplete'>
  & Required<Pick<ReturnType<typeof useMessages>, 'discardStreamingAssistantMessage' | 'addRunFailure'>>
  & Pick<ReturnType<typeof useConversation>, 'markConversationActivity'>
  & Pick<ReturnType<typeof useRunActivity>, 'clearPendingRun' | 'setPendingRunApproval'>;

const textContent = (text: string): MessageContentItem[] => [{ type: 'text', contentItemId: 'gaia_text_1', text }];

function completeResponse(
  response: RunChatStreamResponse,
  state: RunResponseState,
  actions: RunResponseActions,
  content: MessageContentItem[],
  isIncomplete = false,
) {
  actions.completeStreamingAssistantMessage(content, state.conversationId, {
    messageId: response.resultMessageId ?? state.completedMessageId,
    ...(state.currentRunId ? { runId: state.currentRunId } : {}),
    ...getRunResponseMetadata(response),
    ...(typeof response.result?.message?.sequence === 'number' ? { sequence: response.result.message.sequence } : {}),
    ...(isIncomplete ? { isIncomplete: true } : {}),
  });
}

export function reconcileRunStreamError(error: unknown, state: RunResponseState, actions: RunResponseActions) {
  if (state.completedMessageContent?.length) {
    actions.markRunAssistantMessageIncomplete(state.conversationId, state.currentRunId, state.completedMessageId);
  } else if (state.streamedText.trim()) {
    actions.completeStreamingAssistantMessage(textContent(state.streamedText), state.conversationId, { isIncomplete: true });
  } else {
    actions.discardStreamingAssistantMessage(state.conversationId);
  }

  actions.addRunFailure(state.conversationId, createRunFailureNotice(
    state.currentRunId || `run-start-${Date.now()}`, error, state.retryDraft,
  ));
}

function reconcileFailedResponse(
  response: RunChatStreamResponse,
  state: RunResponseState,
  actions: RunResponseActions,
  displayContent: MessageContentItem[],
  hasSources: boolean,
) {
  const partialText = state.streamedText || response.text;

  if (state.completedMessageContent?.length && !displayContent.length && !hasSources) {
    actions.markRunAssistantMessageIncomplete(state.conversationId, response.runId, response.resultMessageId ?? state.completedMessageId);
  } else if (displayContent.length > 0 || hasSources) {
    completeResponse(response, state, actions, displayContent, true);
  } else if (partialText.trim()) {
    actions.completeStreamingAssistantMessage(textContent(partialText), state.conversationId, { isIncomplete: true });
  } else {
    actions.discardStreamingAssistantMessage(state.conversationId);
  }

  actions.addRunFailure(state.conversationId, createRunFailureNotice(
    response.runId, response.terminalPayload ?? response.result ?? {}, state.retryDraft,
  ));
}

function reconcileFallbackResponse(
  response: RunChatStreamResponse,
  state: RunResponseState,
  actions: RunResponseActions,
  displayContent: MessageContentItem[],
  hasSources: boolean,
) {
  if (response.finalStatus === 'waiting_for_approval') {
    if (response.pendingApproval) {
      actions.setPendingRunApproval(state.conversationId, response.runId, response.pendingApproval);
    }

    return;
  }

  const text = response.text || state.streamedText;

  if (response.finalStatus === 'completed') {
    completeResponse(response, state, actions, textContent(text || 'No assistant message returned.'));
  } else if (response.finalStatus === 'cancelled') {
    if (!displayContent.length && !hasSources && !text.trim()) {
      actions.discardStreamingAssistantMessage(state.conversationId);

      return;
    }

    completeResponse(response, state, actions,
      displayContent.length || hasSources ? displayContent : textContent(formatStoppedOutput(text)));
  } else {
    return;
  }

  actions.markConversationActivity(state.conversationId, 'assistant_message', undefined, response.result?.message?.sequence);
}

function reconcileCompletedResponse(
  response: RunChatStreamResponse,
  state: RunResponseState,
  actions: RunResponseActions,
  displayContent: MessageContentItem[],
  hasSources: boolean,
) {
  if (!displayContent.length && !hasSources) {
    actions.discardStreamingAssistantMessage(state.conversationId);

    return;
  }

  completeResponse(response, state, actions, displayContent);
  actions.markConversationActivity(state.conversationId, 'assistant_message', undefined, response.result?.message?.sequence);
}

export function reconcileRunChatResponse(
  response: RunChatStreamResponse,
  state: RunResponseState,
  actions: RunResponseActions,
  getDisplayContent: (content: MessageContentItem[]) => MessageContentItem[],
) {
  const sequence = response.result?.message?.sequence;

  if (sequence !== undefined && sequence !== null) {
    actions.markConversationActivity(state.conversationId, 'assistant_message', undefined, sequence);
  }

  const displayContent = getDisplayContent(response.content);
  const metadata = getRunResponseMetadata(response);
  const hasSources = hasViewableWebSources(metadata) || Boolean(metadata.conversationSources?.length);

  if (response.finalStatus === 'failed' || response.finalStatus === 'error') {
    reconcileFailedResponse(response, state, actions, displayContent, hasSources);
  } else if (response.finalStatus === 'completed' && (response.content.length > 0 || hasSources)) {
    reconcileCompletedResponse(response, state, actions, displayContent, hasSources);
  } else if (!state.completedMessageContent?.length || response.result?.message || response.webSources || response.conversationSources?.length) {
    reconcileFallbackResponse(response, state, actions, displayContent, hasSources);
  }

  if (response.finalStatus !== 'waiting_for_approval') {
    actions.clearPendingRun(state.conversationId, { runId: response.runId });
  }
}
