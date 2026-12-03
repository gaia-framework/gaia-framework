import type {
  ApiKeyAuthorizationMode,
  BotApiKeyCapability,
} from '../../../../shared/types/BotServiceAuthority.js';

export {
  API_KEY_AUTHORIZATION_MODES,
  BOT_API_KEY_CAPABILITIES,
} from '../../../../shared/types/BotServiceAuthority.js';
export type {
  ApiKeyAuthorizationMode,
  BotApiKeyCapability,
} from '../../../../shared/types/BotServiceAuthority.js';

export interface ApiKey {
  id: string;
  userId: string;
  name: string;
  hashedSecret: string;
  createdAt: Date;
  lastUsedAt?: Date;
  revokedAt?: Date;
  createdBy?: string;
  authorizationMode?: ApiKeyAuthorizationMode;
  capabilities?: BotApiKeyCapability[];
}

export type ApiKeyCreate = Omit<ApiKey, 'id'> & { id?: string };
