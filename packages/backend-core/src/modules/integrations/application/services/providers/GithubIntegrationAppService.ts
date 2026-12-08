import { inject, injectable } from "inversify";
import { IntegrationAppService } from "../integrations/IntegrationAppService.js";
import { ConfigService } from "@gaia-framework/config";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import { OAuthRefreshInProgressError, OAuthRefreshRejectedError, OAuthTempStateStore, OAuthTokenStore } from "../../../../../shared/interfaces/OauthTokenStore.js";
import { AppError } from "../../../../../shared/types/errorTypes.js";
import { IntegrationTypes } from "../../../infrastructure/di/types.js";
import { GithubService } from "../../../../../core/infrastructure/ai/tools/implementations/github/GithubService.js";
import { randomBytes } from "node:crypto";
import { isAllowedIntegrationReturnUri } from "../../../infrastructure/utils/index.js";
import { LoggerService } from "../../../../../core/domain/ports/services/LoggerService.js";
import { SharedTypes } from "../../../../../shared/di/types.js";
import { NotificationAppService } from "../../../../../shared/application/services/notifications/NotificationAppService.js";
import { GitHubInteractiveCredentialError } from "../../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js";
import { GitHubAppUserAuthorizationService } from "./GitHubAppUserAuthorizationService.js";
import { GithubAppInstallationAppService } from "./GithubAppInstallationAppService.js";
import type { OAuthToken } from "../../../../../shared/domain/models/OAuthToken.js";
import type { GitHubUserInstallation } from "../../ports/providers/GitHubUserAccessGateway.js";

import { requireGitHubIntegrationMethod } from '../../../../../shared/integrations/github/GitHubIntegrationConfiguration.js';

@injectable()
export class GithubIntegrationAppService {
  constructor(
    @inject(IntegrationTypes.OAuthTempStateStore) private readonly tempStateStore: OAuthTempStateStore,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(IntegrationTypes.IntegrationAppService) private readonly integrationAppService: IntegrationAppService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.GithubService) private readonly githubService: GithubService,
    @inject(IntegrationTypes.OAuthTokenStore) private readonly tokenStore: OAuthTokenStore,
    @inject(SharedTypes.NotificationAppService) private readonly notificationAppService: NotificationAppService,
    @inject(IntegrationTypes.GitHubAppUserAuthorizationService)
    private readonly appUserAuthorization: GitHubAppUserAuthorizationService,
    @inject(IntegrationTypes.GithubAppInstallationAppService)
    private readonly appInstallations: GithubAppInstallationAppService,
  ) { }

  async handleOAuthCallback(codeStr: string, stateStr: string, _ip: string) {
    requireGitHubIntegrationMethod(this.configService, 'oauth');
    const tempState = await this.tempStateStore.consumeTempState(stateStr);
    if (!tempState) {
      throw new AppError(400, "Invalid or expired state.", { code: "invalid_state" });
    }

    const { userId, txnId, redirectUri } = tempState;

    // Exchange code for access token
    const clientId = this.configService.getString("integrations.github.oauth.clientId");
    const clientSecret = this.configService.getString("integrations.github.oauth.clientSecret");
    const redirectUriConfig = this.configService.getString("integrations.github.oauth.redirectUri");

    let tokenData: any;
    try {
      tokenData = await this.githubService.exchangeAppOAuthCodeForToken(
        codeStr,
        stateStr,
        clientId,
        clientSecret,
        redirectUriConfig
      );
    } catch (err: any) {
      this.loggerService.error("[OAuth] GitHub token exchange failed", { category: "provider_exchange" });
      throw new AppError(500, "Failed to exchange GitHub code for token.", { code: "token_exchange_failed", cause: err });
    }

    if (!tokenData.access_token) {
      throw new AppError(500, "Failed to retrieve GitHub access token.", { code: "no_access_token" });
    }

    // Get user info from GitHub
    let userInfo: any;
    try {
      userInfo = await this.githubService.fetchUserInfo(tokenData.access_token);
    } catch (err: any) {
      this.loggerService.error("[OAuth] GitHub user info fetch failed", { category: "provider_user_info" });
      throw new AppError(500, "Failed to fetch GitHub user info.", { code: "user_info_failed", cause: err });
    }

    const providerAccountId = userInfo.id?.toString();
    const providerAccountUsername = userInfo.login;
    const scopes = tokenData.scope ? tokenData.scope.split(',') : [];

    if (!providerAccountId || !providerAccountUsername) {
      throw new AppError(500, "Failed to retrieve GitHub user identifier or username.", { code: "user_info_invalid" });
    }

    try {
      await this.integrationAppService.connectIntegration(
        userId,
        'github',
        providerAccountId,
        providerAccountUsername,
        {
          accessToken: tokenData.access_token,
          refreshToken: tokenData.refresh_token,
          expiresAt: undefined,
          scopes
        },
        stateStr
      );
    } catch (err: any) {
      this.loggerService.error("[OAuth] GitHub integration connection failed", { category: "persistence" });
      throw new AppError(500, "Failed to connect GitHub integration.", { code: "integration_connect_failed", cause: err });
    }

    if (txnId) {
      await this.tempStateStore.deleteTempState(txnId);
    }

    this.loggerService.info("GitHub OAuth integration connected", { outcome: "connected", strategy: "oauth" });

    return {
      userId,
      providerAccountId,
      providerAccountUsername,
      scopes,
      postConnectRedirectUri: redirectUri
    };
  }

  async handleAppSetupCallback(state: string, installationId: string) {
    requireGitHubIntegrationMethod(this.configService, 'appInstall');
    // Validate state
    const tempState = await this.tempStateStore.consumeTempState(state);
    if (!tempState || Date.now() > tempState.expiresAt) {
      throw new AppError(400, "Invalid or expired state.", { code: "invalid_state" });
    }
    const userId = tempState.userId;

    // Verify installation with GitHub
    let installation;
    try {
      installation = await this.githubService.getInstallationInfo(installationId);
    } catch (e: any) {
      this.loggerService.error("Error fetching GitHub installation info", { category: "provider_installation" });
      throw new AppError(400, "Invalid installation_id.", { code: "invalid_installation_id", cause: e });
    }

    await this.appInstallations.record(toInstallationProjection(installation, installationId));

    try {
      const { credential, installation: authorized } =
        await this.appUserAuthorization.requireInstallation(userId, installationId);
      if (authorized.id !== installationId) {
        throw new AppError(403, "GitHub authorized a different App installation.", {
          code: "installation_authority_mismatch",
        });
      }
      await this.connectInstallationLink(userId, authorized, credential);
      return { postConnectRedirectUri: tempState.redirectUri };
    } catch (error) {
      if (!(error instanceof GitHubInteractiveCredentialError)
        || error.code !== "authorization_required") {
        throw error;
      }
      return {
        redirectUrl: await this.createAppOAuthContinuation(userId, tempState.redirectUri, {
          kind: "github_app_installation_link",
          installationId,
        }),
      };
    }
  }

  async handleAppOAuthAuthorize(userId: string, redirectUri: string): Promise<{ redirectUrl: string }> {
    requireGitHubIntegrationMethod(this.configService, 'appOAuth');
    // Validate redirectUri
    const allowedUrls = this.configService.getStringArray("frontendAllowedUrls");
    const androidRedirectUris = this.configService.getOptionalStringArray('auth.clients.mobile.android.redirectUris') ?? [];
    if (!redirectUri || !isAllowedIntegrationReturnUri(redirectUri, allowedUrls, androidRedirectUris)) {
      throw new AppError(400, "Invalid redirectUri.", { code: "invalid_redirect_uri" });
    }

    // Generate state and store temp state
    const state = randomBytes(16).toString("hex");
    await this.tempStateStore.createTempState(userId, state, {
      expiresAt: Date.now() + 10 * 60 * 1000,
      redirectUri,
      type: "oauth"
    });

    // Build GitHub App OAuth URL
    const clientId = this.configService.getString('integrations.github.app.clientId');
    const appOAuthRedirectUri = this.configService.getString('integrations.github.app.oauthRedirectUri');
    const scopes = ['read:user', 'read:org'].join(' ');

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: appOAuthRedirectUri,
      scope: scopes,
      state,
      allow_signup: "true"
    });

    const githubAppOAuthUrl = `https://github.com/login/oauth/authorize?${params.toString()}`;
    return { redirectUrl: githubAppOAuthUrl };
  }

  async handleAppOAuthCallback(codeStr: string, stateStr: string, _ip: string) {
    requireGitHubIntegrationMethod(this.configService, 'appOAuth');
    // No state: user installed from GitHub UI, no way to tie to internal user
    if (!stateStr) {
      const frontendRedirectUrl =
        this.configService.getOptionalString('frontendRedirectUrl') ||
        this.configService.getOptionalString('frontendBaseUrl') ||
        '/';
      return { redirect: frontendRedirectUrl };
    }

    if (typeof codeStr !== "string" || typeof stateStr !== "string") {
      throw new AppError(400, "Invalid code or state parameter.", { code: "invalid_code_or_state" });
    }

    const tempState = await this.tempStateStore.consumeTempState(stateStr);
    if (!tempState) {
      throw new AppError(400, "Invalid or expired state.", { code: "invalid_or_expired_state" });
    }

    const { userId, redirectUri, txnId } = tempState;

    if (!redirectUri) {
      throw new AppError(400, "Invalid state data: missing redirectUri.", { code: "missing_redirect_uri" });
    }

    // Exchange code for access token
    const clientId = this.configService.getString("integrations.github.app.clientId");
    const clientSecret = this.configService.getString("integrations.github.app.clientSecret");
    const appOAuthRedirectUri = this.configService.getString("integrations.github.app.oauthRedirectUri");

    let tokenData: any;
    try {
      tokenData = await this.githubService.exchangeAppOAuthCodeForToken(
        codeStr,
        stateStr,
        clientId,
        clientSecret,
        appOAuthRedirectUri
      );
    } catch (err: any) {
      this.loggerService.error("[GitHubAppOAuth] Token exchange failed", { category: "provider_exchange" });
      throw new AppError(500, "Failed to exchange GitHub App OAuth code for token.", { code: "token_exchange_failed", cause: err });
    }

    if (!tokenData.access_token) {
      throw new AppError(500, "Failed to retrieve GitHub App OAuth access token.", { code: "no_access_token" });
    }

    // Get user info from GitHub
    let userInfo: any;
    try {
      userInfo = await this.githubService.fetchUserInfo(tokenData.access_token);
    } catch (err: any) {
      this.loggerService.error("[GitHubAppOAuth] User info fetch failed", { category: "provider_user_info" });
      throw new AppError(500, "Failed to fetch GitHub user info.", { code: "user_info_failed", cause: err });
    }

    const providerAccountId = userInfo.id?.toString();
    const providerAccountUsername = userInfo.login;
    const scopes = tokenData.scope ? tokenData.scope.split(',') : [];

    if (!providerAccountId || !providerAccountUsername) {
      throw new AppError(500, "Failed to retrieve GitHub user identifier or username.", { code: "user_info_invalid" });
    }

    // Store as the private GitHub App user authority used for discovery and execution.
    try {
      await this.integrationAppService.connectIntegration(
        userId,
        'github',
        providerAccountId,
        providerAccountUsername,
        {
          accessToken: tokenData.access_token,
          refreshToken: tokenData.refresh_token,
          expiresAt: tokenData.expires_in ? new Date(Date.now() + tokenData.expires_in * 1000) : undefined,
          scopes,
          authType: 'app_oauth',
          metadata: { isAppOAuth: true }
        },
        stateStr
      );
    } catch (err: any) {
      this.loggerService.error("[GitHubAppOAuth] Integration connection failed", { category: "persistence" });
      throw new AppError(500, "Failed to connect GitHub App OAuth integration.", { code: "integration_connect_failed", cause: err });
    }

    if (txnId) {
      await this.tempStateStore.deleteTempState(txnId);
    }
    await this.tempStateStore.deleteTempState(stateStr);

    if (isInstallationContinuation(tempState.continuation)) {
      const credentials = await this.tokenStore.getTokens(userId, "github", providerAccountId);
      const appOAuth = credentials.find(credential => credential.authType === "app_oauth");
      if (!appOAuth) {
        throw new AppError(500, "GitHub user authorization was not persisted.", {
          code: "authorization_persistence_failed",
        });
      }
      const { installation } = await this.appUserAuthorization.requireInstallation(
        userId,
        tempState.continuation.installationId,
        appOAuth.id,
      );
      if (installation.id !== tempState.continuation.installationId) {
        throw new AppError(403, "GitHub authorized a different App installation.", {
          code: "installation_authority_mismatch",
        });
      }
      await this.connectInstallationLink(userId, installation, appOAuth);
    }

    this.loggerService.info("GitHub App user authorization connected", {
      outcome: "connected",
      strategy: "github_app_user",
    });

    return { redirect: redirectUri };
  }

  async startAppOAuthFlow(userId: string, challenge: string, redirectUri: string): Promise<{ txnId: string }> {
    requireGitHubIntegrationMethod(this.configService, 'appOAuth');
    const allowedUrls = this.configService.getStringArray("frontendAllowedUrls");
    const androidRedirectUris = this.configService.getOptionalStringArray('auth.clients.mobile.android.redirectUris') ?? [];
    if (!isAllowedIntegrationReturnUri(redirectUri, allowedUrls, androidRedirectUris)) {
      throw new AppError(400, "Invalid redirectUri.", { code: "invalid_redirect_uri" });
    }

    const txnId = randomBytes(16).toString("hex");
    await this.tempStateStore.createTempState(userId, txnId, {
      challenge,
      expiresAt: Date.now() + 5 * 60 * 1000,
      redirectUri,
      type: 'app_oauth'
    });
    return { txnId };
  }

  async getAppOAuthUrl(userId: string, txnId: string): Promise<{ oauthUrl: string }> {
    requireGitHubIntegrationMethod(this.configService, 'appOAuth');
    const tempState = await this.tempStateStore.getTempState(txnId);
    if (!tempState || tempState.userId !== userId) {
      throw new AppError(404, "Not found.", { code: "not_found", details: { txnId, userId } });
    }
    const redirectUri = tempState.redirectUri;
    if (!redirectUri) {
      throw new AppError(400, "Missing redirectUri in temp state.", { code: "missing_redirect_uri", details: { txnId } });
    }
    const githubUrl = await this.githubService.generateAppOAuthAuthorizationUrl(userId, redirectUri, txnId);
    return { oauthUrl: githubUrl.url };
  }

  async listAppRepositories(userId: string, installationId: string) {
    requireGitHubIntegrationMethod(this.configService, 'appOAuth');
    try {
      return await this.appUserAuthorization.listReadableRepositories(userId, installationId);
    } catch (error) {
      if (!(error instanceof GitHubInteractiveCredentialError)) throw error;
      const status = error.code === "credential_unavailable" ? 503 : 403;
      throw new AppError(status, error.message, { code: error.code });
    }
  }

  async listAppInstallations(userId: string, scope?: "linked"): Promise<{ installations: any[] }> {
    requireGitHubIntegrationMethod(this.configService, 'appOAuth');
    if (scope === "linked") {
      return this.installationCatalog(() => this.appUserAuthorization.listLinkedInstallations(userId));
    }
    const tokens = await this.tokenStore.getTokens(userId, 'github');
    if (tokens.filter(token => token.authType === "app_oauth").length > 1) {
      const catalog = await this.installationCatalog(() => this.appUserAuthorization.listLinkableInstallations(userId, tokens));
      return { installations: catalog.installations.map(settingsInstallation) };
    }
    return this.discoverForSettings(userId, tokens.find(t => t.authType === 'app_oauth'));
  }

  private async discoverForSettings(userId: string, authorization?: OAuthToken) {
    let appOAuth = authorization;
    if (!appOAuth || !appOAuth.accessToken) {
      throw new AppError(404, "No GitHub App OAuth credential found.", { code: "no_app_oauth_credential" });
    }
    if (appOAuth.expiresAt && Date.now() > new Date(appOAuth.expiresAt).getTime()) {
      if (!appOAuth.refreshToken) {
        const marked = await this.tokenStore.markReconnectRequired(appOAuth, 'no_refresh_token');
        if (marked) await this.createReconnectRequiredNotificationBestEffort(userId, marked, 'no_refresh_token');
        throw new AppError(401, "GitHub App OAuth token expired and no refresh token available.", { code: "no_refresh_token" });
      }
      try {
        appOAuth = await this.tokenStore.refreshCredential(appOAuth, async current => {
          if (!current.refreshToken) throw new Error('OAuth refresh credential is unavailable');
          const tokenData = await this.githubService.refreshOAuthToken(current.refreshToken);
          return {
            accessToken: tokenData.access_token,
            refreshToken: tokenData.refresh_token || current.refreshToken,
            expiresAt: tokenData.expires_in ? new Date(Date.now() + tokenData.expires_in * 1000) : undefined,
            scopes: tokenData.scope && tokenData.scope.length > 0 ? tokenData.scope.split(' ') : current.scopes,
            metadata: {
              ...current.metadata,
              reconnectRequired: false,
              reconnectRequiredReason: null,
              reconnectRequiredNotifiedAt: null,
            },
          };
        });
      } catch (error) {
        if (error instanceof OAuthRefreshInProgressError) {
          throw new AppError(409, "GitHub App OAuth token refresh is already in progress.", { code: "refresh_in_progress" });
        }
        if (error instanceof OAuthRefreshRejectedError) {
          if (error.notificationOwner) {
            await this.createReconnectRequiredNotificationBestEffort(userId, error.credential ?? appOAuth, 'refresh_failed');
          }
          throw new AppError(401, "GitHub App OAuth token expired and was rejected.", { code: "refresh_rejected" });
        }
        this.loggerService.warn('[GitHubAppOAuth] Token refresh failed temporarily');
        throw new AppError(503, "GitHub App OAuth token refresh is temporarily unavailable.", { code: "refresh_unavailable" });
      }
    }
    try {
      if (!appOAuth.accessToken) throw new Error('GitHub App OAuth access token is unavailable');
      return { installations: await this.githubService.fetchUserInstallations(appOAuth.accessToken) };
    } catch (error) {
      this.loggerService.warn('[GitHubAppOAuth] Installation discovery failed');
      throw new AppError(503, "GitHub App installation discovery is temporarily unavailable.", {
        code: "fetch_installations_failed",
        cause: error instanceof Error ? error : undefined,
      });
    }
  }

  async linkAppInstallation(userId: string, installationId: string, accountLogin: string, _accountType?: string): Promise<{ success: boolean }> {
    requireGitHubIntegrationMethod(this.configService, 'appLink');
    if (!userId || !installationId || !accountLogin) {
      throw new AppError(400, "Missing required parameters.", { code: "missing_required_parameters" });
    }

    const { credential, installation } = await this.appUserAuthorization.requireInstallation(
      userId,
      installationId,
    );
    await this.connectInstallationLink(userId, installation, credential);
    this.loggerService.info("GitHub App installation linked", {
      outcome: "linked",
      accountType: installation.accountType,
    });
    return { success: true };
  }

  private async installationCatalog(load: () => Promise<GitHubUserInstallation[]>) {
    try {
      return { installations: await load() };
    } catch (cause) {
      throw new AppError(503, "GitHub installation discovery is temporarily unavailable", {
        code: "fetch_installations_failed", cause: cause instanceof Error ? cause : undefined,
      });
    }
  }

  async handleAppInstallation(userId: string, redirectUri: string): Promise<{ installUrl: string }> {
    requireGitHubIntegrationMethod(this.configService, 'appInstall');
    const allowedUrls = this.configService.getStringArray("frontendAllowedUrls");
    const androidRedirectUris = this.configService.getOptionalStringArray('auth.clients.mobile.android.redirectUris') ?? [];
    if (!redirectUri || !isAllowedIntegrationReturnUri(redirectUri, allowedUrls, androidRedirectUris)) {
      throw new AppError(400, "Invalid redirect URI.", { code: "invalid_redirect_uri" });
    }
    const installUrl = await this.githubService.generateAppInstallationUrl(userId, redirectUri);
    return { installUrl: installUrl.url };
  }

  async startAppInstallFlow(userId: string, challenge: string, redirectUri: string): Promise<{ txnId: string }> {
    requireGitHubIntegrationMethod(this.configService, 'appInstall');
    const allowedUrls = this.configService.getStringArray("frontendAllowedUrls");
    const androidRedirectUris = this.configService.getOptionalStringArray('auth.clients.mobile.android.redirectUris') ?? [];
    if (!redirectUri || !isAllowedIntegrationReturnUri(redirectUri, allowedUrls, androidRedirectUris)) {
      throw new AppError(400, "Invalid redirectUri.", { code: "invalid_redirect_uri" });
    }
    const txnId = randomBytes(16).toString("hex");
    await this.tempStateStore.createTempState(userId, txnId, {
      challenge,
      expiresAt: Date.now() + 5 * 60 * 1000,
      redirectUri,
      type: 'app_installation'
    });
    return { txnId };
  }

  async getAppInstallUrl(userId: string, txnId: string): Promise<{ installUrl: string }> {
    requireGitHubIntegrationMethod(this.configService, 'appInstall');
    if (!userId || !txnId) {
      throw new AppError(400, "Missing required parameters.", { code: "missing_required_parameters" });
    }

    const tempState = await this.tempStateStore.getTempState(txnId);
    if (!tempState || tempState.userId !== userId) {
      throw new AppError(404, "Not found.", { code: "not_found" });
    }

    const redirectUri = tempState.redirectUri;
    if (!redirectUri) {
      throw new AppError(400, "Missing redirectUri in temp state.", { code: "missing_redirect_uri" });
    }

    const installUrl = await this.githubService.generateAppInstallationUrl(userId, redirectUri, txnId);
    return { installUrl: installUrl.url };
  }

  private async connectInstallationLink(
    userId: string,
    authorized: GitHubUserInstallation,
    appOAuth: OAuthToken,
  ): Promise<void> {
    const installationInfo = await this.githubService.getInstallationInfo(authorized.id);
    await this.appInstallations.record(toInstallationProjection(installationInfo, authorized.id));
    const metadata = {
      installationId: authorized.id,
      accountType: authorized.accountType,
      permissions: authorized.permissions,
      authorizingCredentialId: appOAuth.id,
      githubUserId: appOAuth.providerAccountId,
      authorizationBoundAt: new Date().toISOString(),
    };
    const existing = (await this.tokenStore.getTokens(userId, "github", authorized.id))
      .find(credential => credential.authType === "app_installation");
    if (existing) {
      const boundCredentialId = stringValue(existing.metadata?.authorizingCredentialId);
      if (boundCredentialId && boundCredentialId !== appOAuth.id) {
        throw new AppError(409, "This GitHub App installation is already linked through another GitHub authorization.", {
          code: "github_authorization_conflict",
        });
      }
      const updated = await this.tokenStore.updateCredentialMetadata(existing, {
        ...existing.metadata,
        ...metadata,
      });
      if (!updated) {
        const current = (await this.tokenStore.getTokens(userId, "github", authorized.id))
          .find(credential => credential.id === existing.id && credential.authType === "app_installation");
        if (stringValue(current?.metadata?.authorizingCredentialId) !== appOAuth.id) {
          throw new AppError(409, "The GitHub App installation changed while it was being linked.", {
            code: "github_authorization_conflict",
          });
        }
      }
      return;
    }
    await this.integrationAppService.connectIntegrationIfAbsent(
      userId,
      "github",
      authorized.id,
      authorized.accountLogin,
      {
        authType: "app_installation",
        metadata,
      },
    );
  }

  private async createAppOAuthContinuation(
    userId: string,
    redirectUri: string | undefined,
    continuation: Record<string, unknown>,
  ): Promise<string> {
    if (!redirectUri) {
      throw new AppError(400, "The GitHub App installation is missing its return destination.", {
        code: "missing_redirect_uri",
      });
    }
    const state = randomBytes(16).toString("hex");
    await this.tempStateStore.createTempState(userId, state, {
      expiresAt: Date.now() + 10 * 60 * 1000,
      redirectUri,
      type: "app_oauth",
      continuation,
    });
    const params = new URLSearchParams({
      client_id: this.configService.getString("integrations.github.app.clientId"),
      redirect_uri: this.configService.getString("integrations.github.app.oauthRedirectUri"),
      scope: "read:user read:org",
      state,
      allow_signup: "true",
    });
    return `https://github.com/login/oauth/authorize?${params.toString()}`;
  }

  private async createReconnectRequiredNotificationBestEffort(
    userId: string,
    token: { providerAccountId: string; providerAccountUsername: string; metadata?: Record<string, any> },
    reason: 'refresh_failed' | 'no_refresh_token',
  ): Promise<void> {
    try {
      await this.notificationAppService.createNotification({
        userId,
        type: 'integration.reconnect_required',
        title: 'GitHub reconnection required',
        preview: `Your GitHub integration (${token.providerAccountUsername}) needs to be reconnected.`,
        priority: 'high',
        sourceType: 'integration',
        sourceId: token.providerAccountId,
        metadata: {
          provider: 'github',
          providerAccountId: token.providerAccountId,
          providerAccountUsername: token.providerAccountUsername,
          authType: 'app_oauth',
          reason,
        },
        action: {
          type: 'open_settings',
          href: '/#settings/integrations',
          label: 'Open integrations',
        },
      });

    } catch {
      this.loggerService.warn('[GithubIntegrationAppService] Failed to create reconnect-required notification', {
        reason,
        category: 'notification_unavailable',
      });
    }
  }
}

function settingsInstallation(installation: GitHubUserInstallation) {
  const identifier = (value: string): string | number => {
    const number = Number(value);
    return Number.isSafeInteger(number) && String(number) === value ? number : value;
  };
  return { ...installation, id: identifier(installation.id), accountId: identifier(installation.accountId) };
}

function isInstallationContinuation(
  value: Record<string, unknown> | undefined,
): value is { kind: "github_app_installation_link"; installationId: string } {
  return value?.kind === "github_app_installation_link"
    && typeof value.installationId === "string"
    && /^\d+$/.test(value.installationId);
}

function toInstallationProjection(value: any, installationId: string) {
  const providerAccountId = stringValue(value.account?.id);
  const providerAccountLogin = stringValue(value.account?.login);
  const providerAccountType = stringValue(value.account?.type);
  if (!/^\d+$/.test(installationId)
    || !providerAccountId
    || !providerAccountLogin
    || !providerAccountType) {
    throw new AppError(400, "GitHub returned invalid installation metadata.", {
      code: "invalid_installation_metadata",
    });
  }
  const now = new Date();
  const status = value.suspended_at ? "suspended" as const : "active" as const;
  const installedAt = value.created_at ? new Date(value.created_at) : now;
  return Object.freeze({
    appProfile: "interactive",
    providerInstallationId: installationId,
    providerAccountId,
    providerAccountLogin,
    providerAccountType,
    repositorySelection: value.repository_selection === "all" ? "all" as const : "selected" as const,
    permissions: Object.freeze({ ...(value.permissions ?? {}) }),
    status,
    statusChangedAt: value.updated_at ? new Date(value.updated_at) : now,
    installedAt,
    suspendedAt: value.suspended_at ? new Date(value.suspended_at) : null,
    deletedAt: null,
    lastVerifiedAt: now,
  });
}

function stringValue(value: unknown): string | undefined {
  if (typeof value === "string") return value.length > 0 ? value : undefined;
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return undefined;
}
