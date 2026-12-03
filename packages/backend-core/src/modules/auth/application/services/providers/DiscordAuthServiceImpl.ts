import { trimTrailingSlashes } from "../../../../../shared/utils/trimSlashes.js";
import { inject, injectable } from "inversify";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import { ConfigService } from "@gaia-framework/config";
import { DiscordAuthService, DiscordIdentity } from "./DiscordAuthService.js";

@injectable()
export class DiscordAuthServiceImpl implements DiscordAuthService {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) {}

  validateConfiguration(): void {
    this.getClientCredentials();
    this.getCallbackUrl();
  }

  generateLinkAuthorizationUrl(linkToken: string, redirectUri?: string): string {
    const { clientId } = this.getClientCredentials();
    const callbackUrl = this.getCallbackUrl();
    const scopes = this.configService.getStringArray('auth.providers.discord.scopes').join(' ');
    const state = Buffer.from(JSON.stringify({ linkToken, redirectUri })).toString('base64url');

    const url = new URL('https://discord.com/oauth2/authorize');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('redirect_uri', callbackUrl);
    url.searchParams.set('scope', scopes || 'identify');
    url.searchParams.set('state', state);
    url.searchParams.set('prompt', 'consent');
    return url.toString();
  }

  async exchangeCodeForIdentity(code: string): Promise<DiscordIdentity> {
    const callbackUrl = this.getCallbackUrl();
    const { clientId, clientSecret } = this.getClientCredentials();

    const tokenResponse = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: callbackUrl,
        client_id: clientId,
        client_secret: clientSecret,
      }),
    });

    const tokenJson = await tokenResponse.json() as { access_token?: string; error?: string; error_description?: string };
    if (!tokenResponse.ok || !tokenJson.access_token) {
      throw new Error(tokenJson.error_description || tokenJson.error || 'Failed to exchange Discord authorization code');
    }

    const identityResponse = await fetch('https://discord.com/api/users/@me', {
      headers: {
        Authorization: `Bearer ${tokenJson.access_token}`,
      },
    });

    const identityJson = await identityResponse.json() as DiscordIdentity & { message?: string };
    if (!identityResponse.ok || !identityJson.id) {
      throw new Error(identityJson.message || 'Failed to fetch Discord identity');
    }

    return identityJson;
  }

  private getClientCredentials(): { clientId: string; clientSecret: string } {
    const clientId = this.configService.getString('auth.providers.discord.clientId').trim();
    const clientSecret = this.configService.getString('auth.providers.discord.clientSecret').trim();
    if (!clientId || !clientSecret) {
      throw new Error('Discord identity linking is not configured.');
    }

    return { clientId, clientSecret };
  }

  private getCallbackUrl(): string {
    const configuredCallbackUrl = this.configService.getOptionalString('auth.providers.discord.callbackUrl')?.trim();
    if (configuredCallbackUrl) {
      return configuredCallbackUrl;
    }

    const apiBaseUrl = trimTrailingSlashes(this.configService.getString('apiBaseUrl').trim());
    const rawApiBasePath = trimTrailingSlashes(this.configService.getString('apiBasePath').trim().replace(/^\/+/, ''));
    const apiBasePath = rawApiBasePath ? `/${rawApiBasePath}` : '';
    const callbackUrl = `${apiBaseUrl}${apiBasePath}/auth/discord/callback`;
    if (!apiBaseUrl) {
      throw new Error('Discord identity linking is not configured.');
    }
    return callbackUrl;
  }
}
