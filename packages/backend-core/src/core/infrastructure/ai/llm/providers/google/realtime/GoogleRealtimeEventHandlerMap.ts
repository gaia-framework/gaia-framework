import { EventHandler } from "../../../base/realtime/EventHandler.js";
import { ToolCallCancellationEvent, ServerContentEvent, ToolCallEvent, SetupCompleteEvent } from "./types.js";

export interface GoogleRealtimeEventHandlerMap {
  "error": EventHandler<any>;
  "setupComplete": EventHandler<SetupCompleteEvent>;
  "serverContent": EventHandler<ServerContentEvent>;
  "toolCall": EventHandler<ToolCallEvent>;
  "toolCallCancellation": EventHandler<ToolCallCancellationEvent>;
}