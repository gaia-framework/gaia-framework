import type { PendingRunApproval } from "../runs/RunApproval.js";
import type { MessageWebSources } from './MessageWebSources.js';

export type MessageRole = 'user' | 'system' | 'assistant';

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

export type ToolInvocationStatus =
  | 'started'
  | 'requires_approval'
  | 'approved'
  | 'denied'
  | 'executing'
  | 'rejected'
  | 'cancelled'
  | 'completed'
  | 'failed';

export interface ToolInvocationDisplayValue {
  value: unknown;
  redactions?: Array<{
    path: string;
    reason: string;
  }>;
  collapsed?: Array<{
    path: string;
    label?: string;
    reason: string;
  }>;
}

export interface ToolInvocationContentItem {
  type: 'tool_invocation';
  toolInvocationId: string;
  contentItemId?: string;
  toolId: string;
  functionName: string;
  status: ToolInvocationStatus;
  displayArguments?: ToolInvocationDisplayValue;
  displayResult?: ToolInvocationDisplayValue;
  pendingApproval?: PendingRunApproval;
}

export interface ImageContentItem {
  type: 'image';
  mediaId: string;
  /** Trusted display annotation on the originating user message. */
  editMaskMediaId?: string;
  contentItemId?: string;
}

export interface VideoContentItem {
  type: 'video';
  mediaId: string;
  contentItemId?: string;
}

export interface AudioContentItem {
  type: 'audio';
  mediaId: string;
  contentItemId?: string;
}

export interface DocumentContentItem {
  type: 'document';
  mediaId: string;
  contentItemId?: string;
}

export interface FileContentItem {
  type: 'file';
  mediaId: string;
  contentItemId?: string;
}

export interface ImageEditSelectionPreview {
  maskMediaId: string;
  maskUrl: string;
  maskUrlExpiresAt: string;
}

export interface ResolvedImageContentItem {
  type: 'image';
  url: string;
  editSelection?: ImageEditSelectionPreview;
  mediaId?: string;
  urlExpiresAt?: string;
  contentItemId?: string;
}

export interface ResolvedVideoContentItem {
  type: 'video';
  url: Uint8Array | string;
  mediaId?: string;
  urlExpiresAt?: string;
  contentItemId?: string;
}

export interface ResolvedAudioContentItem {
  type: 'audio';
  url: Uint8Array | string;
  mediaId?: string;
  urlExpiresAt?: string;
  contentItemId?: string;
}

export interface ResolvedDocumentContentItem {
  type: 'document';
  url: string;
  mediaId?: string;
  urlExpiresAt?: string;
  contentItemId?: string;
}

export interface ResolvedFileContentItem {
  type: 'file';
  mediaId: string;
  url: string;
  urlExpiresAt?: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  contentItemId?: string;
}

export type MediaContentItem = ImageContentItem | VideoContentItem | AudioContentItem | DocumentContentItem | FileContentItem;

export type ResolvedMediaContentItem =
  | ResolvedImageContentItem
  | ResolvedVideoContentItem
  | ResolvedAudioContentItem
  | ResolvedDocumentContentItem
  | ResolvedFileContentItem;

export type NonMediaContentItem = TextContentItem | IntermediateTextContentItem | ToolInvocationContentItem;

export type ContentItem = NonMediaContentItem | MediaContentItem;

// Authorized on hydration, read on demand by adapters with native video references.
export type DeferredVideoInput = VideoContentItem & { url?: never; sourceBytes?: number };

export type DeferredAudioInput = AudioContentItem & { url?: never; durationSeconds?: number };

export type LLMInputContentItem = NonMediaContentItem | ResolvedMediaContentItem | DeferredVideoInput | DeferredAudioInput;

export type PersistableContentItem = ContentItem | ResolvedMediaContentItem;

export type MessageContentInput = NonMediaContentItem | MediaContentItem | ResolvedMediaContentItem;

export interface MessageRealtimeMetadata {
  source?: {
    sessionId?: string | null;
    turnId?: string | null;
    entryId?: string | null;
    timelineItemId?: string | null;
    contentItemId?: string | null;
  } | null;
}

export interface MessageVoiceMetadata {
  sessionId: string;
  kind: 'spoken' | 'task_result';
  taskId?: string;
  contextRevision?: number;
}

/**
 * Represents a stored message in the system.
 * 
 * Used for persistence and domain-level workflows, typically as part of a conversation.
 */
export interface Message<TContent extends MessageContentInput = ContentItem> {
  id?: string;
  sequence?: number;
  role: MessageRole;
  content: TContent[];
  timestamp?: Date;
  conversationId?: string | null;
  realtime?: MessageRealtimeMetadata | null;
  voice?: MessageVoiceMetadata | null;
  conversationSources?: Array<{ conversationId: string; messageId: string; title: string; timestamp?: string }>;
  webSources?: MessageWebSources;
}
