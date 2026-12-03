import { SocketWrapper } from "../../../../shared/types/SocketWrapper.js";
import { RealtimeSessionConfig } from "../../../../core/domain/models/speech/RealtimeSessionConfig.js";
import { RealtimeTranslationSessionConfig } from "../../../../core/domain/models/speech/RealtimeTranslationSessionConfig.js";

export interface WebSocketConnectionContext {
  socket: SocketWrapper;
  realtimeConfig?: RealtimeSessionConfig;
  realtimeTranslationConfig?: RealtimeTranslationSessionConfig;
}