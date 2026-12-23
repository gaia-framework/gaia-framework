import type { ConfigService } from '@gaia-framework/config';
import type { ConversationParticipantState } from '../../models/conversation/ConversationParticipantState.js';

export interface ConversationPinChange {
  conversationId: string;
  userId: string;
  pinned: boolean;
  pinRevision: number;
}

export type PinOutcome = 'changed' | 'unchanged' | 'conflict' | 'missing';

export function conversationFeatures(state?: ConversationParticipantState | null, config?: ConfigService) {
  const messagePagingSupported = config?.getOptionalBoolean('conversationNavigation.paging') !== false;
  if (config?.getOptionalBoolean('conversationNavigation.pins') === false) return { messagePagingSupported };
  return {
    pinnedAt: state?.pinnedAt == null ? null : new Date(state.pinnedAt).toISOString(),
    pinRevision: Number(state?.pinRevision ?? 0),
    messagePagingSupported,
  };
}
