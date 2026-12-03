import type { ApiKeyAuthorizationMode, BotApiKeyCapability } from '../../../domain/models/ApiKey.js';

export interface ApiKeyDto {
  id: string;
  userId: string;
  name: string;
  createdAt: Date;
  lastUsedAt?: Date;
  revokedAt?: Date;
  createdBy?: string;
  authorizationMode: ApiKeyAuthorizationMode;
  capabilities: BotApiKeyCapability[];
}
