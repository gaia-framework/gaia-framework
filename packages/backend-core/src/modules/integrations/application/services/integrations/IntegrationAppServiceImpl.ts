import { inject, injectable, optional } from "inversify";
import { OAuthTokenStore, OAuthTokens } from "../../../../../shared/interfaces/OauthTokenStore.js";
import { OAuthTempStateStore } from "../../../../../shared/interfaces/OauthTokenStore.js";
import { EmailService } from "../../../../../core/domain/ports/services/EmailService.js";
import { IntegrationAppService } from "./IntegrationAppService.js";
import UserTypes from "../../../../user/infrastructure/di/types.js";
import { UserService } from "../../../../user/domain/services/UserService.js";
import { IntegrationTypes } from "../../../infrastructure/di/types.js";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import { IntegrationAuthType, IntegrationCredential } from "../../../../../shared/domain/models/OAuthToken.js";
import { AppError } from "../../../../../shared/types/errorTypes.js";
import { IntegrationCredentialDto } from "../../dto/IntegrationCredentialDto.js";
import { SharedTypes } from "../../../../../shared/di/types.js";
import { NotificationAppService } from "../../../../../shared/application/services/notifications/NotificationAppService.js";
import { LoggerService } from "../../../../../core/domain/ports/services/LoggerService.js";
import type { GoogleIntegrationService } from '../../../../../shared/integrations/google/GoogleIntegrationService.js';
import type { MicrosoftIntegrationService } from '../../../../../shared/integrations/microsoft/MicrosoftIntegrationService.js';
import { isPersonalMcpProvider, requireGenericProvider } from "../../../../../shared/integrations/personalMcpProviders.js";

@injectable()
export class IntegrationAppServiceImpl implements IntegrationAppService {
  constructor(
    @inject(IntegrationTypes.OAuthTokenStore) private readonly tokenStore: OAuthTokenStore,
    @inject(IntegrationTypes.OAuthTempStateStore) private readonly tempStateStore: OAuthTempStateStore,
    @inject(CoreTypes.EmailService) private readonly emailService: EmailService,
    @inject(UserTypes.UserService) private readonly userService: UserService,
    @inject(SharedTypes.NotificationAppService) private readonly notificationAppService: NotificationAppService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(SharedTypes.GoogleIntegrationService) @optional() private readonly google?: GoogleIntegrationService,
    @inject(SharedTypes.MicrosoftIntegrationService) @optional() private readonly microsoft?: MicrosoftIntegrationService,
  ) { }

  async connectIntegration(
    userId: string,
    provider: string,
    providerAccountId: string,
    providerAccountUsername: string,
    tokens: OAuthTokens & { authType?: string; metadata?: Record<string, any> },
    tempStateKey?: string
  ): Promise<void> {
    if (tokens.authType === 'app_installation') {
      const existing = await this.tokenStore.getTokens(userId, provider);
      const alreadyInstalled = existing.some(
        t => t.authType === 'app_installation' && t.providerAccountId === providerAccountId
      );
      if (alreadyInstalled) {
        throw new Error(`App installation already exists for provider ${provider} and installation ID ${providerAccountId}.`);
      }
    }

    await this.tokenStore.storeTokens(
      userId,
      provider,
      providerAccountId,
      providerAccountUsername,
      tokens
    );

    // Only delete temp state if provided (OAuth flow)
    if (tempStateKey) {
      await this.tempStateStore.deleteTempState(tempStateKey);
    }

    await this.notifyConnected(userId, provider, providerAccountId, providerAccountUsername, tokens.authType);
  }

  async connectIntegrationIfAbsent(
    userId: string,
    provider: string,
    providerAccountId: string,
    providerAccountUsername: string,
    tokens: OAuthTokens & { authType?: string; metadata?: Record<string, any> },
  ): Promise<boolean> {
    const result = await this.tokenStore.storeTokensIfAbsent(
      userId,
      provider,
      providerAccountId,
      providerAccountUsername,
      tokens,
    );
    if (!result.created) return false;
    await this.notifyConnected(userId, provider, providerAccountId, providerAccountUsername, tokens.authType);
    return true;
  }

  private async notifyConnected(
    userId: string,
    provider: string,
    providerAccountId: string,
    providerAccountUsername: string,
    authType?: string,
  ): Promise<void> {

    const user = await this.userService.findByUserId(userId);
    if (user?.email) {
      await this.emailService.sendEmail(
        user.email,
        `Integration Connected: ${provider}`,
        `<p>Your ${provider} integration (${providerAccountUsername}) was successfully connected.</p>`
      );
    }

    await this.createNotificationBestEffort({
      userId,
      type: 'integration.connected',
      title: `${this.formatProviderName(provider)} connected`,
      preview: `Your ${this.formatProviderName(provider)} integration (${providerAccountUsername}) was connected.`,
      priority: 'normal',
      sourceType: 'integration',
      sourceId: providerAccountId,
      metadata: {
        provider,
        providerAccountId,
        providerAccountUsername,
        authType: authType ?? null,
      },
      action: {
        type: 'open_settings',
        href: '/#settings/integrations',
        label: 'Open integrations',
      },
    }, 'integration_connected');
  }

  async deleteIntegration(
    userId: string,
    provider: string,
    providerAccountUsername?: string,
    authType?: IntegrationAuthType
  ): Promise<void> {
    requireGenericProvider(provider);
    if (provider === 'microsoft') {
      if (!this.microsoft) throw new AppError(404, 'Microsoft integration unavailable.', { code: 'microsoft_disabled' });

      const { accounts } = await this.microsoft.listAccounts(userId);

      const selected = accounts.filter(account => (!providerAccountUsername || account.providerAccountUsername === providerAccountUsername)
        && (!authType || authType === 'oauth'));
      if (!selected.length) throw new AppError(404, 'Microsoft account not found.', { code: 'not_found' });

      for (const account of selected) await this.microsoft.disconnect(userId, account.providerAccountId);

      return;
    }

    const tokens = await this.tokenStore.findAllByUser(userId, provider);

    if (provider === 'google') {
      if (!this.google) throw new AppError(404, 'Google integration unavailable.', { code: 'google_disabled' });

      const selected = tokens.filter(token => (!providerAccountUsername || token.providerAccountUsername === providerAccountUsername)
        && (!authType || token.authType === authType));
      if (!selected.length) throw new AppError(404, 'Google account not found.', { code: 'not_found' });

      for (const token of selected) await this.google.disconnect(userId, token.providerAccountId);

      return;
    }

    const user = await this.userService.findByUserId(userId);

    const userEmail = user?.email;

    // Delete by username + authType
    if (providerAccountUsername && authType) {
      const token = tokens.find(t => t.providerAccountUsername === providerAccountUsername && t.authType === authType);

      if (!token) {
        throw new Error(`No integration found for provider ${provider}, username ${providerAccountUsername}, and authType ${authType}.`);
      }

      await this.tokenStore.deleteCredential(userId, token.id);

      if (userEmail) {
        await this.emailService.sendEmail(
          userEmail,
          `Integration Deleted: ${provider}`,
          `<p>Your ${provider} integration (${providerAccountUsername}, ${authType}) was deleted.</p>`
        );
      }

      await this.createNotificationBestEffort({
        userId,
        type: 'integration.disconnected',
        title: `${this.formatProviderName(provider)} disconnected`,
        preview: `Your ${this.formatProviderName(provider)} integration (${providerAccountUsername}) was disconnected.`,
        priority: 'normal',
        sourceType: 'integration',
        sourceId: token.providerAccountId,
        metadata: {
          provider,
          providerAccountId: token.providerAccountId,
          providerAccountUsername,
          authType,
        },
        action: {
          type: 'open_settings',
          href: '/#settings/integrations',
          label: 'Open integrations',
        },
      }, 'integration_deleted_specific');

      return;
    }

    // Delete all by authType (if username not provided)
    if (authType && !providerAccountUsername) {
      const tokensToDelete = tokens.filter(t => t.authType === authType);

      if (tokensToDelete.length === 0) {
        throw new Error(`No integration found for provider ${provider} and authType ${authType}.`);
      }

      for (const token of tokensToDelete) {
        await this.tokenStore.deleteCredential(userId, token.id);
      }

      if (userEmail) {
        await this.emailService.sendEmail(
          userEmail,
          `Integration Deleted: ${provider}`,
          `<p>All your ${provider} integrations with authType ${authType} were deleted.</p>`
        );
      }

      await this.createNotificationBestEffort({
        userId,
        type: 'integration.disconnected',
        title: `${this.formatProviderName(provider)} disconnected`,
        preview: `Your ${this.formatProviderName(provider)} integrations for ${authType} were disconnected.`,
        priority: 'normal',
        sourceType: 'integration',
        sourceId: provider,
        metadata: {
          provider,
          authType,
          deletedCount: tokensToDelete.length,
        },
        action: {
          type: 'open_settings',
          href: '/#settings/integrations',
          label: 'Open integrations',
        },
      }, 'integration_deleted_by_auth_type');

      return;
    }

    // Delete all by username (if authType not provided)
    if (providerAccountUsername && !authType) {
      const tokensToDelete = tokens.filter(t => t.providerAccountUsername === providerAccountUsername);

      if (tokensToDelete.length === 0) {
        throw new Error(`No integration found for provider ${provider} and username ${providerAccountUsername}.`);
      }

      for (const token of tokensToDelete) {
        await this.tokenStore.deleteCredential(userId, token.id);
      }

      if (userEmail) {
        await this.emailService.sendEmail(
          userEmail,
          `Integration Deleted: ${provider}`,
          `<p>All your ${provider} integrations for username ${providerAccountUsername} were deleted.</p>`
        );
      }

      await this.createNotificationBestEffort({
        userId,
        type: 'integration.disconnected',
        title: `${this.formatProviderName(provider)} disconnected`,
        preview: `Your ${this.formatProviderName(provider)} integrations for ${providerAccountUsername} were disconnected.`,
        priority: 'normal',
        sourceType: 'integration',
        sourceId: provider,
        metadata: {
          provider,
          providerAccountUsername,
          deletedCount: tokensToDelete.length,
        },
        action: {
          type: 'open_settings',
          href: '/#settings/integrations',
          label: 'Open integrations',
        },
      }, 'integration_deleted_by_username');

      return;
    }

    // Existing logic: delete all for provider
    if (!tokens || tokens.length === 0) {
      throw new Error(`No integration found for provider ${provider}.`);
    }

    for (const token of tokens) {
      await this.tokenStore.deleteCredential(userId, token.id);
    }

    if (userEmail) {
      await this.emailService.sendEmail(
        userEmail,
        `Integration Deleted: ${provider}`,
        `<p>All your ${provider} integrations were deleted.</p>`
      );
    }

    await this.createNotificationBestEffort({
      userId,
      type: 'integration.disconnected',
      title: `${this.formatProviderName(provider)} disconnected`,
      preview: `All of your ${this.formatProviderName(provider)} integrations were disconnected.`,
      priority: 'normal',
      sourceType: 'integration',
      sourceId: provider,
      metadata: {
        provider,
        deletedCount: tokens.length,
      },
      action: {
        type: 'open_settings',
        href: '/#settings/integrations',
        label: 'Open integrations',
      },
    }, 'integration_deleted_all');
  }

  async listConnectedIntegrations(userId: string): Promise<{ integrations: IntegrationCredentialDto[] }> {
    // Tokens returned here will still include expired tokens
    // The frontend can use expiresAt to determine if token is expired and prompt user to reconnect if needed
    const tokens: IntegrationCredential[] = await this.tokenStore.findAllByUser(userId);
    const integrations: IntegrationCredentialDto[] = tokens.filter(t => !isPersonalMcpProvider(t.provider)).map(t => ({
      provider: t.provider,
      providerAccountId: t.providerAccountId,
      providerAccountUsername: t.providerAccountUsername,
      createdAt: t.createdAt,
      scopes: t.scopes,
      isPrimary: t.isPrimary,
      authType: t.authType,
      metadata: t.metadata
    }));
    return { integrations };
  }

  async setPrimaryIntegration(userId: string, provider: string, accountId: string): Promise<void> {
    requireGenericProvider(provider);
    if (provider === 'google' || provider === 'microsoft') {
      throw new AppError(
        400,
        'Choose a separate default account for each service.',
        { code: `${provider}_service_default_required` }
      );
    }

    const tokens = await this.tokenStore.getTokens(userId, provider, accountId);

    if (!tokens || tokens.length === 0) {
      throw new AppError(404, "Account not found for this user and provider.", { code: "account_not_found" });
    }

    await this.tokenStore.setPrimaryAccount(userId, provider, accountId);
  }

  private formatProviderName(provider: string): string {
    return provider.charAt(0).toUpperCase() + provider.slice(1);
  }

  private async createNotificationBestEffort(
    input: Parameters<NotificationAppService['createNotification']>[0],
    context: string,
  ): Promise<void> {
    try {
      await this.notificationAppService.createNotification(input);
    } catch (error) {
      this.loggerService.warn('[IntegrationAppServiceImpl] Failed to create notification', {
        context,
        userId: input.userId,
        type: input.type,
        sourceId: input.sourceId ?? null,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
