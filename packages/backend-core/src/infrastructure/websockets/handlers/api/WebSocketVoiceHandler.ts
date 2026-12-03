import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { VoiceSessionAppService } from '../../../../core/application/services/voice/session/VoiceSessionAppService.js';
import { VoiceSessionCommandSchema } from '../../../../core/infrastructure/api/v1/requests/voice/VoiceSessionCommandSchema.js';
import type { WebSocketHandlerContext } from '../../base/contexts/WebsocketHandlerContext.js';
import type { MessageHandler } from '../../base/handlers/MessageHandler.js';
import { AppError } from '../../../../shared/types/errorTypes.js';

@injectable()
export class WebSocketVoiceHandler implements MessageHandler<WebSocketHandlerContext> {
  constructor(@inject(CoreTypes.VoiceSessionAppServiceFactory) private readonly resolveSessions: () => VoiceSessionAppService) {}

  canHandle(context: WebSocketHandlerContext): boolean {
    return context.socket.route === 'live';
  }

  async handle(context: WebSocketHandlerContext): Promise<void> {
    try {
      const sessions = this.resolveSessions();

      if (context.messageType === 'audio') {
        sessions.audio(context.connectionId, context.socket.userId, context.message.data as Uint8Array);

        return;
      }

      const command = VoiceSessionCommandSchema.parse(context.message.data);

      if (command.type === 'voice.session.configure')
        await sessions.configure(context.connectionId,
          context.socket.userId, command, event => context.socket.send(JSON.stringify(event)));
      else
        await sessions.command(context.connectionId, context.socket.userId, command);
    } catch (error) {
      const input = context.message.data as { type?: string; id?: string } | undefined;
      const fatal = context.messageType === 'audio' || input?.type === 'voice.session.configure';
      const payload = {
        code: error instanceof AppError ? error.code : 'voice_invalid_command',
        message: error instanceof AppError && error.statusCode < 500 ? error.message : 'The voice command could not be accepted.',
        fatal,
      };
      const commandId = typeof input?.id === 'string' && input.id.length <= 128 ? input.id : undefined;

      if (!this.resolveSessions().reportError(context.connectionId, payload, commandId)) {
        context.socket.send(JSON.stringify({
          version: 1,
          type: 'voice.error',
          commandId,
          payload
        }));
      }

      if (fatal)
        context.socket.close(1008, 'Voice request rejected');
    }
  }
}
