import { expect } from 'chai';
import sinon from 'sinon';
import type { ConfigService } from '@gaia-framework/config';
import type { EmailService } from '../../../../core/domain/ports/services/EmailService.js';
import type { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import type { SecurityEventService } from '../../../../core/domain/ports/services/security/SecurityEventService.js';
import type { AuthorizationSessionInvalidationPort } from '../../../../shared/application/services/authorization/AuthorizationSessionInvalidationPort.js';
import type { DatabaseUnitOfWork } from '../../../../shared/persistence/DatabaseUnitOfWork.js';
import type { EmailAddressReservation } from '../../domain/models/EmailAddressReservation.js';
import type { EmailAddressReservationRepository } from '../../domain/ports/repositories/EmailAddressReservationRepository.js';
import type { UserIdentityRepository } from '../../domain/ports/repositories/UserIdentityRepository.js';
import type { UserRepository } from '../../domain/ports/repositories/UserRepository.js';
import type { UserService } from '../../domain/services/UserService.js';
import { AccountEmailChangeServiceImpl } from './AccountEmailChangeServiceImpl.js';

describe('AccountEmailChangeServiceImpl', () => {
  const now = new Date('2026-08-21T12:00:00.000Z');
  let clock: sinon.SinonFakeTimers;
  let users: { findByUserId: sinon.SinonStub; verifyAccountEmailChange: sinon.SinonStub };
  let userRepository: { findByEmail: sinon.SinonStub };
  let identities: { findAllByProviderEmail: sinon.SinonStub; findByUserId: sinon.SinonStub };
  let reservations: {
    findActiveByUserPurpose: sinon.SinonStub;
    findActiveByEmail: sinon.SinonStub;
    createOrReplace: sinon.SinonStub;
    replaceToken: sinon.SinonStub;
    cancelIfCurrent: sinon.SinonStub;
    cancel: sinon.SinonStub;
    confirm: sinon.SinonStub;
  };
  let sessions: {
    retainOnlySessionInTransaction: sinon.SinonStub;
    publishRetainedSessionRevocation: sinon.SinonStub;
  };
  let transactions: { execute: sinon.SinonStub };
  let email: { isDeliveryEnabled: sinon.SinonStub; sendAccountEmailChangeConfirmationEmail: sinon.SinonStub };
  let securityEvents: { record: sinon.SinonStub };
  let service: AccountEmailChangeServiceImpl;

  beforeEach(() => {
    clock = sinon.useFakeTimers(now);
    users = {
      findByUserId: sinon.stub().resolves({
        id: 'user-1', email: 'old@example.com', name: 'GAIA User', status: 'active', type: 'user', stateVersion: 4,
      }),
      verifyAccountEmailChange: sinon.stub().resolves(),
    };
    userRepository = { findByEmail: sinon.stub().resolves(null) };
    identities = {
      findAllByProviderEmail: sinon.stub().resolves([]),
      findByUserId: sinon.stub().resolves([{
        id: 'google-1', userId: 'user-1', provider: 'google', providerUserId: 'google-sub-1',
        email: 'new@example.com', verifiedAt: now, createdAt: now, updatedAt: now,
      }]),
    };
    reservations = {
      findActiveByUserPurpose: sinon.stub().resolves(null),
      findActiveByEmail: sinon.stub().resolves(null),
      createOrReplace: sinon.stub().resolves(),
      replaceToken: sinon.stub().resolves(true),
      cancelIfCurrent: sinon.stub().resolves(true),
      cancel: sinon.stub().resolves(true),
      confirm: sinon.stub(),
    };
    sessions = {
      retainOnlySessionInTransaction: sinon.stub().resolves({ retained: true, revokedSessionIds: ['session-2'] }),
      publishRetainedSessionRevocation: sinon.stub().resolves(),
    };
    transactions = {
      execute: sinon.stub().callsFake(async (work: (transaction: object) => Promise<unknown>) => work({})),
    };
    email = {
      isDeliveryEnabled: sinon.stub().returns(true),
      sendAccountEmailChangeConfirmationEmail: sinon.stub().resolves(),
    };
    securityEvents = { record: sinon.stub().resolves() };
    const config = {
      getString: sinon.stub().withArgs('auth.emailConfirmationTokenHmacKey').returns('test-hmac-key'),
      getOptionalNumber: sinon.stub().callsFake((key: string) => ({
        'auth.emailChanges.confirmationTtlMinutes': 30,
        'auth.emailChanges.resendCooldownSeconds': 60,
        'auth.emailChanges.maxResends': 5,
      }[key])),
    };
    const logger = { warn: sinon.stub(), error: sinon.stub() };

    service = new AccountEmailChangeServiceImpl(
      users as unknown as UserService,
      userRepository as unknown as UserRepository,
      identities as unknown as UserIdentityRepository,
      reservations as unknown as EmailAddressReservationRepository,
      sessions as unknown as AuthorizationSessionInvalidationPort,
      email as unknown as EmailService,
      config as unknown as ConfigService,
      securityEvents as unknown as SecurityEventService,
      logger as unknown as LoggerService,
      transactions as unknown as DatabaseUnitOfWork,
    );
  });

  afterEach(() => {
    clock.restore();
    sinon.restore();
  });

  it('keeps the canonical email unchanged while confirmation is pending', async () => {
    const status = await service.request({
      userId: 'user-1', initiatingSessionId: 'session-1', newEmail: ' NEW@example.com ',
      authType: 'bearer', ip: '127.0.0.1', userAgent: 'test',
    });

    expect(status.status).to.equal('pending');
    expect(status.email).to.equal('new@example.com');
    expect(users.findByUserId.firstCall.returnValue).to.be.instanceOf(Promise);
    expect(reservations.createOrReplace.calledOnce).to.equal(true);
    const saved = reservations.createOrReplace.firstCall.args[0] as EmailAddressReservation;
    expect(saved.previousEmail).to.equal('old@example.com');
    expect(saved.initiatingSessionId).to.equal('session-1');
    expect(saved.tokenHash).to.not.include('email_address_reservation');
  });

  it('rejects a verified first-party identity owned by another user', async () => {
    identities.findAllByProviderEmail.withArgs('google', 'new@example.com').resolves([{
      userId: 'user-2', verifiedAt: now,
    }]);

    let failure: unknown;
    try {
      await service.request({
        userId: 'user-1', initiatingSessionId: 'session-1', newEmail: 'new@example.com',
        authType: 'bearer', ip: '127.0.0.1', userAgent: 'test',
      });
    } catch (error) {
      failure = error;
    }

    expect((failure as { code?: string }).code).to.equal('email_unavailable');
    expect((failure as { statusCode?: number }).statusCode).to.equal(409);
    expect(reservations.createOrReplace.called).to.equal(false);
  });

  it('rejects an address that is not a verified linked identity of this user', async () => {
    identities.findByUserId.resolves([]);

    let failure: unknown;
    try {
      await service.request({
        userId: 'user-1', initiatingSessionId: 'session-1', newEmail: 'other@example.com',
        authType: 'bearer', ip: '127.0.0.1', userAgent: 'test',
      });
    } catch (error) {
      failure = error;
    }

    expect((failure as { code?: string }).code).to.equal('email_not_linked');
    expect(reservations.createOrReplace.called).to.equal(false);
  });

  it('returns distinct eligible linked emails with their provider provenance', async () => {
    identities.findByUserId.resolves([
      { provider: 'google', email: 'SECOND@example.com', verifiedAt: now },
      { provider: 'msentra', email: 'second@example.com', verifiedAt: now },
      { provider: 'apple', email: 'old@example.com', verifiedAt: now },
      { provider: 'discord', email: 'other@example.com', verifiedAt: now },
      { provider: 'email', email: 'unverified@example.com' },
    ]);

    const status = await service.getStatus('user-1');

    expect(status).to.deep.equal({
      availability: 'available',
      status: 'none',
      eligibleEmails: [{ email: 'second@example.com', providers: ['google', 'msentra'] }],
    });
  });

  it('reports disabled delivery without hiding an existing pending request', async () => {
    email.isDeliveryEnabled.returns(false);
    reservations.findActiveByUserPurpose.resolves({
      id: 'reservation-1', userId: 'user-1', purpose: 'account_email_change', email: 'new@example.com',
      previousEmail: 'old@example.com', expectedUserStateVersion: 4, initiatingSessionId: 'session-1',
      tokenHash: 'old-hash', resendCount: 0, resendAvailableAt: now,
      createdAt: now, updatedAt: now, expiresAt: new Date(now.getTime() + 60_000), status: 'pending',
    });

    const status = await service.getStatus('user-1');

    expect(status.availability).to.equal('email_delivery_disabled');
    expect(status.status).to.equal('pending');
  });

  it('rejects a new request before assurance or persistence when delivery is disabled', async () => {
    email.isDeliveryEnabled.returns(false);

    let failure: unknown;
    try {
      await service.request({
        userId: 'user-1', initiatingSessionId: 'session-1', newEmail: 'new@example.com',
        authType: 'bearer', ip: '127.0.0.1', userAgent: 'test',
      });
    } catch (error) {
      failure = error;
    }

    expect((failure as { code?: string }).code).to.equal('delivery_unavailable');
    expect((failure as { statusCode?: number }).statusCode).to.equal(503);
    sinon.assert.notCalled(users.verifyAccountEmailChange);
    sinon.assert.notCalled(reservations.createOrReplace);
  });

  it('rejects resend without replacing the existing token when delivery is disabled', async () => {
    email.isDeliveryEnabled.returns(false);

    let failure: unknown;
    try {
      await service.resend('user-1', '127.0.0.1', 'test');
    } catch (error) {
      failure = error;
    }

    expect((failure as { code?: string }).code).to.equal('delivery_unavailable');
    sinon.assert.notCalled(reservations.replaceToken);
    sinon.assert.notCalled(reservations.cancel);
  });

  it('stores a replacement token before delivering a resend', async () => {
    reservations.findActiveByUserPurpose.resolves({
      id: 'reservation-1', userId: 'user-1', purpose: 'account_email_change', email: 'new@example.com',
      previousEmail: 'old@example.com', expectedUserStateVersion: 4, initiatingSessionId: 'session-1',
      tokenHash: 'old-hash', resendCount: 0, resendAvailableAt: new Date(now.getTime() - 1),
      createdAt: now, updatedAt: now, expiresAt: new Date(now.getTime() + 60_000), status: 'pending',
    });

    await service.resend('user-1', '127.0.0.1', 'test');

    expect(reservations.replaceToken.calledOnce).to.equal(true);
    expect(email.sendAccountEmailChangeConfirmationEmail.calledOnce).to.equal(true);
    sinon.assert.callOrder(reservations.replaceToken, email.sendAccountEmailChangeConfirmationEmail);
  });

  it('cancels only the exact request whose initial delivery failed', async () => {
    email.sendAccountEmailChangeConfirmationEmail.rejects(new Error('smtp details'));

    let failure: unknown;
    try {
      await service.request({
        userId: 'user-1', initiatingSessionId: 'session-1', newEmail: 'new@example.com',
        authType: 'bearer', ip: '127.0.0.1', userAgent: 'test',
      });
    } catch (error) {
      failure = error;
    }

    const saved = reservations.createOrReplace.firstCall.args[0] as EmailAddressReservation;
    expect((failure as { code?: string }).code).to.equal('delivery_unavailable');
    sinon.assert.calledOnceWithMatch(reservations.cancelIfCurrent, {
      id: saved.id,
      userId: 'user-1',
      purpose: 'account_email_change',
      expectedTokenHash: saved.tokenHash,
    });
    sinon.assert.notCalled(reservations.cancel);
  });

  it('cancels the pending request when resend delivery fails', async () => {
    reservations.findActiveByUserPurpose.resolves({
      id: 'reservation-1', userId: 'user-1', purpose: 'account_email_change', email: 'new@example.com',
      previousEmail: 'old@example.com', expectedUserStateVersion: 4, initiatingSessionId: 'session-1',
      tokenHash: 'old-hash', resendCount: 0, resendAvailableAt: new Date(now.getTime() - 1),
      createdAt: now, updatedAt: now, expiresAt: new Date(now.getTime() + 60_000), status: 'pending',
    });
    email.sendAccountEmailChangeConfirmationEmail.rejects(new Error('smtp details'));

    let failure: unknown;
    try {
      await service.resend('user-1', '127.0.0.1', 'test');
    } catch (error) {
      failure = error;
    }

    expect((failure as { code?: string }).code).to.equal('delivery_unavailable');
    expect((failure as { statusCode?: number }).statusCode).to.equal(503);
    sinon.assert.calledOnceWithMatch(reservations.cancelIfCurrent, {
      id: 'reservation-1',
      userId: 'user-1',
      purpose: 'account_email_change',
      expectedTokenHash: sinon.match.string,
    });
    sinon.assert.notCalled(reservations.cancel);
  });

  it('retains only the initiating session after confirmation', async () => {
    reservations.confirm.resolves({
      status: 'confirmed', purpose: 'account_email_change', userId: 'user-1',
      previousEmail: 'old@example.com', email: 'new@example.com', initiatingSessionId: 'session-1',
    });

    await service.confirm(`account_email_change.${'a'.repeat(43)}`, '127.0.0.1', 'test');

    expect(sessions.retainOnlySessionInTransaction.calledOnceWith(
      'user-1', 'session-1', 'account_email_changed', sinon.match.object,
    )).to.equal(true);
    expect(sessions.publishRetainedSessionRevocation.calledOnceWith(
      'user-1', 'account_email_changed', { retained: true, revokedSessionIds: ['session-2'] },
    )).to.equal(true);
  });

  it('confirms an already-delivered token while new delivery is disabled', async () => {
    email.isDeliveryEnabled.returns(false);
    reservations.confirm.resolves({
      status: 'confirmed', purpose: 'account_email_change', userId: 'user-1',
      previousEmail: 'old@example.com', email: 'new@example.com', initiatingSessionId: 'session-1',
    });

    const result = await service.confirm(`account_email_change.${'a'.repeat(43)}`, '127.0.0.1', 'test');

    expect(result).to.deep.equal({ status: 'confirmed' });
    sinon.assert.calledOnce(reservations.confirm);
  });
});
