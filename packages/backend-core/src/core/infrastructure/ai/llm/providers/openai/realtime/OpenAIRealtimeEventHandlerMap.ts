import { EventHandler } from "../../../base/realtime/EventHandler.js";
import {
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
  ResponseFunctionCallArgumentsDeltaEvent,
  ResponseFunctionCallArgumentsDoneEvent,
  RateLimitsUpdatedEvent,
  ResponseOutputAudioDeltaEvent,
  ResponseOutputAudioDoneEvent,
  ResponseOutputAudioTranscriptDoneEvent,
  ResponseOutputAudioTranscriptDeltaEvent,
  ResponseOutputTextDoneEvent,
  ResponseOutputTextDeltaEvent,
} from "./types.js";

export interface OpenAIRealtimeEventHandlerMap {
  "error": EventHandler<ErrorEvent>;
  "session.created": EventHandler<SessionCreatedEvent>;
  "session.updated": EventHandler<SessionUpdatedEvent>;
  "conversation.created": EventHandler<ConversationCreatedEvent>;
  "input_audio_buffer.committed": EventHandler<InputAudioBufferCommittedEvent>;
  "input_audio_buffer.cleared": EventHandler<InputAudioBufferClearedEvent>;
  "input_audio_buffer.speech_started": EventHandler<InputAudioBufferSpeechStartedEvent>;
  "input_audio_buffer.speech_stopped": EventHandler<InputAudioBufferSpeechStoppedEvent>;
  "conversation.item.added": EventHandler<ConversationItemCreatedEvent>;
  "conversation.item.input_audio_transcription.delta": EventHandler<ConversationItemInputAudioTranscriptionDeltaEvent>;
  "conversation.item.input_audio_transcription.completed": EventHandler<ConversationItemInputAudioTranscriptionCompletedEvent>;
  "conversation.item.input_audio_transcription.failed": EventHandler<ConversationItemInputAudioTranscriptionFailedEvent>;
  "conversation.item.truncated": EventHandler<ConversationItemTruncatedEvent>;
  "conversation.item.deleted": EventHandler<ConversationItemDeletedEvent>;
  "response.created": EventHandler<ResponseCreatedEvent>;
  "response.done": EventHandler<ResponseDoneEvent>;
  "response.output_item.added": EventHandler<ResponseOutputItemAddedEvent>;
  "response.output_item.done": EventHandler<ResponseOutputItemDoneEvent>;
  "response.content_part.added": EventHandler<ResponseContentPartAddedEvent>;
  "response.content_part.done": EventHandler<ResponseContentPartDoneEvent>;
  "response.output_text.delta": EventHandler<ResponseOutputTextDeltaEvent>;
  "response.output_text.done": EventHandler<ResponseOutputTextDoneEvent>;
  "response.text.delta": EventHandler<ResponseOutputTextDeltaEvent>;
  "response.text.done": EventHandler<ResponseOutputTextDoneEvent>;
  "response.audio.delta": EventHandler<ResponseOutputAudioDeltaEvent>;
  "response.audio.done": EventHandler<ResponseOutputAudioDoneEvent>;
  "response.output_audio_transcript.delta": EventHandler<ResponseOutputAudioTranscriptDeltaEvent>;
  "response.output_audio_transcript.done": EventHandler<ResponseOutputAudioTranscriptDoneEvent>;
  'response.audio_transcript.delta': EventHandler<ResponseOutputAudioTranscriptDeltaEvent>;
  'response.audio_transcript.done': EventHandler<ResponseOutputAudioTranscriptDoneEvent>;
  'response.output_audio.delta': EventHandler<ResponseOutputAudioDeltaEvent>;
  'response.output_audio.done': EventHandler<ResponseOutputAudioDoneEvent>;
  "response.function_call_arguments.delta": EventHandler<ResponseFunctionCallArgumentsDeltaEvent>;
  "response.function_call_arguments.done": EventHandler<ResponseFunctionCallArgumentsDoneEvent>;
  "rate_limits.updated": EventHandler<RateLimitsUpdatedEvent>;
}