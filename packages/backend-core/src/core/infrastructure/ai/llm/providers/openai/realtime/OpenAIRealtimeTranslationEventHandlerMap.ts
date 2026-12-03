import { EventHandler } from "../../../base/realtime/EventHandler.js";
import { OpenAIRealtimeTranslationServerEvent } from "./OpenAIRealtimeTranslationTypes.js";

export interface OpenAIRealtimeTranslationEventHandlerMap {
  "error": EventHandler<OpenAIRealtimeTranslationServerEvent>;
  "session.created": EventHandler<OpenAIRealtimeTranslationServerEvent>;
  "session.updated": EventHandler<OpenAIRealtimeTranslationServerEvent>;
  "session.input_transcript.delta": EventHandler<OpenAIRealtimeTranslationServerEvent>;
  "session.input_transcript.done": EventHandler<OpenAIRealtimeTranslationServerEvent>;
  "session.output_transcript.delta": EventHandler<OpenAIRealtimeTranslationServerEvent>;
  "session.output_transcript.done": EventHandler<OpenAIRealtimeTranslationServerEvent>;
  "session.output_audio.delta": EventHandler<OpenAIRealtimeTranslationServerEvent>;
  "session.output_audio.done": EventHandler<OpenAIRealtimeTranslationServerEvent>;
}