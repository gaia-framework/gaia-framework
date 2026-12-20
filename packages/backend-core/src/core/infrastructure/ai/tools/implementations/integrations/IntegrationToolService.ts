import { requireGenericProvider } from "../../../../../../shared/integrations/personalMcpProviders.js";
import { injectable, inject, optional } from "inversify";
import { OAuthTokenStore } from "../../../../../../shared/interfaces/OauthTokenStore.js";
import { SharedTypes } from "../../../../../../shared/di/types.js";
import { IntegrationCredential } from "../../../../../../shared/domain/models/OAuthToken.js";
import type { GoogleIntegrationService } from "../../../../../../shared/integrations/google/GoogleIntegrationService.js";
import type { MicrosoftIntegrationService } from "../../../../../../shared/integrations/microsoft/MicrosoftIntegrationService.js";

@injectable()
export class IntegrationToolService {
  constructor(
    @inject(SharedTypes.OAuthTokenStore) private readonly tokenStore: OAuthTokenStore,
    @inject(SharedTypes.GoogleIntegrationService) private readonly google: GoogleIntegrationService,
    @inject(SharedTypes.MicrosoftIntegrationService) @optional() private readonly microsoft?: MicrosoftIntegrationService,
  ) { }

  async setPrimaryAccount(userId: string, provider: string, accountId: string, service?: string): Promise<string> {
    requireGenericProvider(provider);
    if (provider === 'google') {
      if (service !== 'gmail' && service !== 'drive' && service !== 'calendar' && service !== 'contacts') {
        throw new Error('Choose gmail, drive, contacts or calendar when setting a Google default account.');
      }

      await this.google.setDefault(userId, service, accountId);

      return `Default ${service} account set successfully`;
    }

    if (provider === 'microsoft') {
      if (!this.microsoft || (service !== 'outlook' && service !== 'onedrive' && service !== 'calendar' && service !== 'contacts')) {
        throw new Error('Choose outlook, onedrive, contacts or calendar when setting a Microsoft default account.');
      }

      await this.microsoft.setDefault(userId, service, accountId);

      return `Default ${service} account set successfully`;
    }

    const tokens = await this.tokenStore.getTokens(userId, provider, accountId);
    if (!tokens || tokens.length === 0) {
      throw new Error(`No account found with ID ${accountId} for provider ${provider}`);
    }
    await this.tokenStore.setPrimaryAccount(userId, provider, accountId);
    return "Primary account set successfully";
  }

  async listIntegrations(userId: string, provider: string): Promise<string> {
    requireGenericProvider(provider);
    if (provider === 'microsoft') {
      if (!this.microsoft) throw new Error('Microsoft integration is unavailable.');

      return JSON.stringify(await this.microsoft.listAccounts(userId));
    }

    if (provider === 'google') {
      return JSON.stringify(await this.google.listAccounts(userId));
    }

    const tokens = await this.tokenStore.findAllByUser(userId, provider);

    if (!tokens || tokens.length === 0) {
      throw new Error(`No integrations found for provider ${provider} and user ${userId}`);
    }

    return JSON.stringify(tokens.map(this.toAccountSummary));
  }

  async removeAccount(userId: string, provider: string, accountId: string): Promise<string> {
    requireGenericProvider(provider);
    if (provider === 'microsoft') {
      if (!this.microsoft) throw new Error('Microsoft integration is unavailable.');

      await this.microsoft.disconnect(userId, accountId);

      return 'Microsoft account disconnected successfully';
    }

    if (provider === 'google') {
      await this.google.disconnect(userId, accountId);

      return 'Google account disconnected successfully';
    }

    const tokens = await this.tokenStore.getTokens(userId, provider, accountId);

    if (!tokens || tokens.length === 0) {
      throw new Error(`No account found with ID ${accountId} for provider ${provider}`);
    }

    await this.tokenStore.deleteTokens(userId, provider, accountId);

    return "Account removed successfully";
  }

  private toAccountSummary(token: IntegrationCredential) {
    return {
      provider: token.provider,
      providerAccountId: token.providerAccountId,
      providerAccountUsername: token.providerAccountUsername,
      scopes: token.scopes,
      isPrimary: token.isPrimary ?? false,
    };
  }
}
