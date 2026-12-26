import { ContentItem, Message, MessageContentInput, ToolInvocationContentItem } from "./Message.js";
import { RunApprovalCompletedToolCall, RunApprovalJsonValue } from "../runs/RunApproval.js";
import type { ToolArgumentDisplay } from "../tools/ToolArgumentDisplay.js";

export interface BaseEvent {
  code?: string;
  category?: string;
  retryable?: boolean;
  type?: string; // The type of the message chunk (e.g., "text", "image")
  sequence_number?: number; // Sequence number for tracking order in streaming responses
  event?: string; // Event type (e.g., "message.delta", "message.completed")
  error?: any; // Error information if applicable
}

export interface MessageEvent extends BaseEvent {
  delta?: string; // The text delta for the message chunk
  contentItemId?: string; // Stable ID for partial content chunks such as intermediate text
  text?: string; // Current authoritative text for the content item when available
  message?: Message<MessageContentInput>; // The complete pre-persistence message if available
}

export interface ReasoningTextDoneEvent extends BaseEvent {
  contentItemId?: string;
  /** Only set when the adapter received a completed Responses summary. */
  summarySource?: "responses";
  text: string;
}

export interface ToolCallEvent extends BaseEvent {
  tool_name: string; // Name of the tool being called
}

export interface ToolInvocationEvent extends BaseEvent {
  toolInvocation: ToolInvocationContentItem;
}

export interface ApprovalRequiredEvent extends BaseEvent {
  approvalRequestId: string;
  checkpointId: string;
  summary: string;
  createdAt?: string;
  toolInvocations?: ToolInvocationContentItem[];
  contentItems?: ContentItem[];
  gatedToolCalls: Array<{
    providerCallId: string;
    toolName: string;
    toolArgumentsHash?: string;
    summary: string;
    approvalCategory?: string;
    displayArguments?: ToolArgumentDisplay;
    requestedPayloadPreview?: RunApprovalJsonValue;
  }>;
  completedToolCalls?: RunApprovalCompletedToolCall[];
}

export type LLMExecutionEvent = MessageEvent | ToolCallEvent | ToolInvocationEvent | ReasoningTextDoneEvent | ApprovalRequiredEvent;
