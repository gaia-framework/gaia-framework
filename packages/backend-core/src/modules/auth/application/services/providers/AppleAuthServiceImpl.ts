import crypto from 'node:crypto';
import jwt, { JwtPayload } from 'jsonwebtoken';
import { inject, injectable } from "inversify";
import { AppleAuthService } from "./AppleAuthService.js";
import { SharedTypes } from "../../../../../shared/di/types.js";
import { JwtService } from "../../../../../shared/interfaces/JwtService.js";
import { createRemoteJWKSet, jwtVerify } from "jose";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import { LoggerService } from "../../../../../index.js";
import { ConfigService } from '@gaia-framework/config';

const appleJWKS = createRemoteJWKSet(new URL("https://appleid.apple.com/auth/keys"));

@injectable()
export class AppleAuthServiceImpl implements AppleAuthService {
  constructor(
    @inject(SharedTypes.JwtService) private readonly jwtService: JwtService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) { }

  public generateAuthUrl(state: string): string {
    const clientId = this.configService.getString('auth.providers.apple.clientId');
    const redirectURI = this.configService.getString('auth.providers.apple.callbackUrl');
    const scope = "name email";

    const appleAuthURL = new URL("https://appleid.apple.com/auth/authorize");
    appleAuthURL.searchParams.set("response_type", "code");
    appleAuthURL.searchParams.set("response_mode", "form_post");
    appleAuthURL.searchParams.set("client_id", clientId!);
    appleAuthURL.searchParams.set("redirect_uri", redirectURI!);
    appleAuthURL.searchParams.set("scope", scope);
    appleAuthURL.searchParams.set("state", state);

    return appleAuthURL.toString();
  }

  /**
   * Creates the "client_secret" JWT Apple requires for the token exchange.
  */
  public createAppleClientSecret(): string {
    const nowInSeconds = Math.floor(Date.now() / 1000);
    // Apple says exp can be up to 6 months
    const expiresIn = 60 * 60 * 24; // 1 day, for example

    const payload = {
      iss: this.configService.getString('auth.providers.apple.teamId'),
      iat: nowInSeconds,
      exp: nowInSeconds + expiresIn,
      aud: "https://appleid.apple.com",
      sub: this.configService.getString('auth.providers.apple.clientId'),
    };

    // Sign using ES256 (Elliptic Curve) or RS256 depending on .p8 key type.
    // The "kid" (key ID) must match what’s in Apple’s dev portal for that private key
    return this.jwtService.sign(payload, this.getApplePrivateKey(), {
      algorithm: "ES256",
      keyid: this.configService.getString('auth.providers.apple.keyId'),
    });
  }

  public async exchangeCodeForTokens(code: string): Promise<any> {
    // Build client_secret using Apple team info + private key.
    const clientSecret = this.createAppleClientSecret();

    const tokenResponse = await fetch("https://appleid.apple.com/auth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: this.configService.getString('auth.providers.apple.callbackUrl'),
        client_id: this.configService.getString('auth.providers.apple.clientId'),
        client_secret: clientSecret,
      }),
    });

    const tokenJSON: any = await tokenResponse.json();
    if (!tokenResponse.ok || tokenJSON.error) {
      this.loggerService.warn('Apple authorization code exchange rejected', { category: 'provider_rejection' });
      throw new Error('Apple authentication failed.');
    }

    return tokenJSON;
  }

  public decodeIdToken(id_token: string): jwt.JwtPayload {
    const decodedToken = this.jwtService.decode(id_token) as JwtPayload;
    if (!decodedToken) {
      throw new Error("Invalid id_token");
    }
    return decodedToken;
  }

  /**
  * Retrieve Apple .p8 private key from environment variable.
  */
  private getApplePrivateKey(): string {
    return this.configService.getString('auth.providers.apple.privateKey').replace(/\\n/g, "\n");
  }

  public async verifyIdToken(idToken: string, expectedNonce?: string) {
    let verifiedClaims: JwtPayload;

    try {
      const { payload } = await this.jwtVerifyWrapper(idToken, appleJWKS, {
        algorithms: ["RS256"],
      });

      verifiedClaims = payload as JwtPayload;
    } catch (err) {
      this.loggerService.warn('Apple identity token verification rejected', { category: 'invalid_identity_token' });
      throw new Error('Apple identity token is invalid or expired.', { cause: err });
    }

    // Validate claims specific to our configuration
    const configuredAudiences = this.configService.getOptionalStringArray('auth.providers.apple.allowedAudiences') ?? [];
    const acceptedAudiences = configuredAudiences.length > 0
      ? configuredAudiences
      : [
          this.configService.getString('auth.providers.apple.clientId'),
          this.configService.getString('auth.providers.apple.bundleId'),
        ].filter(Boolean);
    const tokenAudiences = Array.isArray(verifiedClaims.aud) ? verifiedClaims.aud : [verifiedClaims.aud];
    if (!tokenAudiences.some(audience => typeof audience === 'string' && acceptedAudiences.includes(audience))) {
      this.loggerService.warn('Apple identity token audience rejected', { category: 'invalid_identity_token' });
      throw new Error('Apple identity token is invalid or expired.');
    }

    if (Date.now() / 1000 > (verifiedClaims.exp || 0)) {
      this.loggerService.info("Token expired");
      throw new Error("Token expired");
    }

    if (expectedNonce) {
      const expectedNonceHash = crypto.createHash('sha256').update(expectedNonce, 'utf8').digest('hex');
      if (verifiedClaims.nonce !== expectedNonceHash) {
        this.loggerService.warn('Apple identity token nonce rejected', { category: 'invalid_identity_token' });
        throw new Error('Apple identity token is invalid or expired.');
      }
    }

    return verifiedClaims;
  }

  public async jwtVerifyWrapper(...args: Parameters<typeof jwtVerify>) {
    return jwtVerify(...args);
  }
}
