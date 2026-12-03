import { inject, injectable } from "inversify";
import { IntegrationAppService } from "../integrations/IntegrationAppService.js";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import { OAuthTempStateStore } from "../../../../../shared/interfaces/OauthTokenStore.js";
import { IntegrationTypes } from "../../../infrastructure/di/types.js";
import { LoggerService } from "../../../../../core/domain/ports/services/LoggerService.js";
import { ConfigService } from "@gaia-framework/config";
import { AppError } from "../../../../../shared/types/errorTypes.js";
import { SpotifyToolService } from "../../../../../core/infrastructure/ai/tools/implementations/spotify/SpoitifyToolService.js";

@injectable()
export class SpotifyIntegrationAppService {
  constructor(
    @inject(IntegrationTypes.OAuthTempStateStore) private readonly tempStateStore: OAuthTempStateStore,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(IntegrationTypes.IntegrationAppService) private readonly integrationAppService: IntegrationAppService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.SpotifyToolService) private readonly spotifyToolService: SpotifyToolService
  ) { }

  async handleOAuthCallback(codeStr: string, stateStr: string, ip: string) {
    if (typeof codeStr !== "string" || typeof stateStr !== "string") {
      this.loggerService.warn('[OAuth] Invalid code or state parameter');
      throw new AppError(400, "Invalid code or state parameter.", { code: "invalid_code_or_state" });
    }

    const tempState = await this.tempStateStore.consumeTempState(stateStr);
    if (!tempState) {
      this.loggerService.warn('[OAuth] Invalid or expired state');
      throw new AppError(400, "Invalid or expired state.", { code: "invalid_or_expired_state" });
    }

    const { userId, txnId, redirectUri } = tempState;

    try {
      // Exchange code for access token
      const redirectUriConfig = this.configService.getString("integrations.spotify.oauth.redirectUri");
      const tokenData = await this.spotifyToolService.exchangeCodeForToken(codeStr, redirectUriConfig);
      if (!tokenData.access_token) {
        throw new AppError(500, "Failed to retrieve Spotify access token.", { code: "no_access_token", details: tokenData });
      }

      // Get user info from Spotify
      const userInfo: any = await this.spotifyToolService.fetchUserInfo(tokenData.access_token);

      const providerAccountId = userInfo.id;
      const providerAccountUsername = userInfo.display_name || userInfo.id;
      const scopes = tokenData.scope ? tokenData.scope.split(' ') : [];

      if (!providerAccountId || !providerAccountUsername) {
        throw new AppError(500, "Failed to retrieve Spotify user identifier or username.", { code: "user_info_invalid", details: userInfo });
      }

      const expiresAt = tokenData.expires_in
        ? new Date(Date.now() + tokenData.expires_in * 1000)
        : undefined;

      await this.integrationAppService.connectIntegration(
        userId,
        'spotify',
        providerAccountId,
        providerAccountUsername,
        {
          accessToken: tokenData.access_token,
          refreshToken: tokenData.refresh_token,
          expiresAt,
          scopes
        },
        stateStr
      );

      if (txnId) {
        await this.tempStateStore.deleteTempState(txnId);
      }

      this.loggerService.info(`Integration connected. userId: ${userId}, provider: spotify, providerAccountId: ${providerAccountId}, providerAccountUsername: ${providerAccountUsername}, scopes: ${scopes.join(',')}, ip: ${ip}`);

      return {
        userId,
        providerAccountId,
        providerAccountUsername,
        scopes,
        postConnectRedirectUri: redirectUri
      };
    } catch (error: any) {
      this.loggerService.error(`[OAuth] Spotify OAuth callback error: ${error.message}, ip: ${ip}`);
      if (error instanceof AppError) {
        throw error;
      }

      throw new AppError(500, error.message || "Spotify OAuth callback error.", { code: "spotify_callback_error", details: { error } });
    }
  }
}
