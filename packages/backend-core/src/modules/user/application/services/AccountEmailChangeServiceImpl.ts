import crypto from 'node:crypto';
import { inject, injectable } from 'inversify';
import { v4 as uuidv4 } from 'uuid';
import type { ConfigService } from '@gaia-framework/config';
import type { EmailService } from '../../../../core/domain/ports/services/EmailService.js';
import type { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import type { SecurityEventService } from '../../../../core/domain/ports/services/security/SecurityEventService.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import type { AuthorizationSessionInvalidationPort } from '../../../../shared/application/services/authorization/AuthorizationSessionInvalidationPort.js';
import { SharedTypes } from '../../../../shared/di/types.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import type { DatabaseUnitOfWork } from '../../../../shared/persistence/DatabaseUnitOfWork.js';
import type { EmailAddressReservationRepository } from '../../domain/ports/repositories/EmailAddressReservationRepository.js';
import type { UserIdentityRepository } from '../../domain/ports/repositories/UserIdentityRepository.js';
import type { UserRepository } from '../../domain/ports/repositories/UserRepository.js';
import { issueEmailAddressReservationToken, parseAndHashEmailAddressReservationToken } from '../../domain/services/EmailAddressReservationTokens.js';
import type { UserService } from '../../domain/services/UserService.js';
import UserTypes from '../../infrastructure/di/types.js';
import type {
  AccountEmailChangeEligibleEmail,
  AccountEmailChangeIdentityProvider,
  AccountEmailChangeService,
  AccountEmailChangeStatus,
  ConfirmAccountEmailChangeResult,
  RequestAccountEmailChangeInput,
} from './AccountEmailChangeService.js';

const FIRST_PARTY_EMAIL_PROVIDERS = ['email', 'google', 'msentra', 'apple'] as const;

@injectable()
export class AccountEmailChangeServiceImpl implements AccountEmailChangeService {
  constructor(
    @inject(UserTypes.UserService) private readonly users: UserService,
    @inject(UserTypes.UserRepository) private readonly userRepository: UserRepository,
    @inject(UserTypes.UserIdentityRepository) private readonly identities: UserIdentityRepository,
    @inject(UserTypes.EmailAddressReservationRepository) private readonly reservations: EmailAddressReservationRepository,
    @inject(SharedTypes.AuthorizationSessionInvalidationPort) private readonly sessionInvalidation: AuthorizationSessionInvalidationPort,
    @inject(CoreTypes.EmailService) private readonly email: EmailService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.SecurityEventService) private readonly securityEvents: SecurityEventService,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @inject(SharedTypes.DatabaseUnitOfWork) private readonly transactions: DatabaseUnitOfWork,
  ) {}

  async getStatus(userId: string): Promise<AccountEmailChangeStatus> {
    const [user, pending] = await Promise.all([
      this.users.findByUserId(userId),
      this.reservations.findActiveByUserPurpose(userId, 'account_email_change'),
    ]);
    if (!user || user.status !== 'active' || user.type !== 'user') {
      throw new AppError(403, 'Account email changes are unavailable.', { code: 'account_email_change_unavailable' });
    }
    const eligibleEmails = await this.findEligibleEmails(userId, user.email);
    return pending
      ? this.toStatus(pending, eligibleEmails)
      : { availability: this.availability, status: 'none', eligibleEmails };
  }

  async request(input: RequestAccountEmailChangeInput): Promise<AccountEmailChangeStatus> {
    const user = await this.users.findByUserId(input.userId);
    if (!user || user.status !== 'active' || user.type !== 'user' || !user.email) {
      throw new AppError(403, 'Account email changes are unavailable.', { code: 'account_email_change_unavailable' });
    }
    if (!input.initiatingSessionId || input.authType !== 'bearer') {
      throw new AppError(403, 'This action requires an interactive user session.', { code: 'assurance_required' });
    }
    this.assertDeliveryAvailable();
    await this.users.verifyAccountEmailChange(input.userId, input, input.ip, input.userAgent);

    const target = this.normalizeEmail(input.newEmail);
    if (target === this.normalizeEmail(user.email)) {
      throw new AppError(400, 'Choose a different email address.', { code: 'email_unchanged' });
    }
    await this.assertEligible(target, input.userId, user.email);
    await this.assertAvailable(target, input.userId);

    const now = new Date();
    const issued = this.issueToken();
    const reservation = {
      id: uuidv4(),
      userId: input.userId,
      purpose: 'account_email_change' as const,
      email: target,
      previousEmail: this.normalizeEmail(user.email),
      expectedUserStateVersion: user.stateVersion ?? 0,
      initiatingSessionId: input.initiatingSessionId,
      tokenHash: issued.tokenHash,
      resendCount: 0,
      resendAvailableAt: this.resendAvailableAt(now),
      createdAt: now,
      updatedAt: now,
      expiresAt: this.expiresAt(now),
      status: 'pending' as const,
    };
    try {
      await this.reservations.createOrReplace(reservation);
    } catch {
      throw this.emailUnavailable();
    }

    try {
      await this.email.sendAccountEmailChangeConfirmationEmail(target, issued.token, reservation.expiresAt, user.name);
    } catch {
      await this.reservations.cancelIfCurrent({
        id: reservation.id,
        userId: input.userId,
        purpose: 'account_email_change',
        expectedTokenHash: reservation.tokenHash,
        now: new Date(),
      });
      this.logger.warn('[AccountEmailChange] Confirmation delivery failed', { userId: input.userId });
      throw new AppError(503, 'The confirmation email could not be delivered.', { code: 'delivery_unavailable' });
    }

    await this.record('account_email_change_requested', input.userId, input.ip, input.userAgent, target);
    return this.toStatus(reservation, await this.findEligibleEmails(input.userId, user.email));
  }

  async resend(userId: string, ip: string, userAgent: string): Promise<AccountEmailChangeStatus> {
    this.assertDeliveryAvailable();
    const pending = await this.requirePending(userId);
    const now = new Date();
    if (pending.resendAvailableAt > now) {
      throw new AppError(429, 'Please wait before requesting another email.', {
        code: 'resend_cooldown',
        details: { resendAvailableAt: pending.resendAvailableAt.toISOString() },
      });
    }
    if (pending.resendCount >= this.maxResends) {
      throw new AppError(429, 'The resend limit has been reached.', { code: 'resend_limit_reached' });
    }
    const user = await this.users.findByUserId(userId);
    if (!user || user.status !== 'active') throw new AppError(404, 'No pending email change was found.', { code: 'not_found' });
    await this.assertEligible(pending.email, userId, user.email);
    await this.assertAvailable(pending.email, userId, pending.id);
    const issued = this.issueToken();
    const expiresAt = this.expiresAt(now);
    const replaced = await this.reservations.replaceToken({
      id: pending.id,
      userId,
      expectedTokenHash: pending.tokenHash,
      tokenHash: issued.tokenHash,
      resendCount: pending.resendCount + 1,
      resendAvailableAt: this.resendAvailableAt(now),
      expiresAt,
      updatedAt: now,
    });
    if (!replaced) throw new AppError(409, 'The pending request changed. Refresh and try again.', { code: 'request_changed' });
    try {
      await this.email.sendAccountEmailChangeConfirmationEmail(pending.email, issued.token, expiresAt, user.name);
    } catch {
      await this.reservations.cancelIfCurrent({
        id: pending.id,
        userId,
        purpose: 'account_email_change',
        expectedTokenHash: issued.tokenHash,
        now: new Date(),
      });
      this.logger.warn('[AccountEmailChange] Confirmation resend delivery failed', { userId });
      throw new AppError(503, 'The confirmation email could not be delivered.', { code: 'delivery_unavailable' });
    }
    await this.record('account_email_change_resent', userId, ip, userAgent, pending.email);
    return this.toStatus({
      email: pending.email,
      resendCount: pending.resendCount + 1,
      resendAvailableAt: this.resendAvailableAt(now),
      expiresAt,
    }, await this.findEligibleEmails(userId, user.email));
  }

  async cancel(userId: string, ip: string, userAgent: string): Promise<void> {
    const cancelled = await this.reservations.cancel(userId, 'account_email_change', new Date());
    if (!cancelled) throw new AppError(404, 'No pending email change was found.', { code: 'not_found' });
    await this.securityEvents.record({
      userId, eventType: 'account_email_change_cancelled', severity: 'info', outcome: 'success',
      ip, userAgent, metadata: null,
    });
  }

  async confirm(token: string, ip: string, userAgent: string): Promise<ConfirmAccountEmailChangeResult> {
    const parsed = parseAndHashEmailAddressReservationToken(
      token,
      this.config.getString('auth.emailConfirmationTokenHmacKey'),
      'account_email_change',
    );
    if (!parsed) throw new AppError(400, 'The confirmation link is invalid.', { code: 'invalid' });
    const confirmation = await this.transactions.execute(async transaction => {
      const result = await this.reservations.confirm('account_email_change', parsed.tokenHash, new Date(), transaction);
      if (result.status !== 'confirmed') return { result, sessionRevocation: null };
      const sessionRevocation = await this.sessionInvalidation.retainOnlySessionInTransaction(
        result.userId,
        result.initiatingSessionId ?? null,
        'account_email_changed',
        transaction,
      );
      return { result, sessionRevocation };
    });
    const { result } = confirmation;
    if (result.status !== 'confirmed') {
      const statusCode = result.status === 'email_unavailable' ? 409 : 400;
      throw new AppError(statusCode, this.confirmationFailureMessage(result.status), { code: result.status });
    }

    await this.sessionInvalidation.publishRetainedSessionRevocation(
      result.userId,
      'account_email_changed',
      confirmation.sessionRevocation!,
    );
    await this.record('account_email_change_confirmed', result.userId, ip, userAgent, result.email);
    return { status: 'confirmed' };
  }

  private async requirePending(userId: string) {
    const pending = await this.reservations.findActiveByUserPurpose(userId, 'account_email_change');
    if (!pending) throw new AppError(404, 'No pending email change was found.', { code: 'not_found' });
    return pending;
  }

  private async assertAvailable(email: string, userId: string, currentReservationId?: string): Promise<void> {
    const canonical = await this.userRepository.findByEmail(email);
    if (canonical && canonical.id !== userId) throw this.emailUnavailable();
    for (const provider of FIRST_PARTY_EMAIL_PROVIDERS) {
      const identities = await this.identities.findAllByProviderEmail(provider, email);
      if (identities.some(identity => identity.verifiedAt && identity.userId !== userId)) throw this.emailUnavailable();
    }
    const reservation = await this.reservations.findActiveByEmail(email);
    if (reservation && reservation.userId !== userId && reservation.id !== currentReservationId) {
      throw this.emailUnavailable();
    }
  }

  private async assertEligible(email: string, userId: string, currentEmail?: string | null): Promise<void> {
    const eligible = await this.findEligibleEmails(userId, currentEmail);
    if (!eligible.some(candidate => candidate.email === email)) {
      throw new AppError(400, 'Choose a verified email linked to this account.', { code: 'email_not_linked' });
    }
  }

  private async findEligibleEmails(userId: string, currentEmail?: string | null): Promise<AccountEmailChangeEligibleEmail[]> {
    const current = currentEmail ? this.normalizeEmail(currentEmail) : null;
    const grouped = new Map<string, Set<AccountEmailChangeIdentityProvider>>();
    for (const identity of await this.identities.findByUserId(userId)) {
      if (!identity.verifiedAt || !identity.email || !this.isEligibleProvider(identity.provider)) continue;
      const email = this.normalizeEmail(identity.email);
      if (email === current) continue;
      const providers = grouped.get(email) ?? new Set<AccountEmailChangeIdentityProvider>();
      providers.add(identity.provider);
      grouped.set(email, providers);
    }
    return [...grouped.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([email, providers]) => ({
        email,
        providers: [...providers].sort((left, right) => left.localeCompare(right)),
      }));
  }

  private isEligibleProvider(provider: string): provider is AccountEmailChangeIdentityProvider {
    return (FIRST_PARTY_EMAIL_PROVIDERS as readonly string[]).includes(provider);
  }

  private normalizeEmail(value: string): string {
    return value.trim().toLowerCase();
  }

  private issueToken() {
    return issueEmailAddressReservationToken(
      'account_email_change',
      this.config.getString('auth.emailConfirmationTokenHmacKey'),
    );
  }

  private expiresAt(now: Date): Date {
    const minutes = this.config.getOptionalNumber('auth.emailChanges.confirmationTtlMinutes') ?? 30;
    return new Date(now.getTime() + minutes * 60_000);
  }

  private resendAvailableAt(now: Date): Date {
    const seconds = this.config.getOptionalNumber('auth.emailChanges.resendCooldownSeconds') ?? 60;
    return new Date(now.getTime() + seconds * 1_000);
  }

  private get maxResends(): number {
    return this.config.getOptionalNumber('auth.emailChanges.maxResends') ?? 5;
  }

  private toStatus(reservation: {
    email: string; expiresAt: Date; resendAvailableAt: Date; resendCount: number;
  }, eligibleEmails: AccountEmailChangeEligibleEmail[]): AccountEmailChangeStatus {
    return {
      availability: this.availability,
      status: 'pending',
      eligibleEmails,
      email: reservation.email,
      expiresAt: reservation.expiresAt.toISOString(),
      resendAvailableAt: reservation.resendAvailableAt.toISOString(),
      resendCount: reservation.resendCount,
    };
  }

  private emailUnavailable(): AppError {
    return new AppError(409, 'That email address is unavailable.', { code: 'email_unavailable' });
  }

  private get availability(): AccountEmailChangeStatus['availability'] {
    return this.email.isDeliveryEnabled() ? 'available' : 'email_delivery_disabled';
  }

  private assertDeliveryAvailable(): void {
    if (this.availability === 'email_delivery_disabled') {
      throw new AppError(503, 'Account email changes require outbound email delivery.', {
        code: 'delivery_unavailable',
      });
    }
  }

  private confirmationFailureMessage(code: string): string {
    if (code === 'expired') return 'The confirmation link has expired.';
    if (code === 'consumed') return 'The confirmation link has already been used.';
    if (code === 'cancelled') return 'The email change request was cancelled.';
    if (code === 'email_unavailable') return 'That email address is unavailable.';
    if (code === 'email_not_linked') return 'That email is no longer linked to this account.';
    if (code === 'stale_user') return 'The account changed after this request was created.';
    return 'The confirmation link is invalid.';
  }

  private async record(eventType: string, userId: string, ip: string, userAgent: string, email: string): Promise<void> {
    const digest = crypto.createHmac('sha256', this.config.getString('auth.emailConfirmationTokenHmacKey'))
      .update(this.normalizeEmail(email))
      .digest('hex');
    await this.securityEvents.record({
      userId, eventType, severity: 'info', outcome: 'success', ip, userAgent,
      metadata: { emailDigest: digest },
    });
  }
}
