import type { ImageEditSelectionPreview, MessageRole, MessageVoiceMetadata, ToolInvocationDisplayValue, ToolInvocationStatus } from "../../../../domain/models/messages/Message.js";
import type { PendingRunApproval } from "../../../../domain/models/runs/RunApproval.js";
import type { MessageWebSources } from '../../../../domain/models/messages/MessageWebSources.js';

export interface TextContentItemDto {
  type: 'text' | 'reasoning_text';
  contentItemId?: string;
  text: string;
}

export interface IntermediateTextContentItemDto {
  type: 'intermediate_text';
  contentItemId?: string;
  text: string;
}

export interface ToolInvocationContentItemDto {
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

export interface ImageContentItemDto {
  type: 'image';
  editSelection?: ImageEditSelectionPreview;
  mediaId: string;
  url: string;
  urlExpiresAt: string;
  contentItemId?: string;
}

export interface VideoContentItemDto {
  type: 'video';
  mediaId: string;
  url: string;
  urlExpiresAt: string;
  contentItemId?: string;
}

export interface AudioContentItemDto {
  type: 'audio';
  mediaId: string;
  url: string;
  urlExpiresAt: string;
  contentItemId?: string;
}

export interface DocumentContentItemDto {
  type: 'document';
  mediaId: string;
  url: string;
  urlExpiresAt: string;
  contentItemId?: string;
}

export interface FileContentItemDto {
  type: 'file';
  mediaId: string;
  url: string;
  urlExpiresAt: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  contentItemId?: string;
}

export type ContentItemDto = TextContentItemDto | IntermediateTextContentItemDto | ToolInvocationContentItemDto | ImageContentItemDto | AudioContentItemDto | VideoContentItemDto | DocumentContentItemDto | FileContentItemDto;

export interface MessageRealtimeMetadataDto {
  source?: {
    sessionId?: string | null;
    turnId?: string | null;
    entryId?: string | null;
    timelineItemId?: string | null;
    contentItemId?: string | null;
  } | null;
}

export interface MessageDto {
  id?: string;
  sequence?: number;
  role: MessageRole;
  content: ContentItemDto[];
  timestamp?: Date;
  conversationId?: string | null;
  userId?: string;
  realtime?: MessageRealtimeMetadataDto | null;
  voice?: MessageVoiceMetadata | null;
  conversationSources?: Array<{ conversationId: string; messageId: string; title: string; timestamp?: string }>;
  webSources?: MessageWebSources;
}
