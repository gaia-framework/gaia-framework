export const API_KEY_AUTHORIZATION_MODES = ['full', 'scoped'] as const;
export type ApiKeyAuthorizationMode = typeof API_KEY_AUTHORIZATION_MODES[number];

export const BOT_API_KEY_CAPABILITIES = [
  'bot:exchange-external-user',
  'bot:create-link-token',
  'bot:create-unlink-token',
  'bot:receive-deliveries',
] as const;
export type BotApiKeyCapability = typeof BOT_API_KEY_CAPABILITIES[number];

export const BOT_EXTERNAL_IDENTITY_PROVIDERS = ['discord', 'slack', 'telegram'] as const;
export type BotExternalIdentityProvider = typeof BOT_EXTERNAL_IDENTITY_PROVIDERS[number];
