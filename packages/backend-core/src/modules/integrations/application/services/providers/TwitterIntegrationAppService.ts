import { OAuth2, OAuth2Token, Client } from "@xdevplatform/xdk";
import { inject, injectable } from "inversify";
import { IntegrationAppService } from "../integrations/IntegrationAppService.js";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import { OAuthTempStateStore } from "../../../../../shared/interfaces/OauthTokenStore.js";
import { IntegrationTypes } from "../../../infrastructure/di/types.js";
import { ConfigService } from "@gaia-framework/config";
import { LoggerService } from "../../../../../core/domain/ports/services/LoggerService.js";

@injectable()
export class TwitterIntegrationAppService {
  constructor(
    @inject(IntegrationTypes.OAuthTempStateStore) private readonly tempStateStore: OAuthTempStateStore,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(IntegrationTypes.IntegrationAppService) private readonly integrationAppService: IntegrationAppService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    private readonly clientFactory = (opts: any) => new Client(opts),
    private readonly oauth2Factory = (opts: any) => new OAuth2(opts)
  ) { }

  async handleOAuthCallback(codeStr: string, stateStr: string, ip: string) {
    const tempState = await this.tempStateStore.consumeTempState(stateStr);
    if (!tempState) {
      return { error: "Invalid or expired state.", status: 400 };
    }

    const { userId, codeVerifier, txnId, redirectUri } = tempState;

    const oauth2 = this.oauth2Factory({
      clientId: this.configService.getString("integrations.x.oauth.clientId"),
      clientSecret: this.configService.getString("integrations.x.oauth.clientSecret"),
      redirectUri: this.configService.getString("integrations.x.oauth.redirectUri"),
      scope: this.configService.getStringArray("integrations.x.oauth.scopes"),
    });

    try {
      const tokens: OAuth2Token = await oauth2.exchangeCode(codeStr, codeVerifier);

      const expiresAt = tokens.expires_in
        ? new Date(Date.now() + tokens.expires_in * 1000)
        : undefined;

      const client = this.clientFactory({ accessToken: tokens.access_token });
      const userInfo = await client.users.getMe();
      const providerAccountId = userInfo?.data?.id;
      const providerAccountUsername = userInfo?.data?.username;
      const scopes = tokens.scope ? tokens.scope.split(' ') : [];

      if (!providerAccountId || !providerAccountUsername) {
        return { error: "Failed to retrieve Twitter user identifier or username.", status: 500, userId };
      }

      await this.integrationAppService.connectIntegration(
        userId,
        'x',
        providerAccountId,
        providerAccountUsername,
        {
          accessToken: tokens.access_token,
          refreshToken: tokens.refresh_token,
          expiresAt,
          scopes
        },
        stateStr
      );

      if (txnId) {
        await this.tempStateStore.deleteTempState(txnId);
      }

      return {
        userId,
        providerAccountId,
        providerAccountUsername,
        scopes,
        postConnectRedirectUri: redirectUri
      };
    } catch (error: any) {
      this.loggerService.error(`[OAuth] X (Twitter) OAuth callback error: ${error.message}, ip: ${ip}`);
      return { error: error.message, status: 500, userId };
    }
  }
}
