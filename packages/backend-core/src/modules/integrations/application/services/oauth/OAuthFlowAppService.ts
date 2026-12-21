import { randomBytes } from "node:crypto";
import { inject } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { GithubService } from "../../../../../core/infrastructure/ai/tools/implementations/github/GithubService.js";
import { SpotifyToolService } from "../../../../../core/infrastructure/ai/tools/implementations/spotify/SpoitifyToolService.js";
import { TwitterToolService } from "../../../../../core/infrastructure/ai/tools/implementations/twitter/TwitterToolService.js";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import { OAuthTempStateStore } from "../../../../../shared/interfaces/OauthTokenStore.js";
import { AppError } from "../../../../../shared/types/errorTypes.js";
import { IntegrationTypes } from "../../../infrastructure/di/types.js";
import { isAllowedIntegrationReturnUri } from "../../../infrastructure/utils/index.js";

import { githubIntegrationMethods, requireGitHubIntegrationMethod } from '../../../../../shared/integrations/github/GitHubIntegrationConfiguration.js';

export class OAuthFlowAppService {
  constructor(
    @inject(IntegrationTypes.OAuthTempStateStore) private readonly tempStateStore: OAuthTempStateStore,
    @inject(CoreTypes.TwitterToolService) private readonly twitterToolService: TwitterToolService,
    @inject(CoreTypes.GithubService) private readonly githubService: GithubService,
    @inject(CoreTypes.SpotifyToolService) private readonly spotifyToolService: SpotifyToolService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) { }

  async startOAuthFlow(userId: string, provider: string, redirectUri: string): Promise<{ oauthUrl: string }> {
    if (provider === 'github') requireGitHubIntegrationMethod(this.configService, 'oauth');
    const allowedUrls = this.configService.getStringArray("frontendAllowedUrls");
    const androidRedirectUris = this.configService.getOptionalStringArray('auth.clients.mobile.android.redirectUris') ?? [];
    if (!redirectUri || !isAllowedIntegrationReturnUri(redirectUri, allowedUrls, androidRedirectUris)) {
      throw new AppError(400, "Invalid redirectUri.", { code: "invalid_redirect_uri" });
    }

    const txnId = randomBytes(16).toString("hex");
    await this.tempStateStore.createTempState(userId, txnId, {
      expiresAt: Date.now() + 5 * 60 * 1000,
      redirectUri,
      type: 'oauth'
    });

    let oauthUrl: string;
    if (provider === 'github') {
      const githubUrl = await this.githubService.generateAuthorizationUrl(userId, redirectUri, txnId);
      oauthUrl = githubUrl.url;
    } else if (provider === 'x') {
      const twitterUrl = await this.twitterToolService.generateAuthorizationUrl(userId, redirectUri, txnId);
      oauthUrl = twitterUrl.url;
    } else if (provider === 'spotify') {
      const spotifyUrl = await this.spotifyToolService.generateAuthorizationUrl(userId, redirectUri, txnId);
      oauthUrl = spotifyUrl.url;
    } else {
      throw new AppError(400, "Unknown provider.", { code: "unknown_provider", details: { provider } });
    }

    return { oauthUrl };
  }

  async startIntegrationFlow(userId: string, challenge: string, redirectUri: string): Promise<{ txnId: string }> {
    const txnId = randomBytes(16).toString("hex");
    await this.tempStateStore.createTempState(userId, txnId, {
      challenge,
      expiresAt: Date.now() + 5 * 60 * 1000,
      redirectUri,
      type: 'oauth'
    });
    return { txnId };
  }

  async getProviderOAuthUrl(userId: string, provider: string, txnId: string): Promise<{ oauthUrl: string }> {
    if (provider === 'github') requireGitHubIntegrationMethod(this.configService, 'oauth');
    if (!userId || !provider || !txnId) {
      throw new AppError(400, "Missing required parameters.", { code: "missing_required_parameters" });
    }

    const tempState = await this.tempStateStore.getTempState(txnId);
    if (!tempState || tempState.userId !== userId) {
      throw new AppError(404, "Not found.", { code: "not_found", details: { txnId, userId } });
    }

    const redirectUri = tempState.redirectUri;
    if (!redirectUri) {
      throw new AppError(400, "Missing redirectUri in temp state.", { code: "missing_redirect_uri", details: { txnId } });
    }

    if (provider === 'github') {
      const githubUrl = await this.githubService.generateAuthorizationUrl(userId, redirectUri, txnId);
      return { oauthUrl: githubUrl.url };
    }
    if (provider === 'x') {
      const twitterUrl = await this.twitterToolService.generateAuthorizationUrl(userId, redirectUri, txnId);
      return { oauthUrl: twitterUrl.url };
    }
    if (provider === 'spotify') {
      const spotifyUrl = await this.spotifyToolService.generateAuthorizationUrl(userId, redirectUri, txnId);
      return { oauthUrl: spotifyUrl.url };
    }
    throw new AppError(400, "Unknown provider.", { code: "unknown_provider", details: { provider } });
  }

  async listAvailableIntegrations(): Promise<{ integrations: any[] }> {
    const github = githubIntegrationMethods(this.configService);
    const availableIntegrations = [
      { provider: 'x', name: 'X (Twitter)', description: 'X (Twitter) integration', enabled: true },
      { provider: 'github', name: 'GitHub', description: 'GitHub integration', enabled: true,
        supportsOAuthFlow: github.oauth, supportsAppInstallFlow: github.appInstall,
        supportsAppOAuthFlow: github.appOAuth, supportsAppInstallationLink: github.appLink },
      { provider: 'spotify', name: 'Spotify', description: 'Spotify integration', enabled: true },
      {
        provider: 'google',
        name: 'Google',
        description: 'Gmail, Google Drive, Contacts and Calendar',
        enabled: true,
        capabilities: [
          { id: 'contacts.read', name: 'Find contacts', description: 'Search the selected address book.' },
          { id: 'contacts.write', name: 'Manage contacts', description: 'Save reviewed contact changes.' },
          { id: 'gmail.drafts', name: 'Save Gmail drafts', description: 'Save reviewed drafts to your mailbox.' },
          { id: 'gmail.organize', name: 'Organize Gmail', description: 'Review changes to selected messages.' },
          { id: 'drive.create', name: 'Create Drive files', description: 'Save reviewed documents and folders.' },
          { id: 'drive.write', name: 'Edit Google Docs and copy files', description: 'Review text changes in supported Google Docs or copy private Drive files accessible to GAIA.' },
          { id: 'gmail.read', name: 'Read Gmail', description: 'Search and read messages, threads and attachments.' },
          { id: 'gmail.send', name: 'Send Gmail', description: 'Send messages after explicit approval.' },
          { id: 'drive.read', name: 'Read Google Drive', description: 'Search, read, export and download files.' },
          { id: 'calendar.read', name: 'Read Google Calendar', description: 'Find events and check availability.' },
          {
            id: 'calendar.write',
            name: 'Manage Google Calendar events',
            description: 'Create, update, cancel and respond after explicit approval.'
          },
        ]
      },
      {
        provider: 'microsoft',
        name: 'Microsoft',
        description: 'Outlook, OneDrive, Contacts and Calendar',
        enabled: true,
        capabilities: [
          { id: 'contacts.read', name: 'Find contacts', description: 'Search the selected address book.' },
          { id: 'contacts.write', name: 'Create contacts', description: 'Review new contacts before saving. Edit existing contacts in Outlook.' },
          { id: 'outlook.drafts', name: 'Save Outlook drafts', description: 'Save reviewed drafts to your mailbox.' },
          { id: 'outlook.organize', name: 'Organize Outlook', description: 'Review changes to selected messages.' },
          { id: 'onedrive.create', name: 'Create OneDrive files', description: 'Save reviewed files and folders in the GAIA app folder.' },
          { id: 'onedrive.write', name: 'Organize OneDrive files', description: 'Rename, move or copy supported private files after review.' },
          {
            id: 'outlook.read',
            name: 'Read Outlook email',
            description: 'Search and read messages, conversations and attachments.'
          },
          { id: 'outlook.send', name: 'Send Outlook email', description: 'Send messages and replies after explicit approval.' },
          { id: 'onedrive.read', name: 'Read OneDrive', description: 'Browse, search, read and download accessible files.' },
          { id: 'calendar.read', name: 'Read Outlook Calendar', description: 'Find events and check availability.' },
          {
            id: 'calendar.write',
            name: 'Manage Outlook Calendar events',
            description: 'Create, update, cancel and respond after explicit approval.'
          },
        ]
      },
    ];

    return {
      integrations: availableIntegrations.filter(({ provider }) =>
        this.configService.getOptionalBoolean(`integrations.${provider}.enabled`) === true
          && (provider !== 'github' || github.oauth || github.appOAuth)
      ),
    };
  }
}
