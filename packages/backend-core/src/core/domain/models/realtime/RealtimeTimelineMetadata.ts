export type RealtimeTimelineRole = 'user' | 'assistant' | 'tool' | 'system';

export type RealtimeTimelineKind = 'message' | 'function_call' | 'function_result' | 'audio' | 'system' | 'unknown';

export type RealtimeTimelineStatus = 'provisional' | 'in_progress' | 'completed' | 'interrupted' | 'failed';

export type RealtimeEntryRole = 'user' | 'assistant';

export type RealtimeEntryStatus = 'open' | 'completed' | 'interrupted' | 'failed';

export type RealtimeTurnStatus = 'open' | 'completed' | 'interrupted' | 'failed';

export interface RealtimeTimelineMetadata {
  sessionId: string;
  conversationId?: string;
  itemId: string;
  providerItemId?: string | null;
  providerPreviousItemId?: string | null;
  previousItemId?: string | null;
  parentItemId?: string | null;
  role?: RealtimeTimelineRole | null;
  kind: RealtimeTimelineKind;
  status: RealtimeTimelineStatus;
  contentItemId?: string | null;
  turnId?: string | null;
  turnUserItemId?: string | null;
  entryId?: string | null;
  entryRole?: RealtimeEntryRole | null;
  entryStatus?: RealtimeEntryStatus | null;
  entryIndex?: number | null;
  previousEntryId?: string | null;
  visible?: boolean;
  providerResponseId?: string | null;
  providerOutputIndex?: number | null;
  receivedSequence: number;
}

export interface RealtimeTurnProjection {
  id: string;
  sessionId: string;
  conversationId?: string;
  userItemId?: string | null;
  entryIds: string[];
  timelineItemIds: string[];
  status: RealtimeTurnStatus;
  startedAt: string;
  completedAt?: string | null;
}

export interface RealtimeEntryProjection {
  id: string;
  sessionId: string;
  conversationId?: string;
  turnId?: string | null;
  role: RealtimeEntryRole;
  status: RealtimeEntryStatus;
  entryIndex: number;
  previousEntryId?: string | null;
  firstTimelineItemId?: string | null;
  lastTimelineItemId?: string | null;
  startedAt: string;
  completedAt?: string | null;
}

export function compareRealtimeTimelineMetadata(left: RealtimeTimelineMetadata, right: RealtimeTimelineMetadata): number {
  return left.receivedSequence - right.receivedSequence;
}
