import { inject, injectable } from "inversify";
import { UserAppService } from "../../../../../user/application/services/UserAppService.js";
import { ConfigService } from "@gaia-framework/config";
import AuthTypes from "../../../di/types.js";
import { AppleAuthServiceImpl } from "../../../../application/services/providers/AppleAuthServiceImpl.js";
import { AuthAppService, AuthLoginResponse } from "../../../../application/services/auth/AuthAppService.js";
import UserTypes from "../../../../../user/infrastructure/di/types.js";
import { AllowedUserAppService } from "../../../../application/services/access-control/AllowedUserAppService.js";
import { AppleSignInRequestSchema } from "../requests/AppleSignInRequestSchema.js";
import { AppleCallbackRequestSchema } from "../requests/AppleCallbackRequestSchema.js";
import { AppleCallbackDto } from "../../../../application/dtos/requests/AppleCallbackDto.js";
import { AppleSignInDto } from "../../../../application/dtos/requests/AppleSignInDto.js";
import { Response } from "express";
import { AuthenticatedRequest } from "../../../../../../shared/types/authTypes.js";
import CoreTypes from "../../../../../../core/infrastructure/di/types.js";
import { LoggerService } from "../../../../../../index.js";
import { isAllowedUser } from "../../../../application/utils/checkAllowedUser.js";
import { BrowserSessionCookieService } from "../services/BrowserSessionCookieService.js";
import type { TokenResponse } from "../../../../application/services/auth/AuthAppServiceImpl.js";
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import { appleHttpsLoginForAccountReturn } from "../../../../application/services/oauth/AppleAppCallback.js";
import { desktopOrAndroidReturn, requiresHostedSession } from "../../../../application/services/oauth/HostedAccountReturn.js";
import { AppleNativeLinkRequestSchema } from '../requests/AppleNativeLinkRequestSchema.js';
import { sendAppleLinkPage, sendAppleLinkReturnPage } from '../views/appleLinkPage.js';

@injectable()
export class AppleController {
  constructor(
    @inject(UserTypes.UserAppService) private readonly userAppService: UserAppService,
    @inject(AuthTypes.AppleAuthService) private readonly appleAuthService: AppleAuthServiceImpl,
    @inject(AuthTypes.AuthAppService) private readonly authAppService: AuthAppService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(AuthTypes.AllowedUserAppService) private readonly allowedUserAppService: AllowedUserAppService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(AuthTypes.BrowserSessionCookieService) private readonly browserSessionCookies: BrowserSessionCookieService,
  ) {
  }

  authorizeApple(req: AuthenticatedRequest, res: Response) {
    let clientRedirectURI = req.query.redirect_uri as string | undefined;
    const linkToken = typeof req.query.link_token === 'string' ? req.query.link_token : undefined;
    const clientId = req.query.client_id === 'gaia-admin-web' ? 'gaia-admin-web' : 'gaia-web';

    // Since we support multiple frontend client types, hardcoding a single redirect URI isn't ideal
    // Instead, we require the client to provide a redirect_uri query parameter and validate it against an allowlist to prevent abuse
    if (!clientRedirectURI) {
      return res.status(400).json({ error: "Missing redirect_uri parameter." });
    }

    if (!this.isAllowedClientRedirectUri(clientRedirectURI)) {
      return res.status(400).json({ error: "Invalid redirect URI." });
    }

    // Encode clientRedirectURI in state for callback
    const state = Buffer.from(JSON.stringify({ clientRedirectURI, linkToken, clientId })).toString("base64");

    const appleAuthUrl = this.appleAuthService.generateAuthUrl(state);

    res.redirect(appleAuthUrl);
  }

  async handleCallback(req: AuthenticatedRequest, res: Response) {
    this.loggerService.info('CallbackRouter: Received callback request');

    let clientRedirectURI: string | undefined;
    let linkToken: string | undefined;
    let trustedLinkRedirectURI: string | undefined;
    let needsReturnPage = false;
    let verificationChallengeToken: string | undefined;
    let clientId: 'gaia-web' | 'gaia-admin-web' = 'gaia-web';

    const returnLinkResult = (url: URL) => {
      if (needsReturnPage) {
        sendAppleLinkReturnPage(res, url);
      } else {
        res.redirect(url.toString());
      }
    };

    try {
      const parseResult = AppleCallbackRequestSchema.safeParse(req.body);

      if (!parseResult.success) {
        res.status(400).json({ error: parseResult.error });
        return;
      }

      const { code, state, user, error: providerError } = parseResult.data as AppleCallbackDto;

      if (state) {
        try {
          const decodedState = JSON.parse(Buffer.from(state, "base64").toString("utf8"));
          clientRedirectURI = decodedState.clientRedirectURI;
          linkToken = typeof decodedState.linkToken === 'string' ? decodedState.linkToken : undefined;
          verificationChallengeToken = decodedState.verificationChallengeToken;
          clientId = decodedState.clientId === 'gaia-admin-web' ? 'gaia-admin-web' : 'gaia-web';
          if (linkToken) {
            const browserAccess = this.browserSessionCookies.access(req);
            try {
              trustedLinkRedirectURI = await this.authAppService.getIdentityLinkReturnTarget(
                linkToken,
                'apple',
                browserAccess,
              );
              const mode = parseResult.data.continueLink;
              const crossesFormOrigin = desktopOrAndroidReturn(trustedLinkRedirectURI)
                || appleHttpsLoginForAccountReturn(trustedLinkRedirectURI);
              needsReturnPage = (mode === 'auto' && requiresHostedSession(trustedLinkRedirectURI))
                || (mode === '1' && Boolean(crossesFormOrigin));
            } catch (error) {
              // Apple's cross-site form POST does not carry the SameSite=Lax GAIA session.
              // A same-origin continuation checks the browser account before exchanging the code.
              if (error instanceof AppError && error.code === 'account_access_session_mismatch') {
                if (
                  !browserAccess &&
                  requiresHostedSession(clientRedirectURI) &&
                  !parseResult.data.continueLink
                ) {
                  sendAppleLinkPage(res, parseResult.data, req.get('Origin') === 'https://appleid.apple.com');
                } else {
                  sendAppleLinkPage(res);
                }
                return;
              }
              throw error;
            }
          }
        } catch (err) {
          this.loggerService.error("Invalid state format:", err);
          res.status(400).send("Invalid state parameter.");
          return;
        }
      }

      if (!code) {
        if (linkToken && trustedLinkRedirectURI) {
          const redirectUrl = new URL(trustedLinkRedirectURI);
          redirectUrl.searchParams.set('linkProvider', 'apple');
          redirectUrl.searchParams.set('linkStatus', 'error');
          redirectUrl.searchParams.set('error', providerError === 'user_cancelled_authorize'
            ? 'Apple linking was cancelled.'
            : 'Apple could not be linked.');
          redirectUrl.searchParams.set('errorCode', providerError === 'user_cancelled_authorize'
            ? 'identity_link_cancelled'
            : 'identity_link_failed');
          returnLinkResult(redirectUrl);
          return;
        }
        this.loggerService.warn('Apple authorization did not return a code', { category: 'federated_login' });
        res.status(400).send('Missing authorization code from Apple.');
        return;
      }

      const parsedUser = user ? JSON.parse(user) : null;

      const appleTokenResponse = await this.appleAuthService.exchangeCodeForTokens(code);
      const appleClaims = await this.appleAuthService.verifyIdToken(appleTokenResponse.id_token);

      const appleUserId = appleClaims.sub;
      const email = appleClaims.email;
      const firstName = parsedUser?.name?.firstName?.trim();
      const lastName = parsedUser?.name?.lastName?.trim();
      const name = firstName && lastName ? `${firstName} ${lastName}` : firstName || lastName || undefined;

      this.loggerService.info('Received Apple authentication callback', { category: 'federated_login' });
      const allowed = await isAllowedUser(this.allowedUserAppService, email, this.configService);
      if (!allowed) {
        if (linkToken && trustedLinkRedirectURI) {
          const redirectUrl = new URL(trustedLinkRedirectURI);
          redirectUrl.searchParams.set('linkProvider', 'apple');
          redirectUrl.searchParams.set('linkStatus', 'error');
          redirectUrl.searchParams.set(
            'error',
            'This Apple account is not permitted by this GAIA deployment. Ask an administrator to add it to the allowed-user list.',
          );
          redirectUrl.searchParams.set('errorCode', 'identity_link_email_not_allowed');
          returnLinkResult(redirectUrl);
          return;
        }
        res.status(401).json({ error: 'Unauthorized email' });
        return;
      }

      if (!appleUserId) {
        if (linkToken || verificationChallengeToken) {
          throw new Error('Apple identity token did not contain a user identifier.');
        }
        res.status(400).send('Invalid identity response from Apple.');
        return;
      }

      if (linkToken) {
        await this.authAppService.linkAppleIdentity(linkToken, appleUserId, email, name);

        const redirectUrl = new URL(trustedLinkRedirectURI || this.resolveClientRedirectURI());
        redirectUrl.searchParams.set('linkProvider', 'apple');
        redirectUrl.searchParams.set('linkStatus', 'success');
        returnLinkResult(redirectUrl);
        return;
      }

      if (verificationChallengeToken) {
        const verification = await this.authAppService.completeAppleSelfServiceVerification(
          verificationChallengeToken,
          appleUserId,
          req.ip || 'unknown',
          req.headers['user-agent'] || 'unknown',
        );

        const redirectUrl = new URL(this.resolveClientRedirectURI(clientRedirectURI));
        redirectUrl.searchParams.set('selfServiceVerificationStatus', 'success');
        redirectUrl.searchParams.set('selfServiceVerificationProvider', 'apple');
        redirectUrl.searchParams.set('selfServiceVerificationProviderUserId', verification.providerUserId);
        redirectUrl.searchParams.set('selfServiceVerificationToken', verification.verificationToken);
        redirectUrl.searchParams.set('selfServiceVerificationExpiresAt', verification.expiresAt);
        res.redirect(redirectUrl.toString());
        return;
      }

      const internalUserId = await this.userAppService.registerAppleUser(appleUserId, email, name);
      const tokenResponse = await this.authAppService.completeFederatedLogin(internalUserId, 'apple', {
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
        clientId,
      });
      const resolvedClientRedirectURI = this.resolveClientRedirectURI(clientRedirectURI);

      if ('requiresTotp' in tokenResponse && tokenResponse.requiresTotp) {
        const redirectUrl = new URL(resolvedClientRedirectURI);
        redirectUrl.searchParams.set('totpStatus', 'required');
        redirectUrl.searchParams.set('totpChallengeToken', tokenResponse.challengeToken);
        redirectUrl.searchParams.set('totpChallengeExpiresAt', tokenResponse.expiresAt);
        redirectUrl.searchParams.set('totpPrimaryAuthMethod', tokenResponse.primaryAuthMethod);
        res.redirect(redirectUrl.toString());
        return;
      }

      const finalTokenResponse = tokenResponse as TokenResponse;
      await this.browserSessionCookies.replace(req, res, finalTokenResponse.access_token, finalTokenResponse.refresh_token!);
      res.redirect(resolvedClientRedirectURI);
      return;
    } catch (err) {
      this.loggerService.error("Error handling Apple callback:", err);

      if (linkToken) {
        const linkError = this.getIdentityLinkError(err, 'Apple');
        const redirectUrl = new URL(trustedLinkRedirectURI || this.resolveClientRedirectURI());
        redirectUrl.searchParams.set('linkProvider', 'apple');
        redirectUrl.searchParams.set('linkStatus', 'error');
        redirectUrl.searchParams.set('error', linkError.message);
        if (linkError.code) {
          redirectUrl.searchParams.set('errorCode', linkError.code);
        }
        returnLinkResult(redirectUrl);
        return;
      }

      if (verificationChallengeToken) {
        const redirectUrl = new URL(this.resolveClientRedirectURI(clientRedirectURI));
        redirectUrl.searchParams.set('selfServiceVerificationStatus', 'error');
        redirectUrl.searchParams.set('selfServiceVerificationProvider', 'apple');
        redirectUrl.searchParams.set('error', err instanceof Error ? err.message : 'Failed to verify Apple account');
        res.redirect(redirectUrl.toString());
        return;
      }

      res.status(500).send("Internal server error");
      return;
    }
  }

  private resolveClientRedirectURI(clientRedirectURI?: string): string {
    const configuredFrontendUrl = this.configService.getString('frontendBaseUrl');
    if (!clientRedirectURI) {
      return configuredFrontendUrl;
    }

    try {
      const requestedUrl = new URL(clientRedirectURI);
      const configuredUrl = new URL(configuredFrontendUrl);
      const isRequestedLocalhost = requestedUrl.hostname === 'localhost' || requestedUrl.hostname === '127.0.0.1';
      const isConfiguredPublic = configuredUrl.hostname !== 'localhost' && configuredUrl.hostname !== '127.0.0.1';

      if (isRequestedLocalhost && isConfiguredPublic) {
        const rewrittenUrl = new URL(`${requestedUrl.pathname}${requestedUrl.search}${requestedUrl.hash}`, configuredUrl).toString();
        return this.isAllowedClientRedirectUri(rewrittenUrl) ? rewrittenUrl : configuredFrontendUrl;
      }

      return this.isAllowedClientRedirectUri(requestedUrl.toString())
        ? requestedUrl.toString()
        : configuredFrontendUrl;
    } catch {
      return configuredFrontendUrl;
    }
  }

  public async completeNativeLink(req: AuthenticatedRequest, res: Response): Promise<void> {
    const parsed = AppleNativeLinkRequestSchema.safeParse(req.body);
    if (!parsed.success || !req.userId || !req.sessionId || !req.clientId) {
      res.status(parsed.success ? 401 : 400).json({ error: 'Invalid Apple native link request.' });
      return;
    }
    try {
      const claims = await this.appleAuthService.verifyIdToken(parsed.data.idToken, parsed.data.nonce);
      if (!claims.sub) throw new Error('Apple identity token is invalid or expired.');
      await this.authAppService.linkAppleIdentity(
        parsed.data.linkToken,
        claims.sub,
        typeof claims.email === 'string' ? claims.email : undefined,
        parsed.data.name,
        { userId: req.userId, sessionId: req.sessionId, clientId: req.clientId },
      );
      res.status(200).json({ linked: true, provider: 'apple' });
    } catch (error) {
      const linkError = this.getIdentityLinkError(error, 'Apple');
      res.status(linkError.code ? 409 : 400).json({ error: linkError.message, code: linkError.code });
    }
  }

  private isAllowedClientRedirectUri(value: string): boolean {
    try {
      const target = new URL(value);
      if (target.protocol !== 'http:' && target.protocol !== 'https:') return false;

      return this.configService.getStringArray("frontendAllowedUrls").some(base => {
        try {
          return new URL(base).origin === target.origin;
        } catch {
          return false;
        }
      });
    } catch {
      return false;
    }
  }

  private getIdentityLinkError(error: unknown, providerLabel: string): { code?: string; message: string } {
    const message = error instanceof Error ? error.message : String(error);
    if ((error instanceof AppError && error.code === 'identity_link_conflict')
      || message.includes('identity is already linked to another user')
      || message.includes('email is already linked to another user')) {
      return {
        code: 'identity_link_conflict',
        message: `This ${providerLabel} account is linked to another GAIA account. Sign in with that account or unlink it there before linking it here.`,
      };
    }

    return { message: `Failed to link ${providerLabel} account.` };
  }

  private async sendLoginResult(req: AuthenticatedRequest, res: Response, result: AuthLoginResponse): Promise<void> {
    if ('requiresTotp' in result && result.requiresTotp) {
      res.status(200).json(result);
      return;
    }

    const tokenResult = result as TokenResponse;
    await this.browserSessionCookies.replace(req, res, tokenResult.access_token, tokenResult.refresh_token!);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.status(200).json({
      session: tokenResult.session,
      expiresIn: tokenResult.expires_in,
      csrfToken: this.browserSessionCookies.createCsrfToken(tokenResult.session.id),
    });
  }

  public async signInWithApple(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const parseResult = AppleSignInRequestSchema.safeParse(req.body);

      if (!parseResult.success) {
        res.status(400).json({ error: parseResult.error });
        return;
      }

      const { idToken } = parseResult.data as AppleSignInDto;

      if (!idToken) {
        res.status(400).json({ error: "Missing id_token" });
        return;
      }

      const verifiedClaims = await this.appleAuthService.verifyIdToken(idToken);

      const appleUserId = verifiedClaims.sub || "";
      const email = verifiedClaims.email || null;

      const allowed = await isAllowedUser(this.allowedUserAppService, email, this.configService);
      if (!allowed) {
        res.status(401).json({ error: 'Unauthorized email' });
        return;
      }

      const internalUserId = await this.userAppService.registerAppleUser(appleUserId, email, undefined);
      const tokenResponse = await this.authAppService.completeFederatedLogin(internalUserId, 'apple', {
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
        clientId: req.get('X-GAIA-Client') === 'gaia-admin-web' ? 'gaia-admin-web' : 'gaia-web',
      });

      await this.sendLoginResult(req, res, tokenResponse);
    } catch (error) {
      this.loggerService.error("Error during Apple sign-in:", error);
      res.status(500).json({ error: "Internal server error" });
    }
  }
}
