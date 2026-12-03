export const EXTERNAL_SOURCE_TO_WEBSOCKET_BOT_PLATFORM = {
  discord: "discord_bot",
  slack: "slack_bot",
  telegram: "telegram_bot",
} as const;

export type SupportedExternalSource = keyof typeof EXTERNAL_SOURCE_TO_WEBSOCKET_BOT_PLATFORM;
export type WebSocketBotPlatform = typeof EXTERNAL_SOURCE_TO_WEBSOCKET_BOT_PLATFORM[SupportedExternalSource];

export function isWebSocketBotPlatform(value: string | undefined): value is WebSocketBotPlatform {
  return value !== undefined
    && Object.values(EXTERNAL_SOURCE_TO_WEBSOCKET_BOT_PLATFORM).includes(value as WebSocketBotPlatform);
}

export function resolveWebSocketBotPlatform(source: string): WebSocketBotPlatform | null {
  return EXTERNAL_SOURCE_TO_WEBSOCKET_BOT_PLATFORM[
    source as SupportedExternalSource
  ] ?? null;
}

export function supportsExternalSourceWebSocketRouting(source: string): source is SupportedExternalSource {
  return resolveWebSocketBotPlatform(source) !== null;
}
