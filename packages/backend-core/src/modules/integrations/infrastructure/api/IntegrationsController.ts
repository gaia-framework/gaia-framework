import { workspaceAccount } from './WorkspaceAccountResponse.js';
import { OAuthTempStateStore } from "../../../../shared/interfaces/OauthTokenStore.js";
import { inject, optional } from "inversify";
import { IntegrationTypes } from "../di/types.js";
import { Request, Response } from "express";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { AuthenticatedRequest } from "../../../../shared/types/authTypes.js";
import { randomBytes } from "node:crypto";
import { IntegrationAppService } from "../../application/services/integrations/IntegrationAppService.js";
import { IntegrationAuthType } from "../../../../shared/domain/models/OAuthToken.js";
import { ConfigService } from "@gaia-framework/config";
import { TwitterIntegrationAppService } from "../../application/services/providers/TwitterIntegrationAppService.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import { GithubIntegrationAppService } from "../../application/services/providers/GithubIntegrationAppService.js";
import { SpotifyIntegrationAppService } from "../../application/services/providers/SpotifyIntegrationAppService.js";
import { OAuthFlowAppService } from "../../application/services/oauth/OAuthFlowAppService.js";
import { createAndroidIntegrationResultUri, isAllowedIntegrationReturnUri } from "../utils/index.js";
import { GoogleIntegrationAppService } from '../../application/services/google/GoogleIntegrationAppService.js';
import { MicrosoftIntegrationAppService } from '../../application/services/microsoft/MicrosoftIntegrationAppService.js';

export class IntegrationsController {
  constructor(
    @inject(IntegrationTypes.OAuthTempStateStore) private readonly tempStateStore: OAuthTempStateStore,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(IntegrationTypes.IntegrationAppService) private readonly integrationAppService: IntegrationAppService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(IntegrationTypes.TwitterIntegrationAppService) private readonly twitterIntegrationAppService: TwitterIntegrationAppService,
    @inject(IntegrationTypes.GithubIntegrationAppService) private readonly githubIntegrationAppService: GithubIntegrationAppService,
    @inject(IntegrationTypes.SpotifyIntegrationAppService) private readonly spotifyIntegrationAppService: SpotifyIntegrationAppService,
    @inject(IntegrationTypes.OAuthFlowAppService) private readonly oauthFlowAppService: OAuthFlowAppService,
    @inject(IntegrationTypes.GoogleIntegrationAppService) @optional() private readonly googleIntegrationAppService?: GoogleIntegrationAppService,
    @inject(IntegrationTypes.MicrosoftIntegrationAppService) @optional() private readonly microsoftIntegrationAppService?: MicrosoftIntegrationAppService,
  ) { }

  async handleTwitterOAuthCallback(req: Request, res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');

    const { code, state } = req.query;
    const codeStr = Array.isArray(code) ? code[0] : code;
    const stateStr = Array.isArray(state) ? state[0] : state;

    if (typeof codeStr !== "string" || typeof stateStr !== "string") {
      this.loggerService.warn(`[OAuth] Invalid code or state parameter. ip: ${req.ip}`)
      return res.status(400).json({ error: "Invalid code or state parameter." });
    }

    try {
      const result = await this.twitterIntegrationAppService.handleOAuthCallback(codeStr, stateStr, req.ip as string);

      if (result.error) {
        this.loggerService.error(`[OAuth] X (Twitter) OAuth callback error: ${result.error}, ip: ${req.ip}`);
        return res.status(result.status || 500).json({ error: result.error });
      }

      this.loggerService.info(`Integration connected. userId: ${result.userId}, provider: x, providerAccountId: ${result.providerAccountId}, providerAccountUsername: ${result.providerAccountUsername}, scopes: ${result.scopes?.join(',') ?? []}, ip: ${req.ip}`);

      return this.handleConnectedResponse(res, result.postConnectRedirectUri, 'x');
    } catch (error: any) {
      this.loggerService.error(`[OAuth] X (Twitter) OAuth callback error: ${error.message}, ip: ${req.ip}`);
      return res.status(500).json({ error: error.message });
    }
  }

  async handleGithubOAuthCallback(req: Request, res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');

    const { code, state } = req.query;
    const codeStr = Array.isArray(code) ? code[0] : code;
    const stateStr = Array.isArray(state) ? state[0] : state;

    if (typeof codeStr !== "string" || typeof stateStr !== "string") {
      this.loggerService.warn(`[OAuth] Invalid code or state parameter. ip: ${req.ip}`);
      return res.status(400).json({ error: "Invalid code or state parameter." });
    }

    try {
      const result = await this.githubIntegrationAppService.handleOAuthCallback(codeStr, stateStr, req.ip as string);

      this.loggerService.info(`Integration connected. userId: ${result.userId}, provider: github, providerAccountId: ${result.providerAccountId}, providerAccountUsername: ${result.providerAccountUsername}, scopes: ${result.scopes?.join(',') ?? []}, ip: ${req.ip}`);

      return this.handleConnectedResponse(res, result.postConnectRedirectUri, 'github');
    } catch (error: any) {
      if (error instanceof AppError) {
        this.loggerService.error(`[OAuth] GitHub OAuth callback error: ${error.message}, ip: ${req.ip}`, error.details);
        return res.status(error.statusCode).json(error.toJSON());
      }
      this.loggerService.error(`[OAuth] GitHub OAuth callback error: ${error.message}, ip: ${req.ip}`);
      return res.status(500).json({ error: error.message });
    }
  }

  async deleteIntegration(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId;
    const provider = req.params.provider as string;
    const providerAccountUsername = req.query.providerAccountUsername as string | undefined;
    const authType = req.query.authType as IntegrationAuthType | undefined;

    if (!userId) {
      return res.status(400).json({ error: "Unauthorized: Missing user ID." });
    }

    try {
      await this.integrationAppService.deleteIntegration(
        userId,
        provider,
        providerAccountUsername,
        authType
      );
      this.loggerService.info(`Integration deleted. userId: ${userId}, provider: ${provider}, providerAccountUsername: ${providerAccountUsername}, ip: ${req.ip}`);
      return res.json({ success: true });
    } catch (error: any) {
      this.loggerService.error(`Delete integration error for provider ${provider}: ${error.message}, ip: ${req.ip}`);
      return res.status(error.message?.includes('No integration found') ? 404 : 500).json({ error: error.message });
    }
  }

  async listConnectedIntegrations(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId;

    if (!userId) {
      return res.status(400).json({ error: "Unauthorized: Missing user ID." });
    }

    try {
      const result = await this.integrationAppService.listConnectedIntegrations(userId);

      const hasGoogleConnection = result.integrations.some(integration => integration.provider === 'google');

      const googleAccounts = this.googleIntegrationAppService && hasGoogleConnection
        ? (await this.googleIntegrationAppService.listAccounts(userId)).accounts : [];

      const integrations = result.integrations.filter(({ provider }) =>
        provider === 'google' || this.configService.getOptionalBoolean(`integrations.${provider}.enabled`) === true
      ).flatMap(integration => {
        if (integration.provider !== 'google') return [integration];

        const account = googleAccounts.find(candidate => candidate.providerAccountId === integration.providerAccountId);

        return account ? [{ ...integration, ...workspaceAccount(account), metadata: undefined }] : [];
      });

      const microsoftAccounts = this.microsoftIntegrationAppService
        ? (await this.microsoftIntegrationAppService.listAccounts(userId)).accounts : [];

      return res.json({ integrations: [...integrations, ...microsoftAccounts.map(account => ({ ...workspaceAccount(account), authType: 'oauth' }))] });
    } catch (error: any) {
      this.loggerService.error(`List connected integrations error: ${error.message}, ip: ${req.ip}`);

      return res.status(500).json({ error: "Failed to list connected integrations." });
    }
  }

  async handleSpotifyOAuthCallback(req: Request, res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');

    const { code, state } = req.query;
    const codeStr = Array.isArray(code) ? code[0] : code;
    const stateStr = Array.isArray(state) ? state[0] : state;

    try {
      const result = await this.spotifyIntegrationAppService.handleOAuthCallback(codeStr as string, stateStr as string, req.ip as string);

      this.loggerService.info(`Integration connected. userId: ${result.userId}, provider: spotify, providerAccountId: ${result.providerAccountId}, providerAccountUsername: ${result.providerAccountUsername}, scopes: ${result.scopes?.join(',') ?? []}, ip: ${req.ip}`);

      return this.handleConnectedResponse(res, result.postConnectRedirectUri, 'spotify');
    } catch (error: any) {
      if (error instanceof AppError) {
        this.loggerService.error(`[OAuth] Spotify OAuth callback error: ${error.message}, ip: ${req.ip}`, error.details);
        return res.status(error.statusCode).json(error.toJSON());
      }
      this.loggerService.error(`[OAuth] Spotify OAuth callback error: ${error.message}, ip: ${req.ip}`);
      return res.status(500).json({ error: error.message });
    }
  }

  async listAvailableIntegrations(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId;
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized: Missing user ID." });
    }

    try {
      const result = await this.oauthFlowAppService.listAvailableIntegrations();
      return res.json({ integrations: result.integrations });
    } catch (error: any) {
      this.loggerService.error(`[OAuth] List available integrations error: ${error.message}, ip: ${req.ip}`);
      return res.status(500).json({ error: "Failed to list available integrations." });
    }
  }

  async startOAuth(req: AuthenticatedRequest, res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');

    const userId = req.userId;
    if (!userId) {
      this.loggerService.info(`[OAuth] Unauthorized access attempt. Missing user ID. ip: ${req.ip}`);
      return res.status(401).json({ error: "Unauthorized" });
    }

    const redirectUri = req.query.redirectUri as string | undefined;
    if (!redirectUri) {
      this.loggerService.warn(`[OAuth] Missing redirectUri in startOAuth. userId: ${userId}, ip: ${req.ip}`);
      return res.status(400).json({ error: "Missing redirectUri in temp state." });
    }

    const provider = req.params.provider as string;
    this.loggerService.info(`[OAuth] OAuth flow started. userId: ${userId}, provider: ${provider}, ip: ${req.ip}`);

    try {
      const { oauthUrl } = await this.oauthFlowAppService.startOAuthFlow(userId, provider, redirectUri);
      return res.redirect(oauthUrl);
    } catch (error: any) {
      if (error instanceof AppError) {
        this.loggerService.error(`[OAuth] StartOAuth error: ${error.message}, ip: ${req.ip}`, error.details);
        return res.status(error.statusCode).json(error.toJSON());
      }
      this.loggerService.error(`[OAuth] StartOAuth error: ${error.message}, ip: ${req.ip}`);
      return res.status(500).json({ error: error.message });
    }
  }

  async startIntegrationFlow(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId;
    const { challenge, redirectUri } = req.body;
    if (!userId || !challenge) {
      return res.status(400).json({ error: "Missing required parameters." });
    }

    const allowedUrls = this.configService.getStringArray("frontendAllowedUrls");
    const androidRedirectUris = this.configService.getOptionalStringArray('auth.clients.mobile.android.redirectUris') ?? [];
    if (!isAllowedIntegrationReturnUri(redirectUri, allowedUrls, androidRedirectUris)) {
      this.loggerService.warn(`[OAuth] Invalid redirectUri in startIntegrationFlow. userId: ${userId}, ip: ${req.ip}`);
      return res.status(400).json({ error: "Invalid redirectUri." });
    }

    this.loggerService.info(`[Audit] OAuth integration flow starting. userId: ${userId}, ip: ${req.ip}`);

    try {
      const result = await this.oauthFlowAppService.startIntegrationFlow(userId, challenge, redirectUri);

      this.loggerService.info(`[Audit] OAuth integration flow started. userId: ${userId}, ip: ${req.ip}, txnId: ${result.txnId}`);

      // txnId is the key for the app flow temp state (not the OAuth state)
      return res.json({ txnId: result.txnId });
    } catch (error: any) {
      if (error instanceof AppError) {
        this.loggerService.error(`[OAuth] StartIntegrationFlow error: ${error.message}, ip: ${req.ip}`, error.details);
        return res.status(error.statusCode).json(error.toJSON());
      }
      this.loggerService.error(`[OAuth] StartIntegrationFlow error: ${error.message}, ip: ${req.ip}`);
      return res.status(500).json({ error: error.message });
    }
  }

  async getProviderOAuthUrl(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId;
    const provider = req.params.provider as string;
    const txnId = req.query.txnId as string;

    if (!userId || !provider || !txnId) {
      return res.status(400).json({ error: "Missing required parameters." });
    }

    try {
      const result = await this.oauthFlowAppService.getProviderOAuthUrl(userId, provider, txnId);
      return res.json({ oauthUrl: result.oauthUrl });
    } catch (error: any) {
      if (error instanceof AppError) {
        this.loggerService.error(`[OAuth] Get provider OAuth URL error: ${error.message}, ip: ${req.ip}`, error.details);
        return res.status(error.statusCode).json(error.toJSON());
      }
      this.loggerService.error(`[OAuth] Get provider OAuth URL error: ${error.message}, ip: ${req.ip}`);
      return res.status(500).json({ error: error.message });
    }
  }

  async setPrimaryIntegration(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId;
    const providerParam = req.params.provider;
    const accountIdParam = req.params.accountId;

    const provider: string | undefined = Array.isArray(providerParam) ? providerParam[0] : providerParam;
    const accountId: string | undefined = Array.isArray(accountIdParam) ? accountIdParam[0] : accountIdParam;

    if (!userId || !provider || !accountId) {
      return res.status(400).json({ error: "Missing required parameters." });
    }

    try {
      await this.integrationAppService.setPrimaryIntegration(userId, provider, accountId);
      return res.status(200).json({ message: "Primary integration set successfully." });
    } catch (error: any) {
      if (error instanceof AppError) {
        this.loggerService.error(`[Integrations] Error setting primary integration for user ${userId}: ${error.message}`);
        return res.status(error.statusCode).json(error.toJSON());
      }
      this.loggerService.error(`[Integrations] Error setting primary integration for user ${userId}: ${error.message}`);
      return res.status(500).json({ error: "Failed to set primary integration." });
    }
  }

  private handleConnectedResponse(res: Response, postConnectRedirectUri?: string, provider = 'github') {
    this.loggerService.info('[OAuth] Handling connected response', {
      hasReturnTarget: Boolean(postConnectRedirectUri),
      provider,
    });

    const nonce = randomBytes(16).toString("base64");
    res.setHeader("Content-Security-Policy", `script-src 'self' 'nonce-${nonce}'`);
    if (postConnectRedirectUri) {
      const resultUri = createAndroidIntegrationResultUri(
        postConnectRedirectUri,
        provider,
        this.configService.getOptionalStringArray('auth.clients.mobile.android.redirectUris') ?? [],
      );
      if (/^[a-zA-Z][a-zA-Z0-9+\-.]*:\/\//.test(resultUri) && !resultUri.startsWith('http')) {
        return res.send(`
        <html>
          <body>
            <script nonce="${nonce}">
              window.location = "${resultUri}";
              setTimeout(function() {
                window.close();
              }, 8000);
            </script>
            <h2>Integration connected!</h2>
            <p>If your app did not open automatically, <a href="${resultUri}">click here</a>.</p>
            <p>You may now close this window.</p>
          </body>
        </html>
      `);
      }

      return res.redirect(resultUri);
    }
    return res.send(`
      <html>
        <body>
          <h2>Integration connected!</h2>
          <p>You may now close this window.</p>
        </body>
      </html>
    `);
  }

  async handleAppInstallation(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId;
    const redirectUri = req.query.redirectUri as string | undefined;

    if (!userId) {
      return res.status(400).json({ error: "Missing required parameters." });
    }

    if (!redirectUri) {
      return res.status(400).json({ error: "Missing redirect URI." });
    }

    try {
      const result = await this.githubIntegrationAppService.handleAppInstallation(userId, redirectUri);
      return res.redirect(result.installUrl);
    } catch (error: any) {
      if (error instanceof AppError) {
        return res.status(error.statusCode).json(error.toJSON());
      }
      return res.status(500).json({ error: error.message });
    }
  }

  async handleGithubAppSetupCallback(req: AuthenticatedRequest, res: Response) {
    const state = req.query.state as string;
    const installationId = req.query.installation_id as string;

    try {
      const result = await this.githubIntegrationAppService.handleAppSetupCallback(state, installationId);

      if (result.redirectUrl) {
        return res.redirect(result.redirectUrl);
      }

      if (result.postConnectRedirectUri) {
        return this.handleConnectedResponse(res, result.postConnectRedirectUri, 'github');
      }

      return res.send(`
      <html>
        <body>
          <h2>GitHub App installed!</h2>
          <p>You may now close this window.</p>
        </body>
      </html>
    `);
    } catch (error: any) {
      if (error instanceof AppError) {
        this.loggerService.warn("[GitHubAppSetup] Request rejected", { code: error.code });
        return res.status(error.statusCode).json(error.toJSON());
      }
      this.loggerService.error("[GitHubAppSetup] Unexpected failure", { category: "internal" });
      return res.status(500).json({ error: "Failed to complete GitHub App setup." });
    }
  }

  async startAppInstallFlow(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId;
    const { challenge, redirectUri } = req.body;
    if (!userId || !challenge) {
      return res.status(400).json({ error: "Missing required parameters." });
    }

    try {
      const result = await this.githubIntegrationAppService.startAppInstallFlow(userId, challenge, redirectUri);
      return res.json({ txnId: result.txnId });
    } catch (error: any) {
      if (error instanceof AppError) {
        this.loggerService.error(`[GitHubAppInstall] Start flow error: ${error.message}, ip: ${req.ip}`, error.details);
        return res.status(error.statusCode).json(error.toJSON());
      }
      this.loggerService.error(`[GitHubAppInstall] Start flow error: ${error.message}, ip: ${req.ip}`);
      return res.status(500).json({ error: error.message });
    }
  }

  async getAppInstallUrl(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId;
    const txnId = req.query.txnId as string;

    if (!userId || !txnId) {
      return res.status(400).json({ error: "Missing required parameters." });
    }

    try {
      const result = await this.githubIntegrationAppService.getAppInstallUrl(userId, txnId);
      return res.json({ installUrl: result.installUrl });
    } catch (error: any) {
      if (error instanceof AppError) {
        return res.status(error.statusCode).json(error.toJSON());
      }
      this.loggerService.error("[GitHubAppInstall] Failed to create installation URL", { category: "internal" });
      return res.status(500).json({ error: "Failed to start GitHub App installation." });
    }
  }

  async handleGithubAppOAuthAuthorize(req: AuthenticatedRequest, res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');

    const userId = req.userId;
    const redirectUri = req.query.redirectUri as string | undefined;

    if (!userId) {
      this.loggerService.info(`[GitHubAppOAuth] Unauthorized access attempt. Missing user ID. ip: ${req.ip}`);
      return res.status(401).json({ error: "Unauthorized" });
    }

    try {
      const { redirectUrl } = await this.githubIntegrationAppService.handleAppOAuthAuthorize(userId, redirectUri!);
      return res.redirect(redirectUrl);
    } catch (error: any) {
      if (error instanceof AppError) {
        this.loggerService.warn("[GitHubAppOAuth] Authorization request rejected", { code: error.code });
        return res.status(error.statusCode).json(error.toJSON());
      }
      this.loggerService.error("[GitHubAppOAuth] Authorization request failed", { category: "internal" });
      return res.status(500).json({ error: "Failed to authorize GitHub App access." });
    }
  }

  async handleGithubAppOAuthCallback(req: Request, res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');

    const { code, state } = req.query;
    const codeStr = Array.isArray(code) ? code[0] : code;
    const stateStr = Array.isArray(state) ? state[0] : state;

    try {
      const result = await this.githubIntegrationAppService.handleAppOAuthCallback(codeStr as string, stateStr as string, req.ip as string);

      // If result.redirect is set, redirect there
      return this.handleConnectedResponse(res, result.redirect, 'github');
    } catch (error: any) {
      if (error instanceof AppError) {
        this.loggerService.warn("[GitHubAppOAuth] Callback rejected", { code: error.code });
        return res.status(error.statusCode).json(error.toJSON());
      }
      this.loggerService.error("[GitHubAppOAuth] Callback failed", { category: "internal" });
      return res.status(500).json({ error: "Failed to complete GitHub authorization." });
    }
  }

  async startGithubAppOAuthFlow(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId;
    const { challenge, redirectUri } = req.body;

    if (!userId || !challenge) {
      return res.status(400).json({ error: "Missing required parameters." });
    }

    try {
      const result = await this.githubIntegrationAppService.startAppOAuthFlow(userId, challenge, redirectUri);
      res.json({ txnId: result.txnId });
    } catch (error: any) {
      if (error instanceof AppError) {
        this.loggerService.error(`[GitHubAppOAuth] Start flow error: ${error.message}, ip: ${req.ip}`, error.details);
        return res.status(error.statusCode).json(error.toJSON());
      }
      this.loggerService.error(`[GitHubAppOAuth] Start flow error: ${error.message}, ip: ${req.ip}`);
      return res.status(500).json({ error: error.message });
    }
  }

  async getGithubAppOAuthUrl(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId;
    const txnId = req.query.txnId as string;

    if (!userId || !txnId) {
      return res.status(400).json({ error: "Missing required parameters." });
    }

    try {
      const result = await this.githubIntegrationAppService.getAppOAuthUrl(userId, txnId);
      return res.json({ oauthUrl: result.oauthUrl });
    } catch (error: any) {
      if (error instanceof AppError) {
        this.loggerService.error(`[GitHubAppOAuth] Get URL error: ${error.message}, ip: ${req.ip}`, error.details);
        return res.status(error.statusCode).json(error.toJSON());
      }
      this.loggerService.error(`[GitHubAppOAuth] Get URL error: ${error.message}, ip: ${req.ip}`);
      return res.status(500).json({ error: error.message });
    }
  }

  async linkGithubAppInstallation(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId;
    const { installationId, accountLogin, accountType } = req.body;

    if (!userId || !installationId || !accountLogin) {
      return res.status(400).json({ error: "Missing required parameters." });
    }

    try {
      const result = await this.githubIntegrationAppService.linkAppInstallation(userId, installationId, accountLogin, accountType);
      return res.json(result);
    } catch (error: any) {
      if (error instanceof AppError) {
        this.loggerService.error(`[GitHubAppOAuth] Link installation error: ${error.message}`, error.details);
        return res.status(error.statusCode).json(error.toJSON());
      }
      this.loggerService.error(`[GitHubAppOAuth] Link installation error: ${error.message}`);
      return res.status(500).json({ error: error.message });
    }
  }

  async listGithubAppRepositories(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) return res.status(401).json({ error: "Authentication required" });
    const installationId = String(req.params.installationId);
    if (!/^[1-9]\d{0,19}$/.test(installationId)) {
      return res.status(400).json({ error: "Invalid GitHub installation ID" });
    }
    res.setHeader("Cache-Control", "no-store");
    try {
      const repositories = await this.githubIntegrationAppService.listAppRepositories(req.userId, installationId);
      return res.json({ repositories });
    } catch (error) {
      if (error instanceof AppError) return res.status(error.statusCode).json(error.toJSON());
      this.loggerService.error("Unable to list GitHub installation repositories", error);
      return res.status(503).json({ error: "GitHub repository discovery is unavailable" });
    }
  }

  async listGithubAppInstallations(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId;
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized: Missing user ID." });
    }

    try {
      const scope = req.query.scope;
      if (scope !== undefined && scope !== "linked") {
        return res.status(400).json({ error: "Invalid GitHub installation scope" });
      }
      res.setHeader("Cache-Control", "no-store");
      const result = await this.githubIntegrationAppService.listAppInstallations(userId, scope);
      return res.json({ installations: result.installations });
    } catch (error: any) {
      if (error instanceof AppError) {
        this.loggerService.error(`[GitHubAppOAuth] Error fetching installations: ${error.message}`, error.details);
        return res.status(error.statusCode).json(error.toJSON());
      }
      this.loggerService.error(`[GitHubAppOAuth] Error fetching installations: ${error.message}`);
      return res.status(500).json({ error: error.message });
    }
  }
}
