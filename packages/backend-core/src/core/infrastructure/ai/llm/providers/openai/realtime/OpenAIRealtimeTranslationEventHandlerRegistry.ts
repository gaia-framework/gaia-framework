import { LoggerService } from "../../../../../../domain/ports/services/LoggerService.js";
import { WebSocketErrorPayload, WebSocketResponsePayload } from "../../../../../../../shared/types/WebSocketEventPayload.js";
import { EventDispatcher } from "../../../base/realtime/RealtimeEventDispatcher.js";
import { OpenAIRealtimeTranslationEventHandlerMap } from "./OpenAIRealtimeTranslationEventHandlerMap.js";
import { OpenAIRealtimeTranslationServerEvent } from "./OpenAIRealtimeTranslationTypes.js";

export class OpenAIRealtimeTranslationEventHandlerRegistry {
  constructor(
    private readonly dispatcher: EventDispatcher<OpenAIRealtimeTranslationEventHandlerMap, OpenAIRealtimeTranslationServerEvent>,
    private readonly loggerService: LoggerService,
    private readonly emitResponse: (payload: WebSocketResponsePayload) => void,
    private readonly emitError: (payload: WebSocketErrorPayload) => void,
  ) {}

  public register(): void {
    this.dispatcher.on("error", this.handleError.bind(this));
    this.dispatcher.on("session.created", this.forwardProviderEvent.bind(this));
    this.dispatcher.on("session.updated", this.forwardProviderEvent.bind(this));
    this.dispatcher.on("session.input_transcript.delta", this.handleInputTranscriptDelta.bind(this));
    this.dispatcher.on("session.input_transcript.done", this.handleInputTranscriptDone.bind(this));
    this.dispatcher.on("session.output_transcript.delta", this.handleOutputTranscriptDelta.bind(this));
    this.dispatcher.on("session.output_transcript.done", this.handleOutputTranscriptDone.bind(this));
    this.dispatcher.on("session.output_audio.delta", this.handleOutputAudioDelta.bind(this));
    this.dispatcher.on("session.output_audio.done", this.handleOutputAudioDone.bind(this));
    this.dispatcher.onUnhandled(this.forwardUnhandledProviderEvent.bind(this));
  }

  private async handleError(event: OpenAIRealtimeTranslationServerEvent, connectionId: string): Promise<void> {
    this.loggerService.error(`OpenAI realtime translation error for connectionId=${connectionId}: ${JSON.stringify(event.error ?? event)}`);
    this.emitError({ connectionId, error: event.error ?? event });
  }

  private async forwardProviderEvent(event: OpenAIRealtimeTranslationServerEvent, connectionId: string): Promise<void> {
    this.emitResponse({ connectionId, data: event });
  }

  private async handleInputTranscriptDelta(event: OpenAIRealtimeTranslationServerEvent, connectionId: string): Promise<void> {
    this.emitNormalizedResponse(connectionId, event, "realtime.translation.input_transcript.delta");
  }

  private async handleInputTranscriptDone(event: OpenAIRealtimeTranslationServerEvent, connectionId: string): Promise<void> {
    this.emitNormalizedResponse(connectionId, event, "realtime.translation.input_transcript.done");
  }

  private async handleOutputTranscriptDelta(event: OpenAIRealtimeTranslationServerEvent, connectionId: string): Promise<void> {
    this.emitNormalizedResponse(connectionId, event, "realtime.translation.output_transcript.delta");
  }

  private async handleOutputTranscriptDone(event: OpenAIRealtimeTranslationServerEvent, connectionId: string): Promise<void> {
    this.emitNormalizedResponse(connectionId, event, "realtime.translation.output_transcript.done");
  }

  private async handleOutputAudioDelta(event: OpenAIRealtimeTranslationServerEvent, connectionId: string): Promise<void> {
    this.emitNormalizedResponse(connectionId, event, "realtime.translation.output_audio.delta");
  }

  private async handleOutputAudioDone(event: OpenAIRealtimeTranslationServerEvent, connectionId: string): Promise<void> {
    this.emitNormalizedResponse(connectionId, event, "realtime.translation.output_audio.done");
  }

  private async forwardUnhandledProviderEvent(event: OpenAIRealtimeTranslationServerEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Forwarding unhandled OpenAI realtime translation event type=${event.type ?? 'unknown'} connectionId=${connectionId}`);
    this.emitNormalizedResponse(connectionId, event, "realtime.translation.unhandled_provider_event");
  }

  private emitNormalizedResponse(
    connectionId: string,
    event: OpenAIRealtimeTranslationServerEvent,
    type: string,
  ): void {
    this.emitResponse({
      connectionId,
      data: {
        ...event,
        type,
        providerEventType: event.type,
      },
    });
  }
}