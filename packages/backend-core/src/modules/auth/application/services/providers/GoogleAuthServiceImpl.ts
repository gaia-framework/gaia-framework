import { requiresHostedSession } from '../oauth/HostedAccountReturn.js';
import crypto from 'node:crypto';
import { inject, injectable } from 'inversify';
import { v4 as uuidv4 } from 'uuid';
import type { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import type { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import type { UserAppService } from '../../../../user/application/services/UserAppService.js';
import UserTypes from '../../../../user/infrastructure/di/types.js';
import { isAllowedUser } from '../../utils/checkAllowedUser.js';
import type { GoogleIdentityGateway } from '../../ports/GoogleIdentityGateway.js';
import type { FederatedAuthChallengeRepository } from '../../../domain/ports/repositories/FederatedAuthChallengeRepository.js';
import type { AuthAppService } from '../auth/AuthAppService.js';
import type { AllowedUserAppService } from '../access-control/AllowedUserAppService.js';
import type { GoogleAuthCompletion, GoogleAuthService, GoogleAuthChallengeResponse } from './GoogleAuthService.js';
import AuthTypes from '../../../infrastructure/di/types.js';

@injectable()
export class GoogleAuthServiceImpl implements GoogleAuthService {
  constructor(
    @inject(AuthTypes.FederatedAuthChallengeRepository)
    private readonly challenges: FederatedAuthChallengeRepository,
    @inject(AuthTypes.GoogleIdentityGateway)
    private readonly identities: GoogleIdentityGateway,
    @inject(AuthTypes.AuthAppService)
    private readonly authAppService: AuthAppService,
    @inject(UserTypes.UserAppService)
    private readonly userAppService: UserAppService,
    @inject(AuthTypes.AllowedUserAppService)
    private readonly allowedUsers: AllowedUserAppService,
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {}

  async createChallenge(input: {
    purpose: 'login' | 'identity_link' | 'self_service_verification';
    clientId: 'gaia-web' | 'gaia-admin-web';
    userId?: string;
    sessionId?: string;
    authorizationToken?: string;
  }): Promise<GoogleAuthChallengeResponse> {
    this.assertEnabled();
    this.assertPurposeBinding(input);

    const challengeToken = crypto.randomBytes(32).toString('base64url');
    const nonce = crypto.randomBytes(32).toString('base64url');
    const ttlMinutes = this.configService.getOptionalNumber('auth.providers.google.challengeTtlMinutes') ?? 5;
    const now = new Date();
    await this.challenges.deleteExpired(now);
    const expiresAt = new Date(now.getTime() + ttlMinutes * 60_000);
    await this.challenges.create({
      id: uuidv4(),
      provider: 'google',
      purpose: input.purpose,
      challengeHash: this.hash(challengeToken),
      nonceHash: this.hash(nonce),
      clientId: input.clientId,
      userId: input.userId,
      sourceSessionId: input.sessionId,
      authorizationTokenHash: input.authorizationToken ? this.hash(input.authorizationToken) : undefined,
      expiresAt,
      createdAt: now,
    });
    this.loggerService.info('Google authentication challenge created', {
      provider: 'google',
      purpose: input.purpose,
      clientId: input.clientId,
    });

    return { challengeToken, nonce, expiresAt: expiresAt.toISOString() };
  }

  async complete(input: {
    purpose: 'login' | 'identity_link' | 'self_service_verification';
    clientId: 'gaia-web' | 'gaia-admin-web';
    challengeToken: string;
    nonce: string;
    credential: string;
    authorizationToken?: string;
    userId?: string;
    sessionId?: string;
    ip: string;
    userAgent: string;
  }): Promise<GoogleAuthCompletion> {
    this.assertEnabled();
    const challenge = await this.challenges.findByChallengeHash(this.hash(input.challengeToken));
    const now = new Date();
    if (!challenge || challenge.consumedAt || challenge.expiresAt <= now) {
      throw new AppError(400, 'Google sign-in challenge is invalid or expired.', { code: 'invalid_google_challenge' });
    }
    if (challenge.purpose !== input.purpose
      || challenge.clientId !== input.clientId
      || challenge.userId !== input.userId
      || challenge.sourceSessionId !== input.sessionId
      || challenge.nonceHash !== this.hash(input.nonce)
      || challenge.authorizationTokenHash !== (input.authorizationToken ? this.hash(input.authorizationToken) : undefined)) {
      throw new AppError(400, 'Google sign-in challenge does not match this request.', { code: 'google_challenge_mismatch' });
    }

    const identity = await this.identities.verifyCredential(input.credential, input.nonce);
    await this.assertIdentityAllowed(
      identity.email,
      input.purpose === 'login' ? 'public_login' : 'authenticated_account_access',
    );
    if (!await this.challenges.consume(challenge.id, now)) {
      this.loggerService.warn('Google authentication challenge replay rejected', {
        provider: 'google',
        purpose: input.purpose,
        clientId: input.clientId,
      });
      throw new AppError(409, 'Google sign-in challenge was already used.', { code: 'google_challenge_replayed' });
    }

    try {
      if (input.purpose === 'identity_link') {
        await this.authAppService.linkGoogleIdentity(
          input.authorizationToken!,
          identity.subject,
          identity.email,
          identity.name,
          identity.recoveryEmailAuthoritative,
        );
        this.loggerService.info('Google identity link completed', { provider: 'google', outcome: 'completed' });
        return { kind: 'identity_link', provider: 'google' };
      }
      if (input.purpose === 'self_service_verification') {
        const result = await this.authAppService.completeGoogleSelfServiceVerification(
          input.authorizationToken!, identity.subject, identity.email, input.ip, input.userAgent,
        );
        this.loggerService.info('Google self-service verification completed', { provider: 'google', outcome: 'completed' });
        return { kind: 'self_service_verification', result };
      }

      const userId = await this.userAppService.registerGoogleUser(
        identity.subject,
        identity.email,
        identity.name,
        identity.recoveryEmailAuthoritative,
        input.ip,
        input.userAgent,
      );
      const result = await this.authAppService.completeFederatedLogin(userId, 'google', {
        ip: input.ip,
        userAgent: input.userAgent,
        clientId: input.clientId,
      });
      this.loggerService.info('Google sign-in completed', { provider: 'google', outcome: 'completed' });
      return { kind: 'login', result };
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (this.isIdentityLinkConflict(error)) {
        throw new AppError(409, 'This Google account is linked to another GAIA account. Sign in with that account or unlink it there before linking it here.', {
          code: 'identity_link_conflict',
        });
      }
      if (message.includes('already exists')) {
        throw new AppError(409, 'A GAIA account already uses this email. Sign in with that account and link Google from Account Access.', {
          code: 'account_link_required',
        });
      }
      throw error;
    }
  }

  async completeNativeLink(input: {
    linkToken: string;
    credential: string;
    userId: string;
    sessionId: string;
    clientId: string;
  }): Promise<{ provider: 'google'; returnUri: string }> {
    this.assertEnabled();
    const identity = await this.identities.verifyCredential(input.credential);
    await this.assertIdentityAllowed(identity.email, 'authenticated_account_access');
    try {
      const returnUri = await this.authAppService.getIdentityLinkReturnTarget(input.linkToken, 'google');
      if (!returnUri) {
        throw new AppError(400, 'Google identity linking request is invalid.', { code: 'invalid_link_request' });
      }
      await this.authAppService.linkGoogleIdentity(
        input.linkToken,
        identity.subject,
        identity.email,
        identity.name,
        identity.recoveryEmailAuthoritative,
        { userId: input.userId, sessionId: input.sessionId, clientId: input.clientId },
      );
      return { provider: 'google', returnUri };
    } catch (error) {
      if (this.isIdentityLinkConflict(error)) {
        throw new AppError(409, 'This Google account is linked to another GAIA account. Sign in with that account or unlink it there before linking it here.', { code: 'identity_link_conflict' });
      }
      throw error;
    }
  }

  async completeHostedLink(input: {
    linkToken: string;
    browserAccess?: string;
    nonce: string;
    credential: string;
  }): Promise<{ provider: 'google'; returnUri: string }> {
    this.assertEnabled();
    const identity = await this.identities.verifyCredential(input.credential, input.nonce);
    await this.assertIdentityAllowed(identity.email, 'authenticated_account_access');
    try {
      const returnUri = await this.authAppService.getIdentityLinkReturnTarget(input.linkToken, 'google');
      if (!returnUri) {
        throw new AppError(400, 'Google identity linking request is invalid.', {
          code: 'invalid_link_request',
        });
      }
      if (
        requiresHostedSession(returnUri) &&
        input.nonce !== crypto.createHash('sha256').update(input.linkToken).digest('base64url')
      ) {
        throw new AppError(400, 'Google identity challenge did not match this request.', {
          code: 'invalid_link_request',
        });
      }
      await this.authAppService.linkGoogleIdentity(
        input.linkToken,
        identity.subject,
        identity.email,
        identity.name,
        identity.recoveryEmailAuthoritative,
        undefined,
        input.browserAccess,
      );
      return { provider: 'google', returnUri };
    } catch (error) {
      if (this.isIdentityLinkConflict(error)) {
        throw new AppError(409, 'This Google account is linked to another GAIA account. Sign in with that account or unlink it there before linking it here.', { code: 'identity_link_conflict' });
      }
      throw error;
    }
  }

  private assertEnabled(): void {
    if (!this.configService.getBoolean('auth.providers.google.enabled')) {
      throw new AppError(404, 'Google sign-in is not enabled.', { code: 'google_auth_disabled' });
    }
  }

  private async assertIdentityAllowed(
    email: string,
    context: 'public_login' | 'authenticated_account_access',
  ): Promise<void> {
    if (await isAllowedUser(this.allowedUsers, email, this.configService)) {
      return;
    }
    const logDetails = {
      provider: 'google',
      context,
      outcome: 'access_policy_rejected',
    };
    if (context === 'public_login') {
      this.loggerService.info('Google authentication rejected by deployment access policy', logDetails);
    } else {
      this.loggerService.warn('Google authentication rejected by deployment access policy', logDetails);
    }
    throw new AppError(403, 'This Google account is not allowed for this GAIA deployment. Choose an allowed Google account or ask an administrator to add its primary email.', {
      code: 'google_account_not_allowed',
    });
  }

  private isIdentityLinkConflict(error: unknown): boolean {
    return (error instanceof AppError && error.code === 'identity_link_conflict')
      || (error instanceof Error && error.message.includes('already linked to another user'));
  }

  private assertPurposeBinding(input: {
    purpose: string;
    userId?: string;
    sessionId?: string;
    authorizationToken?: string;
  }): void {
    const authenticatedPurpose = input.purpose !== 'login';
    if (authenticatedPurpose !== Boolean(input.userId && input.sessionId && input.authorizationToken)) {
      throw new AppError(400, 'Google authentication purpose is missing required session binding.', {
        code: 'invalid_google_challenge_request',
      });
    }
  }

  private hash(value: string): string {
    return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
  }
}
