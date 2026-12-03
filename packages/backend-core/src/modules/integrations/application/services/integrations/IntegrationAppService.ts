import { IntegrationAuthType } from "../../../../../shared/domain/models/OAuthToken.js";
import { OAuthTokens } from "../../../../../shared/interfaces/OauthTokenStore.js";
import { IntegrationCredentialDto } from "../../dto/IntegrationCredentialDto.js";

export interface IntegrationAppService {
  connectIntegration(
    userId: string,
    provider: string,
    providerAccountId: string,
    providerAccountUsername: string,
    tokens: OAuthTokens & { authType?: string; metadata?: Record<string, any> },
    tempStateKey?: string
  ): Promise<void>;

  connectIntegrationIfAbsent(
    userId: string,
    provider: string,
    providerAccountId: string,
    providerAccountUsername: string,
    tokens: OAuthTokens & { authType?: string; metadata?: Record<string, any> },
  ): Promise<boolean>;

  deleteIntegration(
    userId: string,
    provider: string,
    providerAccountUsername?: string,
    authType?: IntegrationAuthType
  ): Promise<void>;

  listConnectedIntegrations(
    userId: string
  ): Promise<{ integrations: IntegrationCredentialDto[] }>;

  setPrimaryIntegration(userId: string, provider: string, accountId: string): Promise<void>;
}
