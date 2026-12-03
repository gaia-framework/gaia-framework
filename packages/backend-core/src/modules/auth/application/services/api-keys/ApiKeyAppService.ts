import { ApiKey, ApiKeyAuthorizationMode, BotApiKeyCapability } from "../../../domain/models/ApiKey.js";

export interface ApiKeyAppService {
  prepareApiKeyCredential(options: {
    userId: string;
    name: string;
    createdBy: string;
    authorizationMode?: ApiKeyAuthorizationMode;
    capabilities?: BotApiKeyCapability[];
  }): Promise<{ apiKey: ApiKey; secret: string }>;
  createApiKey(options: {
    userId: string;
    name: string;
    createdBy: string;
    authorizationMode?: ApiKeyAuthorizationMode;
    capabilities?: BotApiKeyCapability[];
  }): Promise<{ apiKey: ApiKey; secret: string }>;
  listAllApiKeys(): Promise<{ id: string; name: string; userId: string; createdAt: Date; lastUsedAt?: Date; revokedAt?: Date; authorizationMode: ApiKeyAuthorizationMode; capabilities: BotApiKeyCapability[] }[]>;
  listApiKeys(userId: string): Promise<{ id: string; name: string; createdAt: Date; lastUsedAt?: Date }[]>;
  revokeApiKey(userId: string, keyId: string): Promise<void>;
  findByRawSecret(rawSecret: string): Promise<ApiKey | null>;
  findById(keyId: string): Promise<ApiKey | null>;
  updateLastUsedAt(apiKeyId: string): Promise<void>;
  revokeApiKeyAsAdmin(keyId: string): Promise<void>;
}
