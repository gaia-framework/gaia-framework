import { Client, generateCodeChallenge, generateCodeVerifier, OAuth2 } from '@xdevplatform/xdk';
import { injectable, inject } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import { randomBytes } from 'node:crypto';
import { OAuthRefreshInProgressError, OAuthRefreshRejectedError, OAuthTokenStore, OAuthTempStateStore } from '../../../../../../shared/interfaces/OauthTokenStore.js';
import { OAuthToken } from '../../../../../../shared/domain/models/OAuthToken.js';
import CoreTypes from '../../../../di/types.js';
import { LoggerService } from '../../../../../../main.js';
import { SharedTypes } from '../../../../../../shared/di/types.js';
import { NotificationAppService } from '../../../../../../shared/application/services/notifications/NotificationAppService.js';

@injectable()
export class TwitterToolService {
  constructor(
    @inject(SharedTypes.OAuthTempStateStore) private readonly tempStateStore: OAuthTempStateStore,
    @inject(SharedTypes.OAuthTokenStore) private readonly tokenStore: OAuthTokenStore,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(SharedTypes.NotificationAppService) private readonly notificationAppService: NotificationAppService,
  ) { }

  async generateAuthorizationUrl(userId: string, postConnectRedirectUri?: string, txnId?: string): Promise<{ url: string }> {
    const oauth2 = new OAuth2({
      clientId: this.configService.getString("integrations.x.oauth.clientId"),
      clientSecret: this.configService.getString("integrations.x.oauth.clientSecret"),
      redirectUri: this.configService.getString("integrations.x.oauth.redirectUri"),
      scope: this.configService.getStringArray("integrations.x.oauth.scopes"),
    });

    const codeVerifier = generateCodeVerifier();
    const codeChallenge = await generateCodeChallenge(codeVerifier);
    await oauth2.setPkceParameters(codeVerifier, codeChallenge);

    const state = randomBytes(16).toString('hex');
    await this.tempStateStore.createTempState(userId, state, {
      codeVerifier,
      expiresAt: Date.now() + 10 * 60 * 1000,
      redirectUri: postConnectRedirectUri,
      txnId,
      type: "oauth"
    });

    const url = await oauth2.getAuthorizationUrl(state);
    return { url };
  }

  async removeXIntegration(userId: string, accountUsername?: string): Promise<void> {
    const tokens = await this.tokenStore.findAllByUser(userId, 'x');
    if (!tokens || tokens.length === 0) {
      return;
    }

    if (accountUsername) {
      // Remove only the integration for the specified account username
      const token = tokens.find(t => t.providerAccountUsername === accountUsername);
      if (token && token.providerAccountId) {
        await this.tokenStore.deleteTokens(userId, 'x', token.providerAccountId);
      }
    } else {
      // Remove all integrations for this provider
      for (const token of tokens) {
        if (token.providerAccountId) {
          await this.tokenStore.deleteTokens(userId, 'x', token.providerAccountId);
        }
      }
    }
  }

  private async getValidTokens(userId: string, oauthToken?: OAuthToken | null): Promise<OAuthToken> {
    const credential = await this.resolveXCredential(userId, oauthToken);
    if (!credential.accessToken) {
      throw new Error('No X (Twitter) access token found for user');
    }
    if (!credential.expiresAt || credential.expiresAt >= new Date()) return credential;
    return this.refreshExpiredXCredential(userId, credential);
  }

  private async resolveXCredential(userId: string, credential?: OAuthToken | null): Promise<OAuthToken> {
    if (credential) return credential;
    const credentials = await this.tokenStore.getTokens(userId, 'x');
    if (!credentials?.length) throw new Error('No X (Twitter) access token found for user');
    const primary = credentials.find(candidate => candidate.isPrimary);
    if (!primary) throw new Error('No primary X (Twitter) access token found for user');
    return primary;
  }

  private async refreshExpiredXCredential(userId: string, credential: OAuthToken): Promise<OAuthToken> {
    if (!credential.refreshToken) {
      const marked = await this.tokenStore.markReconnectRequired(credential, 'no_refresh_token');
      if (marked) await this.createReconnectRequiredNotificationBestEffort(userId, marked, 'no_refresh_token');
      throw new Error('Twitter access token expired and no refresh token available. Please reconnect your account.');
    }

    try {
      return await this.refreshCredential(credential);
    } catch (error) {
      return this.handleXRefreshFailure(userId, credential, error);
    }
  }

  private async handleXRefreshFailure(
    userId: string,
    credential: OAuthToken,
    error: unknown,
  ): Promise<never> {
    if (error instanceof OAuthRefreshInProgressError) throw error;
    if (error instanceof OAuthRefreshRejectedError) {
      if (error.notificationOwner) {
        await this.createReconnectRequiredNotificationBestEffort(
          userId,
          error.credential ?? credential,
          'refresh_failed',
        );
      }
      throw new Error('Twitter access token expired and was rejected. Please reconnect your account.', { cause: error });
    }
    this.loggerService.warn('[TwitterToolService] Access token refresh failed temporarily');
    throw new Error('Twitter access token refresh is temporarily unavailable. Please try again.', { cause: error });
  }

  async listXIntegrations(userId: string): Promise<{ provider: string, accountUsername: string, connectedAt: Date }[]> {
    const tokens = await this.tokenStore.findAllByUser(userId, 'x');
    return tokens.map(t => ({
      provider: t.provider,
      accountUsername: t.providerAccountUsername,
      connectedAt: t.createdAt,
    }));
  }

  private async getUserClient(userId: string, tokens?: OAuthToken | null): Promise<Client> {
    const validTokens = await this.getValidTokens(userId, tokens);
    return this.createUserClient(validTokens);
  }

  private createUserClient(credential: OAuthToken): Client {
    if (!credential.accessToken) {
      throw new Error('No X (Twitter) access token found for user');
    }
    return new Client({ accessToken: credential.accessToken });
  }

  async refreshAccessToken(userId: string, refreshToken: string): Promise<OAuthToken> {
    const tokens = await this.tokenStore.getTokens(userId, 'x');
    const credential = tokens.find(token => token.refreshToken === refreshToken);
    if (!credential) throw new Error('No X (Twitter) refresh credential found for user');
    return this.refreshCredential(credential);
  }

  private async refreshCredential(credential: OAuthToken): Promise<OAuthToken> {
    return this.tokenStore.refreshCredential(credential, async current => {
      if (!current.refreshToken) throw new Error('No X (Twitter) refresh credential found for user');
    const params = new URLSearchParams();
    params.append('refresh_token', current.refreshToken);
    params.append('grant_type', 'refresh_token');
    params.append('client_id', this.configService.getString("integrations.x.oauth.clientId"));

    const response = await fetch('https://api.x.com/2/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });

    if (response.status === 400 || response.status === 401) {
      throw new OAuthRefreshRejectedError('provider_rejected_refresh');
    }
    if (!response.ok) {
      throw new Error('X refresh provider is temporarily unavailable');
    }

    const data: any = await response.json();

      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token || current.refreshToken,
        expiresAt: new Date(Date.now() + (data.expires_in * 1000)),
        scopes: current.scopes,
      };
    });
  }

  async getUserInformation(username: string, userId: string): Promise<any> {
    const client = await this.getUserClient(userId);
    const userResponse = await client.users.getByUsername(username);
    return JSON.stringify(userResponse);
  }

  async getUserPosts(accountHandle: string, userId: string): Promise<any> {
    const client = await this.getUserClient(userId);
    const response = await client.posts.searchAll(`from:${accountHandle}`);
    return JSON.stringify(response);
  }

  async getUserBookmarks(userId: string): Promise<any> {
    const primary = await this.getValidTokens(userId);
    if (!primary.providerAccountId) {
      throw new Error('The primary X (Twitter) integration is missing its account ID. Please reconnect your account.');
    }

    const client = this.createUserClient(primary);
    const bookmarksResponse = await client.users.getBookmarks(primary.providerAccountId);
    const bookmarks = bookmarksResponse.data || [];

    // Fetch each tweet and aggregate text + URL
    const results = [];
    for (const bookmark of bookmarks) {
      const tweetId = bookmark.id;
      if (!tweetId) continue;

      let tweetText: string;
      let tweetAuthor: string;

      try {

        const tweetResponse = await client.posts.getById(tweetId, {
          expansions: ['author_id'],
          'user.fields': ['username']
        });
        tweetText = tweetResponse?.data?.text || '';
        const authorId = tweetResponse?.data?.authorId;
        const author = tweetResponse?.includes?.users?.find(u => u.id === authorId);
        tweetAuthor = author?.username || '';
      } catch (e: any) {
        tweetText = `Error fetching X post: ${e.message}`;
        tweetAuthor = '';
      }

      const tweetUrl = `https://x.com/${tweetAuthor}/status/${tweetId}`;
      results.push({
        id: tweetId,
        text: tweetText,
        url: tweetUrl
      });
    }

    return JSON.stringify(results);
  }

  async getUserIdByHandle(username: string, userId: string): Promise<string | null> {
    const client = await this.getUserClient(userId);
    const userResponse = await client.users.getByUsername(username);
    return userResponse?.data?.id ?? null;
  }

  private async createReconnectRequiredNotificationBestEffort(
    userId: string,
    token: OAuthToken,
    reason: 'refresh_failed' | 'no_refresh_token',
  ): Promise<void> {
    try {
      await this.notificationAppService.createNotification({
        userId,
        type: 'integration.reconnect_required',
        title: 'X reconnection required',
        preview: `Your X integration (${token.providerAccountUsername}) needs to be reconnected.`,
        priority: 'high',
        sourceType: 'integration',
        sourceId: token.providerAccountId,
        metadata: {
          provider: 'x',
          providerAccountId: token.providerAccountId,
          providerAccountUsername: token.providerAccountUsername,
          reason,
        },
        action: {
          type: 'open_settings',
          href: '/#settings/integrations',
          label: 'Open integrations',
        },
      });
    } catch (error) {
      this.loggerService.warn('[TwitterToolService] Failed to create reconnect-required notification', {
        userId,
        providerAccountId: token.providerAccountId,
        reason,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
