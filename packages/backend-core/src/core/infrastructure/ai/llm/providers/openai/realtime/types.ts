/**
 * Base interface for all events.
 */
interface BaseEvent {
  event_id: string;
  type: string;
}

/**
 * Represents a tool in the session or response configuration.
 */
interface Tool {
  type: "function";
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, any>;
    required: string[];
  };
}

/**
 * Represents the session configuration.
 */
interface SessionConfig {
  modalities: string[];
  instructions: string;
  voice: string;
  input_audio_format: string;
  output_audio_format: string;
  input_audio_transcription?: {
    enabled: boolean;
    model: string;
  } | null;
  turn_detection: {
    type: string;
    threshold?: number;
    prefix_padding_ms?: number;
    silence_duration_ms?: number;
  };
  tools: Tool[];
  tool_choice: string;
  temperature: number;
  max_output_tokens: number | null;
}

/**
 * Represents a conversation item.
 */
interface ConversationItem {
  id: string;
  object: "realtime.item";
  type: "message" | "function_call" | "function_call_output";
  status: "completed" | "in_progress" | "incomplete";
  role: "user" | "assistant" | "system";
  content: ContentPart[];
  call_id?: string;
  arguments?: string;
  name?: string;
}

/**
 * Represents a content part within a conversation item.
 */
interface ContentPart {
  type: string;
  text?: string;
  audio?: string; // Base64-encoded audio bytes
  transcript?: string | null;
}

/**
 * Represents the response configuration.
 */
interface ResponseConfig {
  modalities: string[];
  instructions: string;
  voice: string;
  output_audio_format: string;
  tools: Tool[];
  tool_choice: string;
  temperature: number;
  max_output_tokens: number | null;
}

/**
 * Represents usage information in a response.
 */
interface Usage {
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
}

interface TranscriptionUsage {
  type: "tokens";
  total_tokens: number;
  input_tokens: number;
  input_token_details: {
    text_tokens: number;
    audio_tokens: number;
  };
  output_tokens: number;
}

/**
 * Represents rate limit information.
 */
interface RateLimitInfo {
  name: string;
  limit: number;
  remaining: number;
  reset_seconds: number;
}

// =======================
// Client Events
// =======================

/**
 * Client Events Discriminated Union
 */
type ClientEvent =
  | SessionUpdateEvent
  | InputAudioBufferAppendEvent
  | InputAudioBufferCommitEvent
  | InputAudioBufferClearEvent
  | ConversationItemCreateEvent
  | ConversationItemTruncateEvent
  | ConversationItemDeleteEvent
  | ResponseCreateEvent
  | ResponseCancelEvent;

/**
 * session.update Event
 */
interface SessionUpdateEvent extends BaseEvent {
  type: "session.update";
  session: SessionConfig;
}

/**
 * input_audio_buffer.append Event
 */
interface InputAudioBufferAppendEvent extends BaseEvent {
  type: "input_audio_buffer.append";
  audio: string; // Base64-encoded audio bytes
}

/**
 * input_audio_buffer.commit Event
 */
interface InputAudioBufferCommitEvent extends BaseEvent {
  type: "input_audio_buffer.commit";
}

/**
 * input_audio_buffer.clear Event
 */
interface InputAudioBufferClearEvent extends BaseEvent {
  type: "input_audio_buffer.clear";
}

/**
 * conversation.item.create Event
 */
interface ConversationItemCreateEvent extends BaseEvent {
  type: "conversation.item.create";
  previous_item_id: string | null;
  item: ConversationItem;
}

/**
 * conversation.item.truncate Event
 */
interface ConversationItemTruncateEvent extends BaseEvent {
  type: "conversation.item.truncate";
  item_id: string;
  content_index: number;
  audio_end_ms: number;
}

/**
 * conversation.item.delete Event
 */
interface ConversationItemDeleteEvent extends BaseEvent {
  type: "conversation.item.delete";
  item_id: string;
}

/**
 * response.create Event
 */
interface ResponseCreateEvent extends BaseEvent {
  type: "response.create";
  response: ResponseConfig;
}

/**
 * response.cancel Event
 */
interface ResponseCancelEvent extends BaseEvent {
  type: "response.cancel";
}

// =======================
// Server Events
// =======================

/**
 * Server Events Discriminated Union
 */
type ServerEvent =
  | ErrorEvent
  | SessionCreatedEvent
  | SessionUpdatedEvent
  | ConversationCreatedEvent
  | InputAudioBufferCommittedEvent
  | InputAudioBufferClearedEvent
  | InputAudioBufferSpeechStartedEvent
  | InputAudioBufferSpeechStoppedEvent
  | ConversationItemCreatedEvent
  | ConversationItemInputAudioTranscriptionDeltaEvent
  | ConversationItemInputAudioTranscriptionCompletedEvent
  | ConversationItemInputAudioTranscriptionFailedEvent
  | ConversationItemTruncatedEvent
  | ConversationItemDeletedEvent
  | ResponseCreatedEvent
  | ResponseDoneEvent
  | ResponseOutputItemAddedEvent
  | ResponseOutputItemDoneEvent
  | ResponseContentPartAddedEvent
  | ResponseContentPartDoneEvent
  | ResponseOutputTextDeltaEvent
  | ResponseOutputTextDoneEvent
  | ResponseOutputAudioTranscriptDeltaEvent
  | ResponseOutputAudioTranscriptDoneEvent
  | ResponseOutputAudioDeltaEvent
  | ResponseOutputAudioDoneEvent
  | ResponseFunctionCallArgumentsDeltaEvent
  | ResponseFunctionCallArgumentsDoneEvent
  | RateLimitsUpdatedEvent;

/**
 * error Event
 */
interface ErrorEvent extends BaseEvent {
  type: "error";
  error: {
    type: string;
    code: string;
    message: string;
    param: string | null;
    event_id: string;
  };
}

/**
 * session.created Event
 */
interface SessionCreatedEvent extends BaseEvent {
  type: "session.created";
  session: {
    id: string;
    object: "realtime.session";
    model: string;
    modalities: string[];
    instructions: string;
    voice: string;
    input_audio_format: string;
    output_audio_format: string;
    input_audio_transcription: {
      enabled: boolean;
      model: string;
    } | null;
    turn_detection: {
      type: string;
      threshold?: number;
      prefix_padding_ms?: number;
      silence_duration_ms?: number;
    };
    tools: Tool[];
    tool_choice: string;
    temperature: number;
    max_output_tokens: number | null;
  };
}

/**
 * session.updated Event
 */
interface SessionUpdatedEvent extends BaseEvent {
  type: "session.updated";
  session: SessionConfig & { id: string; object: "realtime.session"; model: string };
}

/**
 * conversation.created Event
 */
interface ConversationCreatedEvent extends BaseEvent {
  type: "conversation.created";
  conversation: {
    id: string;
    object: "realtime.conversation";
  };
}

/**
 * input_audio_buffer.committed Event
 */
interface InputAudioBufferCommittedEvent extends BaseEvent {
  type: "input_audio_buffer.committed";
  previous_item_id: string;
  item_id: string;
}

/**
 * input_audio_buffer.cleared Event
 */
interface InputAudioBufferClearedEvent extends BaseEvent {
  type: "input_audio_buffer.cleared";
}

/**
 * input_audio_buffer.speech_started Event
 */
interface InputAudioBufferSpeechStartedEvent extends BaseEvent {
  type: "input_audio_buffer.speech_started";
  audio_start_ms: number;
  item_id: string;
}

/**
 * input_audio_buffer.speech_stopped Event
 */
interface InputAudioBufferSpeechStoppedEvent extends BaseEvent {
  type: "input_audio_buffer.speech_stopped";
  audio_end_ms: number;
  item_id: string;
}

/**
 * conversation.item.added Event
 */
interface ConversationItemCreatedEvent extends BaseEvent {
  type: "conversation.item.added";
  previous_item_id: string | null;
  item: ConversationItem;
}

/**
 * conversation.item.input_audio_transcription.delta Event
 */
interface ConversationItemInputAudioTranscriptionDeltaEvent extends BaseEvent {
  type: "conversation.item.input_audio_transcription.delta";
  item_id: string;
  content_index: number;
  delta: string;
}

/**
 * conversation.item.input_audio_transcription.completed Event
 */
interface ConversationItemInputAudioTranscriptionCompletedEvent extends BaseEvent {
  type: "conversation.item.input_audio_transcription.completed";
  item_id: string;
  content_index: number;
  transcript: string;
  usage?: TranscriptionUsage;
}

/**
 * conversation.item.input_audio_transcription.failed Event
 */
interface ConversationItemInputAudioTranscriptionFailedEvent extends BaseEvent {
  type: "conversation.item.input_audio_transcription.failed";
  item_id: string;
  content_index: number;
  error: {
    type: string;
    code: string;
    message: string;
    param: string | null;
  };
}

/**
 * conversation.item.truncated Event
 */
interface ConversationItemTruncatedEvent extends BaseEvent {
  type: "conversation.item.truncated";
  item_id: string;
  content_index: number;
  audio_end_ms: number;
}

/**
 * conversation.item.deleted Event
 */
interface ConversationItemDeletedEvent extends BaseEvent {
  type: "conversation.item.deleted";
  item_id: string;
}

/**
 * response.created Event
 */
interface ResponseCreatedEvent extends BaseEvent {
  type: "response.created";
  response: {
    id: string;
    object: "realtime.response";
    status: "in_progress";
    status_details: any | null;
    output: any[];
    usage: Usage | null;
  };
}

/**
 * response.done Event
 */
interface ResponseDoneEvent extends BaseEvent {
  type: "response.done";
  response: {
    id: string;
    object: "realtime.response";
    status: "completed" | "cancelled" | "failed" | "incomplete";
    status_details: any | null;
    output: ConversationItem[];
    usage: Usage | null;
  };
}

/**
 * response.output_item.added Event
 */
interface ResponseOutputItemAddedEvent extends BaseEvent {
  type: "response.output_item.added";
  response_id: string;
  output_index: number;
  item: ConversationItem;
}

/**
 * response.output_item.done Event
 */
interface ResponseOutputItemDoneEvent extends BaseEvent {
  type: "response.output_item.done";
  response_id: string;
  output_index: number;
  item: ConversationItem;
}

/**
 * response.content_part.added Event
 */
interface ResponseContentPartAddedEvent extends BaseEvent {
  type: "response.content_part.added";
  response_id: string;
  item_id: string;
  output_index: number;
  content_index: number;
  part: ContentPart;
}

/**
 * response.content_part.done Event
 */
interface ResponseContentPartDoneEvent extends BaseEvent {
  type: "response.content_part.done";
  response_id: string;
  item_id: string;
  output_index: number;
  content_index: number;
  part: ContentPart;
}

/**
 * response.output_text.delta Event
 */
interface ResponseOutputTextDeltaEvent extends BaseEvent {
  type: "response.output_text.delta";
  response_id: string;
  item_id: string;
  output_index: number;
  content_index: number;
  delta: string;
}

/**
 * response.output_text.done Event
 */
interface ResponseOutputTextDoneEvent extends BaseEvent {
  type: "response.output_text.done";
  response_id: string;
  item_id: string;
  output_index: number;
  content_index: number;
  text: string;
}

/**
 * response.output_audio_transcript.delta Event
 */
interface ResponseOutputAudioTranscriptDeltaEvent extends BaseEvent {
  type: "response.output_audio_transcript.delta";
  response_id: string;
  item_id: string;
  output_index: number;
  content_index: number;
  delta: string;
}

/**
 * response.output_audio_transcript.done Event
 */
interface ResponseOutputAudioTranscriptDoneEvent extends BaseEvent {
  type: "response.output_audio_transcript.done";
  response_id: string;
  item_id: string;
  output_index: number;
  content_index: number;
  transcript: string;
}

interface ResponseOutputAudioDeltaEvent extends BaseEvent {
  type: "response.output_audio.delta";
  response_id: string;
  item_id: string;
  content_index: number;
  output_index: number;
  delta: string;
}

interface ResponseOutputAudioDoneEvent extends BaseEvent {
  type: "response.output_audio.done";
  response_id: string;
  item_id: string;
  content_index: number;
  output_index: number;
}

/**
 * response.function_call_arguments.delta Event
 */
interface ResponseFunctionCallArgumentsDeltaEvent extends BaseEvent {
  type: "response.function_call_arguments.delta";
  response_id: string;
  item_id: string;
  output_index: number;
  call_id: string;
  delta: string; // JSON string
}

/**
 * response.function_call_arguments.done Event
 */
interface ResponseFunctionCallArgumentsDoneEvent extends BaseEvent {
  type: "response.function_call_arguments.done";
  response_id: string;
  item_id: string;
  output_index: number;
  call_id: string;
  arguments: string; // JSON string
}

/**
 * rate_limits.updated Event
 */
interface RateLimitsUpdatedEvent extends BaseEvent {
  type: "rate_limits.updated";
  rate_limits: RateLimitInfo[];
}

// =======================
// Exported Types
// =======================

export {
  // Client Events
  ClientEvent,
  SessionUpdateEvent,
  InputAudioBufferAppendEvent,
  InputAudioBufferCommitEvent,
  InputAudioBufferClearEvent,
  ConversationItemCreateEvent,
  ConversationItemTruncateEvent,
  ConversationItemDeleteEvent,
  ResponseCreateEvent,
  ResponseCancelEvent,

  // Server Events
  ServerEvent,
  ErrorEvent,
  SessionCreatedEvent,
  SessionUpdatedEvent,
  ConversationCreatedEvent,
  InputAudioBufferCommittedEvent,
  InputAudioBufferClearedEvent,
  InputAudioBufferSpeechStartedEvent,
  InputAudioBufferSpeechStoppedEvent,
  ConversationItemCreatedEvent,
  ConversationItemInputAudioTranscriptionDeltaEvent,
  ConversationItemInputAudioTranscriptionCompletedEvent,
  ConversationItemInputAudioTranscriptionFailedEvent,
  ConversationItemTruncatedEvent,
  ConversationItemDeletedEvent,
  ResponseCreatedEvent,
  ResponseDoneEvent,
  ResponseOutputItemAddedEvent,
  ResponseOutputItemDoneEvent,
  ResponseContentPartAddedEvent,
  ResponseContentPartDoneEvent,
  ResponseOutputTextDeltaEvent,
  ResponseOutputTextDoneEvent,
  ResponseOutputAudioTranscriptDeltaEvent,
  ResponseOutputAudioTranscriptDoneEvent,
  ResponseFunctionCallArgumentsDeltaEvent,
  ResponseFunctionCallArgumentsDoneEvent,
  RateLimitsUpdatedEvent,

  // NEW Server Events
  ResponseOutputAudioDeltaEvent,
  ResponseOutputAudioDoneEvent,

  // Common Interfaces
  BaseEvent,
  Tool,
  SessionConfig,
  ConversationItem,
  ContentPart,
  ResponseConfig,
  Usage,
  TranscriptionUsage,
  RateLimitInfo,
};