import { MessageRole } from '../messages/Message.js';

export interface RealtimeTimelineReplayItem {
  messageId?: string | null;
  role: MessageRole;
  contentItemIds: string[];
  sessionId?: string | null;
  turnId?: string | null;
  entryId?: string | null;
  timelineItemId?: string | null;
  contentItemId?: string | null;
}

export interface RealtimeTimelineReplay {
  items: RealtimeTimelineReplayItem[];
  latest?: RealtimeTimelineReplayItem | null;
}
