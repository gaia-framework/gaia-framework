import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { ToolInvocationCoordinator } from '../../../../core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';
import type { WebSocketHandlerContext } from '../../base/contexts/WebsocketHandlerContext.js';
import { EmitterMessageHandler } from '../../base/handlers/EmitterMessageHandler.js';

export interface BotDeliveryResponse {
  id: string;
  ok: boolean;
  result?: { outcome: 'delivered' };
  error?: {
    code: string;
    retryable: boolean;
    outcome: 'not_sent' | 'unknown';
  };
}

@injectable()
export class WebSocketBotDeliveryResponseHandler
extends EmitterMessageHandler<WebSocketHandlerContext> {
  constructor(
    @inject(CoreTypes.ToolInvocationCoordinator)
    private readonly coordinator: ToolInvocationCoordinator,
  ) {
    super();
  }

  canHandle(context: WebSocketHandlerContext): boolean {
    return context.socket.route === 'bot';
  }

  async handle(context: WebSocketHandlerContext): Promise<void> {
    const response = this.parseResponse(context.message.data);
    if (!response) return;
    this.coordinator.settle(response.id, true, response, 'bot-delivery');
  }

  private parseResponse(value: unknown): BotDeliveryResponse | null {
    if (!value || typeof value !== 'object' || JSON.stringify(value).length > 16_384) return null;
    const candidate = value as Record<string, unknown>;
    if (typeof candidate.id !== 'string' || candidate.id.length === 0 || candidate.id.length > 160) return null;
    if (candidate.ok === true) {
      const result = candidate.result as Record<string, unknown> | undefined;
      return result?.outcome === 'delivered'
        ? { id: candidate.id, ok: true, result: { outcome: 'delivered' } }
        : null;
    }
    if (candidate.ok !== false) return null;
    const error = candidate.error as Record<string, unknown> | undefined;
    if (!error
      || typeof error.code !== 'string'
      || error.code.length === 0
      || error.code.length > 120
      || typeof error.retryable !== 'boolean'
      || (error.outcome !== 'not_sent' && error.outcome !== 'unknown')) return null;
    return {
      id: candidate.id,
      ok: false,
      error: {
        code: error.code,
        retryable: error.retryable,
        outcome: error.outcome,
      },
    };
  }
}
