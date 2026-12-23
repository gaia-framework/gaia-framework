import type { MessageRole } from "../../types";
import type { PendingRunApproval } from "../../clients/RunsClient";

export interface TextContentItem {
  type: 'text' | 'reasoning_text';
  contentItemId?: string;
  text: string;
}

export interface IntermediateTextContentItem {
  type: 'intermediate_text';
  contentItemId?: string;
  text: string;
}

export interface ToolInvocationContentItem {
  type: 'tool_invocation';
  toolInvocationId: string;
  contentItemId?: string;
  toolId: string;
  functionName: string;
  status: 'started' | 'requires_approval' | 'approved' | 'denied' | 'executing' | 'rejected' | 'completed' | 'failed' | 'cancelled';
  displayArguments?: unknown;
  displayResult?: unknown;
  pendingApproval?: PendingRunApproval;
}

export type MessageMediaType = 'image' | 'audio' | 'video' | 'document' | 'file';

interface MessageMediaInputBase {
  type: MessageMediaType;
  contentItemId?: string;
}

export type MessageMediaInput = MessageMediaInputBase & (
  | { mediaId: string; url?: never }
  | { url: string; mediaId?: never }
);

export interface MessageMediaContentItem {
  type: MessageMediaType;
  /** Present on the source image of a painted user edit. The mask URL expires like the source URL. */
  editSelection?: { maskMediaId: string; maskUrl: string; maskUrlExpiresAt: string };
  contentItemId?: string;
  mediaId: string;
  url: string;
  urlExpiresAt: string;
  fileName?: string;
  mimeType?: string;
  fileSize?: number;
}

export type MessageContentInput = TextContentItem | IntermediateTextContentItem | MessageMediaInput;

export type MessageContentItem = TextContentItem | IntermediateTextContentItem | ToolInvocationContentItem | MessageMediaContentItem;

export interface MessageRealtimeMetadata {
  source?: {
    sessionId?: string | null;
    turnId?: string | null;
    entryId?: string | null;
    timelineItemId?: string | null;
    contentItemId?: string | null;
  } | null;
}

export interface MessageWebSource {
  sourceRef: string;
  toolInvocationId: string;
  url: string;
  title?: string;
  /** Optional provider-supplied decoration; clients may fall back to a globe. */
  faviconUrl?: string;
  observedKind: 'search_result' | 'extracted_page';
  observedAt: string;
  citedInAnswer: boolean;
}

/** Saved retrieval observations associated with this message. */
export interface MessageWebSources {
  version: 1;
  entries: MessageWebSource[];
}

export interface MessagePageQuery {
  limit?: number;
  before?: string;
  after?: string;
  aroundMessageId?: string;
  sourceConversationId?: string;
  answerMessageId?: string;
  includeIntermediate?: boolean;
}

export interface MessagePage {
  messages: Array<Omit<MessageRecord, 'model'> & { model?: string }>;
  olderCursor: string | null;
  newerCursor: string | null;
  latestMessageSequence: number | null;
  atLatest: boolean;
}

export interface MessageRecord {
  sequence?: number;
  id?: string;
  model: string;
  content: MessageContentItem[];
  role: MessageRole;
  timestamp?: Date;
  conversationId?: string;
  realtime?: MessageRealtimeMetadata | null;
  conversationSources?: Array<{ conversationId: string; messageId: string; title: string; timestamp?: string }>;
  webSources?: MessageWebSources;
  voice?: {
    sessionId: string;
    kind: 'spoken' | 'task_result';
    taskId?: string;
    contextRevision?: number
  } | null;
}
