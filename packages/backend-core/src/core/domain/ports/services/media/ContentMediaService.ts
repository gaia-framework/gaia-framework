import type {
  ContentItem,
  LLMInputContentItem,
  MediaContentItem,
  MessageContentInput,
  ToolInvocationDisplayValue,
} from "../../../models/messages/Message.js";
import type { MediaType } from "../../../models/media/Media.js";

export type ContentMediaResolutionPurpose = "delivery" | "model_input";

export interface ContentMediaContext {
  userId: string;
  conversationId?: string | null;
  runId?: string | null;
  messageId?: string | null;
  /** An owning record will register this media atomically after upload. */
  requiresReference?: boolean;
  scope: string;
  required?: boolean;
  origin?: "uploaded" | "generated" | "conversation_attachment" | "connected_device" | "tool_output" | "realtime_audio" | "workspace_artifact";
  listed?: boolean;
  /** Request-specific cap for a referenced MP4. Inline input limits still apply. */
  maxAudioUploadBytes?: number;
  audioEndSeconds?: number;
  maxVideoUploadBytes?: number;
  /** Byte limit for provider-generated video buffers. User inputs retain their input limit. */
  maximumGeneratedVideoBytes?: number;
  abortSignal?: AbortSignal;
}

export interface BinaryMediaInput {
  type: MediaType;
  data: Uint8Array;
  mimeType: string;
  contentItemId?: string;
}

export interface ContentMediaService {
  storeContentMedia(content: MessageContentInput[], context: ContentMediaContext): Promise<ContentItem[]>;
  storeBinaryMedia(input: BinaryMediaInput, context: ContentMediaContext): Promise<MediaContentItem>;
  resolveContentMedia(content: ContentItem[], purpose: ContentMediaResolutionPurpose, userId?: string, videoMode?: 'defer' | 'history'): Promise<LLMInputContentItem[]>;
  stageChatMedia?(mediaId: string, userId: string, type: 'audio' | 'video', path: string, signal?: AbortSignal, maxBytes?: number): Promise<{ mimeType: string; size: number }>;
  readChatVideo?(mediaId: string, userId: string, signal?: AbortSignal): Promise<Uint8Array>;
  storeStructuredMedia(value: unknown, context: ContentMediaContext): Promise<unknown>;
  resolveStructuredMedia(value: unknown, purpose: ContentMediaResolutionPurpose, userId?: string): Promise<unknown>;
  storeDisplayMedia(
    display: ToolInvocationDisplayValue | undefined,
    context: ContentMediaContext,
  ): Promise<ToolInvocationDisplayValue | undefined>;
  resolveDisplayMedia(
    display: ToolInvocationDisplayValue | undefined,
    purpose?: ContentMediaResolutionPurpose,
    userId?: string,
  ): Promise<ToolInvocationDisplayValue | undefined>;
  assertDurableContent(content: ContentItem[]): void;
  assertDurableStructuredMedia(value: unknown): void;
}
