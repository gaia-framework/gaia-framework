import type { WebSocketBotPlatform } from './WebSocketBotPlatformResolver.js';

export function createBotDeliveryTargetId(
  serviceUserId: string,
  platform: WebSocketBotPlatform,
): string {
  return `${serviceUserId}:${platform}`;
}
