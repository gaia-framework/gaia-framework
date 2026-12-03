import { inject, injectable } from "inversify";
import { UserAppService } from "../../../../application/services/UserAppService.js";
import AuthTypes from "../../../../../auth/infrastructure/di/types.js";
import { ApiKeyAppService } from "../../../../../auth/application/services/api-keys/ApiKeyAppService.js";
import UserTypes from "../../../di/types.js";
import { AllowedUserAppService } from "../../../../../auth/application/services/access-control/AllowedUserAppService.js";
import { UserRegistrationRequestSchema } from "../requests/UserRegistrationRequestSchema.js";
import { AddEmailSignInMethodRequestSchema } from "../requests/AddEmailSignInMethodRequestSchema.js";
import { UpdateProfileRequestSchema } from "../requests/UpdateProfileRequestSchema.js";
import { UserRegistrationDto } from "../../../../application/dtos/requests/UserRegistrationDto.js";
import { toCurrentUserResponseDto } from '../../../../application/dtos/responses/CurrentUserResponseDto.js';
import { UpdateUserInstructionsRequestSchema } from '../requests/UpdateUserInstructionsRequestSchema.js';
import { Request, Response } from "express";
import { AuthenticatedRequest } from "../../../../../../shared/types/authTypes.js";
import { isAllowedUser } from "../../../../../auth/application/utils/checkAllowedUser.js";
import { z } from 'zod';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../../../../core/infrastructure/di/types.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import { AssuranceEvaluationService } from '../../../../../../core/domain/ports/services/assurance/AssuranceEvaluationService.js';
import { deriveAssurancePrincipalClass } from '../../../../../../core/domain/models/Assurance.js';
import { AuthTokenAppService } from '../../../../../auth/application/services/tokens/AuthTokenAppService.js';
import {
  TurnstileChallengeRequiredDetails,
  TurnstileProtectionService,
} from '../../../../../../core/domain/ports/services/security/TurnstileProtectionService.js';
import { PasskeyAaguidCatalogService } from '../../../../../auth/application/services/passkeys/PasskeyAaguidCatalogService.js';
import crypto from 'node:crypto';
import { UserEventStore } from '../../../../../../core/domain/ports/repositories/users/UserEventStore.js';
import { UserEventBus } from '../../../../../../core/domain/services/user-events/UserEventBus.js';
import type { UserEvent } from '../../../../../../core/domain/models/events/UserEvent.js';
import { resolveUserEventsDeliveryMode } from '../../../../../../shared/runtime/user-events/resolveUserEventsDeliveryMode.js';
import type { LoggerService } from '../../../../../../core/domain/ports/services/LoggerService.js';
import type { AccountEmailChangeService } from '../../../../application/services/AccountEmailChangeService.js';

type FlushableResponse = Response & {
  flush?: () => void;
  flushHeaders?: () => void;
};

const AccountDeletionRequestSchema = z.object({
  confirmationText: z.literal('DELETE MY ACCOUNT'),
  currentPassword: z.string().min(1).optional(),
  verificationToken: z.string().min(1).optional(),
  passkeyVerificationToken: z.string().min(1).optional(),
  totpVerificationToken: z.string().min(1).optional(),
});

const RecoverAccountRequestSchema = z.object({
  token: z.string().min(1),
});

const RequestAccountAccessRecoveryRequestSchema = z.object({
  email: z.string().email(),
  recoveryType: z.enum(['lost_password', 'lost_passkey', 'lost_totp', 'lost_all_factors', 'federated_access_lost']),
});

const CompleteAccountAccessRecoveryRequestSchema = z.object({
  token: z.string().min(1),
  newPassword: z.string().min(8).max(256),
});

const ResendRecoveryEmailRequestSchema = z.object({
  email: z.string().email(),
  turnstileToken: z.string().min(1).optional(),
});

const RECOVERY_RESEND_TURNSTILE_ACTION = 'account_recovery_resend';
const RECOVERY_RESEND_TURNSTILE_ROUTE = 'account_recovery_resend';

const DuplicateAccountResolutionRequestSchema = z.object({
  confirmationText: z.literal('DELETE DUPLICATE ACCOUNT'),
  currentPassword: z.string().min(1).optional(),
  verificationToken: z.string().min(1).optional(),
  passkeyVerificationToken: z.string().min(1).optional(),
  totpVerificationToken: z.string().min(1).optional(),
});

const UpdateAuthenticatorNicknameRequestSchema = z.object({
  nickname: z.string().max(80).optional().nullable(),
});

const ChangePasswordRequestSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8).max(256),
});

const RequestAccountEmailChangeSchema = z.object({
  newEmail: z.string().trim().email().max(320),
  currentPassword: z.string().min(1).optional(),
  verificationToken: z.string().min(1).optional(),
  passkeyVerificationToken: z.string().min(1).optional(),
  totpVerificationToken: z.string().min(1).optional(),
}).strict();

const ConfirmAccountEmailChangeSchema = z.object({
  token: z.string().min(1).max(1024),
}).strict();

const IdentityLinkingStepUpRequestSchema = z.object({
  passkeyVerificationToken: z.string().min(1).optional(),
}).passthrough();

@injectable()
export class UsersController {
  constructor(
    @inject(UserTypes.UserAppService) private readonly userAppService: UserAppService,
    @inject(UserTypes.AccountEmailChangeService) private readonly accountEmailChanges: AccountEmailChangeService,
    @inject(AuthTypes.ApiKeyAppService) private readonly apiKeyAppService: ApiKeyAppService,
    @inject(AuthTypes.AllowedUserAppService) private readonly allowedUserAppService: AllowedUserAppService,
    @inject(AuthTypes.PasskeyAaguidCatalogService) private readonly passkeyAaguidCatalogService: PasskeyAaguidCatalogService,
    @inject(AuthTypes.AuthTokenAppService) private readonly authTokenAppService: AuthTokenAppService,
    @inject(CoreTypes.AssuranceEvaluationService) private readonly assuranceEvaluationService: AssuranceEvaluationService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.TurnstileProtectionService) private readonly turnstileProtectionService: TurnstileProtectionService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.UserEventBus) private readonly userEventBus: UserEventBus,
    @inject(CoreTypes.UserEventStore) private readonly userEventStore: UserEventStore,
  ) {
    this.turnstileProtectionService.initializeRouteMetrics(
      RECOVERY_RESEND_TURNSTILE_ROUTE,
      RECOVERY_RESEND_TURNSTILE_ACTION,
    );
  }

  async getCurrentUser(req: AuthenticatedRequest, res: Response) {
    try {
      res.setHeader('Cache-Control', 'no-store');
      if (!req.userId || !req.user) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      await this.sendCurrentUserResponse(req.userId, res, req.user);
    } catch (error) {
      res.status(500).json({ error: `An error occurred while getting current user: ${error}` });
    }
  }

  async getAccountEmailChangeStatus(req: AuthenticatedRequest, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    try {
      res.status(200).json(await this.accountEmailChanges.getStatus(req.userId));
    } catch (error) {
      this.sendAccountEmailChangeError(error, res);
    }
  }

  async requestAccountEmailChange(req: AuthenticatedRequest, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    const parsed = RequestAccountEmailChangeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid account email change request.', code: 'invalid_request' });
      return;
    }
    if (!req.userId || !req.sessionId) {
      res.status(401).json({ error: 'An interactive user session is required.', code: 'interactive_session_required' });
      return;
    }
    try {
      const status = await this.accountEmailChanges.request({
        userId: req.userId,
        initiatingSessionId: req.sessionId,
        newEmail: parsed.data.newEmail,
        currentPassword: parsed.data.currentPassword,
        verificationToken: parsed.data.verificationToken,
        passkeyVerificationToken: parsed.data.passkeyVerificationToken,
        totpVerificationToken: parsed.data.totpVerificationToken,
        authType: req.authType,
        authIssuedAt: req.authIssuedAt,
        sessionLevel: req.sessionLevel,
        satisfiedMethods: req.satisfiedMethods,
        satisfiedLevels: req.satisfiedLevels,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });
      res.status(202).json(status);
    } catch (error) {
      this.sendAccountEmailChangeError(error, res);
    }
  }

  async resendAccountEmailChange(req: AuthenticatedRequest, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    try {
      res.status(200).json(await this.accountEmailChanges.resend(
        req.userId,
        req.ip || 'unknown',
        req.headers['user-agent'] || 'unknown',
      ));
    } catch (error) {
      this.sendAccountEmailChangeError(error, res);
    }
  }

  async cancelAccountEmailChange(req: AuthenticatedRequest, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    try {
      await this.accountEmailChanges.cancel(
        req.userId,
        req.ip || 'unknown',
        req.headers['user-agent'] || 'unknown',
      );
      res.status(204).send();
    } catch (error) {
      this.sendAccountEmailChangeError(error, res);
    }
  }

  async confirmAccountEmailChange(req: Request, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    const parsed = ConfirmAccountEmailChangeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'The confirmation link is invalid.', code: 'invalid' });
      return;
    }
    try {
      res.status(200).json(await this.accountEmailChanges.confirm(
        parsed.data.token,
        req.ip || 'unknown',
        req.headers['user-agent'] || 'unknown',
      ));
    } catch (error) {
      this.sendAccountEmailChangeError(error, res);
    }
  }

  private sendAccountEmailChangeError(error: unknown, res: Response): void {
    if (error instanceof AppError) {
      res.status(error.statusCode).json(error.toJSON());
      return;
    }
    this.loggerService.error('[AccountEmailChange] Request failed', {
      failureCategory: error instanceof Error ? error.name : 'unknown',
    });
    res.status(500).json({ error: 'The account email request could not be completed.', code: 'internal_error' });
  }

  async getCustomInstructions(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(await this.userAppService.getCustomInstructions(req.userId));
    } catch (error) {
      this.loggerService.error('Custom instructions could not be loaded', {
        userId: req.userId,
        category: error instanceof Error ? error.name : 'unknown_error',
      });
      res.status(500).json({ error: 'Custom instructions are temporarily unavailable' });
    }
  }

  async replaceCustomInstructions(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const parsed = UpdateUserInstructionsRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(await this.userAppService.replaceCustomInstructions(
        req.userId,
        parsed.data.instructions,
      ));
    } catch (error) {
      this.loggerService.error('Custom instructions could not be updated', {
        userId: req.userId,
        category: error instanceof Error ? error.name : 'unknown_error',
      });
      res.status(500).json({ error: 'Custom instructions could not be updated' });
    }
  }

  async getMyEvents(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const sseRes = res as FlushableResponse;
    const lastEventIdRaw = req.get('Last-Event-ID');
    const parsedLastEventId = lastEventIdRaw !== undefined ? Number(lastEventIdRaw) : undefined;
    const afterQueryRaw = req.query.after;
    const parsedAfterQuery = typeof afterQueryRaw === 'string' ? Number(afterQueryRaw) : undefined;

    sseRes.setHeader('Content-Type', 'text/event-stream');
    sseRes.setHeader('Cache-Control', 'no-cache, no-transform');
    sseRes.setHeader('Connection', 'keep-alive');
    sseRes.flushHeaders?.();

    sseRes.write('retry: 3000\n\n');
    sseRes.flush?.();

    let closed = false;
    let lastSequence: number = Number.isFinite(parsedLastEventId)
      ? Number(parsedLastEventId)
      : (Number.isFinite(parsedAfterQuery) ? Number(parsedAfterQuery) : 0);
    let heartbeat: NodeJS.Timeout | undefined;
    let unsubscribe: (() => void) | undefined;
    const hasReplayCursor = Number.isFinite(parsedLastEventId) || Number.isFinite(parsedAfterQuery);
    const deliveryMode = resolveUserEventsDeliveryMode(this.configService);
    let replayedEventCount = 0;

    const writeEvent = (event: UserEvent) => {
      if (closed || event.sequence <= lastSequence) {
        return;
      }

      sseRes.write(`id: ${event.sequence}\n`);
      sseRes.write(`event: ${event.type}\n`);
      sseRes.write(`data: ${JSON.stringify({
        ...event,
        occurredAt: event.occurredAt.toISOString(),
        createdAt: event.createdAt.toISOString(),
      })}\n\n`);
      sseRes.flush?.();

      lastSequence = event.sequence;
    };

    const cleanup = () => {
      if (closed) {
        return;
      }

      closed = true;

      if (heartbeat) {
        clearInterval(heartbeat);
      }

      try {
        unsubscribe?.();
      } catch {
        // no-op
      }

      try {
        sseRes.end();
      } catch {
        // no-op
      }
    };

    req.on('close', cleanup);

    this.loggerService.info('[UsersController] Opening user event stream', {
      userId: req.userId,
      deliveryMode,
      hasReplayCursor,
      lastEventId: Number.isFinite(parsedLastEventId) ? Number(parsedLastEventId) : null,
      after: Number.isFinite(parsedAfterQuery) ? Number(parsedAfterQuery) : null,
    });

    if (deliveryMode === 'durable' && hasReplayCursor) {
      while (!closed) {
        const replayBatch = await this.userEventStore.listAfter(req.userId, lastSequence, { limit: 250 });

        if (replayBatch.length === 0) {
          break;
        }

        for (const event of replayBatch) {
          writeEvent(event);
        }

        replayedEventCount += replayBatch.length;

        if (replayBatch.length < 250) {
          break;
        }
      }

      this.loggerService.info('[UsersController] Replayed user events for stream resume', {
        userId: req.userId,
        replayedEventCount,
        lastSequence,
      });
    } else if (deliveryMode === 'durable') {
      this.loggerService.info('[UsersController] Skipping durable replay for fresh user event stream without cursor', {
        userId: req.userId,
      });
    }

    heartbeat = setInterval(() => {
      if (closed) {
        return;
      }

      try {
        sseRes.write(`: keep-alive ${Date.now()}\n\n`);
        sseRes.flush?.();
      } catch {
        // no-op
      }
    }, 15000);

    unsubscribe = await this.userEventBus.subscribe(req.userId, (event) => {
      writeEvent(event);
    });

    this.loggerService.info('[UsersController] Subscribed to live user events', {
      userId: req.userId,
      lastSequence,
    });
  }

  async unlinkIdentity(req: AuthenticatedRequest, res: Response) {
    try {
      const userId = req.userId;
      const identityIdParam = req.params.identityId;
      const parseResult = IdentityLinkingStepUpRequestSchema.safeParse({
        passkeyVerificationToken: req.headers['x-passkey-verification-token'],
      });

      if (!userId) {
        res.status(401).json({ error: 'Unauthorized: Missing userId' });
        return;
      }

      if (!parseResult.success) {
        res.status(400).json({ error: parseResult.error.flatten() });
        return;
      }

      if (!identityIdParam || Array.isArray(identityIdParam)) {
        res.status(400).json({ error: 'identityId is required' });
        return;
      }

      const identityId = identityIdParam;

      if (!(await this.requireIdentityLinkingAssurance(
        req,
        res,
        'API keys cannot be used to change sign-in methods.',
        'Please sign in again before changing sign-in methods.',
        parseResult.data.passkeyVerificationToken,
      ))) {
        return;
      }

      await this.userAppService.unlinkIdentity(userId, identityId);
      res.status(204).send();
    } catch (error: any) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      if (message === 'Identity not found') {
        res.status(404).json({ error: message });
        return;
      }

      if (message.includes('cannot be unlinked here') || message.includes('must keep at least one first-party sign-in method')) {
        res.status(400).json({ error: message });
        return;
      }

      res.status(500).json({ error: `An error occurred while unlinking identity: ${message}` });
    }
  }

  async revokeAuthenticator(req: AuthenticatedRequest, res: Response) {
    try {
      const userId = req.userId;
      const authenticatorIdParam = req.params.authenticatorId;

      if (!userId) {
        res.status(401).json({ error: 'Unauthorized: Missing userId' });
        return;
      }

      if (!authenticatorIdParam || Array.isArray(authenticatorIdParam)) {
        res.status(400).json({ error: 'authenticatorId is required' });
        return;
      }

      if (!(await this.requireIdentityLinkingAssurance(
        req,
        res,
        'API keys cannot be used to revoke passkeys.',
        'Please sign in again before revoking a passkey.',
      ))) {
        return;
      }

      await this.userAppService.revokeUserAuthenticator(
        userId,
        authenticatorIdParam,
        req.ip || 'unknown',
        req.headers['user-agent'] || 'unknown',
      );
      res.status(204).send();
    } catch (error: any) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      if (message === 'Authenticator not found') {
        res.status(404).json({ error: message });
        return;
      }

      res.status(400).json({ error: message });
    }
  }

  async addEmailSignInMethod(req: AuthenticatedRequest, res: Response) {
    const parseResult = AddEmailSignInMethodRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!(await this.requireIdentityLinkingAssurance(
      req,
      res,
      'API keys cannot be used to add a sign-in method.',
      'Please sign in again before adding a sign-in method.',
    ))) {
      return;
    }

    try {
      await this.userAppService.addEmailSignInMethod(
        req.userId,
        parseResult.data.email,
        parseResult.data.password,
        req.ip || 'unknown',
        req.headers['user-agent'] || 'unknown'
      );
      res.status(200).json({ message: 'Email sign-in method added. Check your inbox to confirm it.' });
    } catch (error) {
      if (error instanceof AppError && error.code === 'delivery_unavailable') {
        res.status(503).json(error.toJSON());
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      res.status(400).json({ error: message });
    }
  }

  async updateProfile(req: AuthenticatedRequest, res: Response) {
    const parseResult = UpdateProfileRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const user = await this.userAppService.updateProfileName(req.userId, parseResult.data.name);
      await this.sendCurrentUserResponse(req.userId, res, user);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      res.status(400).json({ error: message });
    }
  }

  async changePassword(req: AuthenticatedRequest, res: Response) {
    const parseResult = ChangePasswordRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      await this.userAppService.changePassword(
        req.userId,
        {
          currentPassword: parseResult.data.currentPassword,
          newPassword: parseResult.data.newPassword,
          authType: req.authType,
          authIssuedAt: req.authIssuedAt,
          sessionLevel: req.sessionLevel,
          satisfiedMethods: req.satisfiedMethods,
          satisfiedLevels: req.satisfiedLevels,
        },
        req.ip || 'unknown',
        req.headers['user-agent'] || 'unknown',
      );
      res.status(200).json({ message: 'Password changed successfully. Sign in again on other devices.' });
    } catch (error: any) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }

      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  async updateAuthenticatorNickname(req: AuthenticatedRequest, res: Response) {
    const parseResult = UpdateAuthenticatorNicknameRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const authenticatorIdParam = req.params.authenticatorId;
    if (!authenticatorIdParam || Array.isArray(authenticatorIdParam)) {
      res.status(400).json({ error: 'authenticatorId is required' });
      return;
    }

    try {
      await this.userAppService.updateAuthenticatorNickname(
        req.userId,
        authenticatorIdParam,
        parseResult.data.nickname ?? undefined,
      );
      await this.sendCurrentUserResponse(req.userId, res, req.user);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === 'Authenticator not found') {
        res.status(404).json({ error: message });
        return;
      }

      res.status(400).json({ error: message });
    }
  }

  async getApiKeys(req: AuthenticatedRequest, res: Response) {
    try {
      const userId = req.userId;
      if (!userId) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }

      const apiKeys = await this.apiKeyAppService.listApiKeys(userId);

      res.status(200).json(apiKeys || []);
    } catch (error) {
      res.status(500).json({ error: `An error occurred while getting the API keys: ${error}` });
    }
  }

  async createApiKey(req: AuthenticatedRequest, res: Response) {
    try {
      const userId = req.userId;
      const name = req.body.name;

      if (!userId) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }

      const assurance = this.assuranceEvaluationService.evaluate('api_key_creation', {
        userId,
        principalClass: req.principalClass ?? deriveAssurancePrincipalClass(req.user),
        role: req.user?.role,
        userType: req.user?.type,
        authType: req.authType,
        authIssuedAt: req.authIssuedAt,
        sessionLevel: req.sessionLevel,
        satisfiedMethods: req.satisfiedMethods,
        satisfiedLevels: req.satisfiedLevels,
      });
      if (!assurance.satisfied) {
        const message = assurance.reason === 'api_key_disallowed'
          ? 'API keys cannot be used to create additional API keys.'
          : 'Please sign in again before creating an API key.';
        res.status(403).json({ error: message, code: 'assurance_required' });
        return;
      }

      const { secret } = await this.apiKeyAppService.createApiKey({
        userId,
        name,
        createdBy: userId
      });
      res.status(200).json({ apiKey: secret });
    } catch (error) {
      res.status(500).json({ error: `An error occurred while creating the API key: ${error}` });
    }
  }

  async revokeApiKey(req: any, res: Response) {
    try {
      const userId = req.userId;
      const apiKeyId = req.params.keyId;

      if (!userId) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }

      await this.apiKeyAppService.revokeApiKey(userId, apiKeyId);
      res.status(204).end();
    } catch (error) {
      res.status(500).json({ error: `An error ocurred while revoking your API key ${error}` });
    }
  }

  async register(req: Request, res: Response) {
    const parseResult = UserRegistrationRequestSchema.safeParse(req.body);

    if (!parseResult.success) {
      res.status(400).json({ errors: parseResult.error });
      return;
    }

    try {
      const dto: UserRegistrationDto = parseResult.data;
      const ip = req.ip || "unknown";
      const userAgent = req.headers['user-agent'] || "unknown";

      const allowed = await isAllowedUser(this.allowedUserAppService, dto.email, this.configService);
      if (!allowed) {
        res.status(401).json({ error: 'Unauthorized email' });
        return;
      }

      const user = await this.userAppService.registerUser(dto, ip, userAgent);
      res.status(200).json({
        userId: user.id,
        email: user.email,
        name: user.name,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt
      });
    } catch (error: any) {
      if (error instanceof AppError && error.code === 'delivery_unavailable') {
        res.status(503).json(error.toJSON());
        return;
      }
      res.status(500).json({ error: `An error occurred while registering user: ${error.message}` });
    }
  }

  async confirmEmail(req: Request, res: Response): Promise<void> {
    try {
      const { token } = req.query;
      await this.userAppService.confirmEmail(token as string);
      res.status(200).json({ message: 'Email confirmed successfully' });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  }

  async requestAccountDeletion(req: AuthenticatedRequest, res: Response): Promise<void> {
    const parseResult = AccountDeletionRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const result = await this.userAppService.requestAccountDeletion(
        req.userId,
        {
          confirmationText: parseResult.data.confirmationText,
          currentPassword: parseResult.data.currentPassword,
          verificationToken: parseResult.data.verificationToken,
          passkeyVerificationToken: parseResult.data.passkeyVerificationToken,
          totpVerificationToken: parseResult.data.totpVerificationToken,
          authType: req.authType,
          authIssuedAt: req.authIssuedAt,
          sessionLevel: req.sessionLevel,
          satisfiedMethods: req.satisfiedMethods,
          satisfiedLevels: req.satisfiedLevels,
        },
        req.ip || 'unknown',
        req.headers['user-agent'] || 'unknown',
      );

      res.status(200).json({
        message: 'Account deletion scheduled successfully',
        scheduledFor: result.scheduledFor,
      });
    } catch (error: any) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }
      res.status(400).json({ error: error.message });
    }
  }

  async recoverAccount(req: Request, res: Response): Promise<void> {
    const parseResult = RecoverAccountRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    try {
      await this.userAppService.recoverAccount(
        parseResult.data.token,
        req.ip || 'unknown',
        req.headers['user-agent'] || 'unknown',
      );
      res.status(200).json({ message: 'Account recovered successfully' });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  }

  async requestAccountAccessRecovery(req: Request, res: Response): Promise<void> {
    const parseResult = RequestAccountAccessRecoveryRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    try {
      await this.userAppService.requestAccountAccessRecovery(
        parseResult.data,
        req.ip || 'unknown',
        req.headers['user-agent'] || 'unknown',
      );
      res.status(200).json({ message: 'If a recoverable account exists, a recovery email will be sent shortly.' });
    } catch {
      res.status(200).json({ message: 'If a recoverable account exists, a recovery email will be sent shortly.' });
    }
  }

  async getAccountAccessRecoveryStatus(req: Request, res: Response): Promise<void> {
    const parseResult = RecoverAccountRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    try {
      const status = await this.userAppService.getAccountAccessRecoveryStatus(
        parseResult.data.token,
        req.ip || 'unknown',
        req.headers['user-agent'] || 'unknown',
      );
      res.status(200).json(status);
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  }

  async completeAccountAccessRecovery(req: Request, res: Response): Promise<void> {
    const parseResult = CompleteAccountAccessRecoveryRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    try {
      await this.userAppService.completeAccountAccessRecovery(
        parseResult.data.token,
        parseResult.data.newPassword,
        req.ip || 'unknown',
        req.headers['user-agent'] || 'unknown',
      );
      res.status(200).json({ message: 'Account access recovered successfully' });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  }

  async cancelAccountAccessRecovery(req: Request, res: Response): Promise<void> {
    const parseResult = RecoverAccountRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    try {
      await this.userAppService.cancelAccountAccessRecovery(
        parseResult.data.token,
        req.ip || 'unknown',
        req.headers['user-agent'] || 'unknown',
      );
      res.status(200).json({ message: 'Recovery request canceled successfully' });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  }

  async resendRecoveryEmail(req: Request, res: Response): Promise<void> {
    const parseResult = ResendRecoveryEmailRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    const ip = req.ip || 'unknown';
    const userAgent = req.headers['user-agent'] || 'unknown';
    const protectionResult = await this.turnstileProtectionService.enforceIfNeeded({
      ip,
      userAgent,
      turnstileToken: parseResult.data.turnstileToken,
      requestEventType: 'account_recovery_resend_public_request',
      requiredEventType: 'account_recovery_resend_turnstile_required',
      failedEventType: 'account_recovery_resend_turnstile_failed',
      succeededEventType: 'account_recovery_resend_turnstile_succeeded',
      threshold: this.configService.getOptionalNumber('auth.turnstile.recoveryResendMaxRequestsBeforeChallenge') ?? 3,
      route: RECOVERY_RESEND_TURNSTILE_ROUTE,
      action: RECOVERY_RESEND_TURNSTILE_ACTION,
      message: 'Additional verification is required before another recovery email can be sent.',
    });
    if (!protectionResult.allowed) {
      this.sendTurnstileRequired(res, protectionResult.message, protectionResult.details);
      return;
    }

    try {
      await this.userAppService.resendAccountRecoveryEmail(
        parseResult.data.email,
        ip,
        userAgent,
      );
      res.status(200).json({ message: 'If the account is pending deletion, a recovery email will be sent shortly.' });
    } catch {
      res.status(200).json({ message: 'If the account is pending deletion, a recovery email will be sent shortly.' });
    }
  }

  private sendTurnstileRequired(
    res: Response,
    message: string,
    details: TurnstileChallengeRequiredDetails,
  ) {
    res.status(403).json(new AppError(403, message, {
      code: 'turnstile_required',
      details,
    }).toJSON());
  }

  private async sendCurrentUserResponse(userId: string, res: Response, userOverride?: AuthenticatedRequest['user']) {
    const user = userOverride ?? await this.userAppService.findByUserId(userId);
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const identities = await this.userAppService.getUserIdentities(userId);
    const authenticators = await this.userAppService.getUserAuthenticators(userId);
    const metadataMap = await this.passkeyAaguidCatalogService.resolveMany(
      authenticators.map((authenticator) => authenticator.aaguid ?? '').filter(Boolean),
    );

    res.status(200).json(toCurrentUserResponseDto(
      user,
      identities,
      authenticators,
      (authenticator) => authenticator.aaguid ? metadataMap.get(authenticator.aaguid.toLowerCase()) : undefined,
    ));
  }

  async getDuplicateAccountSummary(req: AuthenticatedRequest, res: Response): Promise<void> {
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const summary = await this.userAppService.getDuplicateAccountSummary(req.userId);
      res.status(200).json({ summary });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  }

  async resolveDuplicateAccount(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const parseResult = DuplicateAccountResolutionRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    try {
      const result = await this.userAppService.resolveDuplicateAccount(
        req.userId,
        {
          confirmationText: parseResult.data.confirmationText,
          currentPassword: parseResult.data.currentPassword,
          verificationToken: parseResult.data.verificationToken,
          passkeyVerificationToken: parseResult.data.passkeyVerificationToken,
          totpVerificationToken: parseResult.data.totpVerificationToken,
          authType: req.authType,
          authIssuedAt: req.authIssuedAt,
          sessionLevel: req.sessionLevel,
          satisfiedMethods: req.satisfiedMethods,
          satisfiedLevels: req.satisfiedLevels,
        },
        req.ip || 'unknown',
        req.headers['user-agent'] || 'unknown',
      );
      res.status(200).json(result);
    } catch (error: any) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }
      res.status(400).json({ error: error.message });
    }
  }

  private requireIdentityLinkingAssurance(
    req: AuthenticatedRequest,
    res: Response,
    apiKeyMessage: string,
    interactiveMessage: string,
    passkeyVerificationToken?: string,
  ): Promise<boolean> {
    const assurance = this.assuranceEvaluationService.evaluate('identity_linking', {
      userId: req.userId,
      principalClass: req.principalClass ?? deriveAssurancePrincipalClass(req.user),
      role: req.user?.role,
      userType: req.user?.type,
      authType: req.authType,
      authIssuedAt: req.authIssuedAt,
      sessionLevel: req.sessionLevel,
      satisfiedMethods: req.satisfiedMethods,
      satisfiedLevels: req.satisfiedLevels,
    });

    if (assurance.satisfied) {
      return Promise.resolve(true);
    }

    if (assurance.reason === 'api_key_disallowed') {
      res.status(403).json({
        error: apiKeyMessage,
        code: 'assurance_required',
      });
      return Promise.resolve(false);
    }

    if (passkeyVerificationToken && req.userId) {
      return this.consumeIdentityLinkingPasskeyVerification(req, res, passkeyVerificationToken, interactiveMessage);
    }

    res.status(403).json({
      error: interactiveMessage,
      code: 'assurance_required',
    });
    return Promise.resolve(false);
  }

  private async consumeIdentityLinkingPasskeyVerification(
    req: AuthenticatedRequest,
    res: Response,
    passkeyVerificationToken: string,
    interactiveMessage: string,
  ): Promise<boolean> {
    try {
      const tokenHash = crypto.createHmac('sha256', this.configService.getString('auth.identityLinkTokenHmacKey'))
        .update(passkeyVerificationToken)
        .digest();
      const verificationRecord = await this.authTokenAppService.findByTokenHash(tokenHash, 'passkey_step_up_verification');

      if (!verificationRecord
        || verificationRecord.userId !== req.userId
        || verificationRecord.metadata?.requestedAction !== 'identity_linking') {
        throw new AppError(403, interactiveMessage, { code: 'assurance_required' });
      }

      const assurance = this.assuranceEvaluationService.evaluate('identity_linking', {
        userId: req.userId,
        principalClass: req.principalClass ?? deriveAssurancePrincipalClass(req.user),
        role: req.user?.role,
        userType: req.user?.type,
        authType: req.authType,
        authIssuedAt: req.authIssuedAt,
        sessionLevel: req.sessionLevel,
        satisfiedMethods: ['passkey'],
        satisfiedLevels: ['phishing_resistant'],
      });

      if (!assurance.satisfied) {
        throw new AppError(403, interactiveMessage, { code: 'assurance_required' });
      }

      await this.authTokenAppService.markUsed(verificationRecord.id, req.ip || 'unknown', req.headers['user-agent'] || 'unknown');
      return true;
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return false;
      }

      res.status(403).json({ error: interactiveMessage, code: 'assurance_required' });
      return false;
    }
  }
}
