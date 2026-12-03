import { rejects } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { expect } from 'chai';
import sinon from 'sinon';
import type { ConfigService } from '@gaia-framework/config';
import type { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import type { UserAppService } from '../../../../user/application/services/UserAppService.js';
import type { GoogleIdentityGateway } from '../../ports/GoogleIdentityGateway.js';
import type { FederatedAuthChallenge } from '../../../domain/models/FederatedAuthChallenge.js';
import type { FederatedAuthChallengeRepository } from '../../../domain/ports/repositories/FederatedAuthChallengeRepository.js';
import type { AuthAppService } from '../auth/AuthAppService.js';
import type { AllowedUserAppService } from '../access-control/AllowedUserAppService.js';
import { GoogleAuthServiceImpl } from './GoogleAuthServiceImpl.js';

describe('GoogleAuthServiceImpl', () => {
  let sandbox: sinon.SinonSandbox;
  let storedChallenge: FederatedAuthChallenge | undefined;
  let challenges: FederatedAuthChallengeRepository;
  let identities: GoogleIdentityGateway;
  let authAppService: AuthAppService;
  let userAppService: UserAppService;
  let getString: sinon.SinonStub;
  let isAllowed: sinon.SinonStub;
  let loggerInfo: sinon.SinonStub;
  let loggerWarn: sinon.SinonStub;
  let service: GoogleAuthServiceImpl;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    storedChallenge = undefined;
    challenges = {
      create: sandbox.stub().callsFake(async challenge => { storedChallenge = challenge; }),
      findByChallengeHash: sandbox.stub().callsFake(async hash => (
        storedChallenge?.challengeHash === hash ? storedChallenge : undefined
      )),
      consume: sandbox.stub().resolves(true),
      deleteExpired: sandbox.stub().resolves(0),
    };
    identities = {
      verifyCredential: sandbox.stub().resolves({
        subject: 'google-subject-1',
        email: 'person@gmail.com',
        name: 'Person',
        recoveryEmailAuthoritative: true,
      }),
    };
    authAppService = {
      completeFederatedLogin: sandbox.stub().resolves({
        access_token: 'access-token',
        refresh_token: 'refresh-token',
        token_type: 'Bearer',
        expires_in: 900,
        scope: 'openid profile offline_access',
        session: { id: 'session-1' },
      }),
      linkGoogleIdentity: sandbox.stub().resolves(),
      getIdentityLinkReturnTarget: sandbox.stub().resolves('http://127.0.0.1:54321/account-access/callback'),
      completeGoogleSelfServiceVerification: sandbox.stub().resolves({
        provider: 'google',
        providerUserId: 'google-subject-1',
        verificationToken: 'verification-token',
        expiresAt: '2026-08-21T12:05:00.000Z',
      }),
    } as unknown as AuthAppService;
    userAppService = {
      registerGoogleUser: sandbox.stub().resolves('user-1'),
    } as unknown as UserAppService;
    getString = sandbox.stub();
    getString.withArgs('gaiaAccessMode').returns('open');
    isAllowed = sandbox.stub().resolves(true);
    const configService = {
      getBoolean: sandbox.stub().withArgs('auth.providers.google.enabled').returns(true),
      getOptionalNumber: sandbox.stub().withArgs('auth.providers.google.challengeTtlMinutes').returns(5),
      getString,
    } as unknown as ConfigService;
    loggerInfo = sandbox.stub();
    loggerWarn = sandbox.stub();
    const logger = {
      info: loggerInfo,
      warn: loggerWarn,
      error: sandbox.stub(),
      debug: sandbox.stub(),
    } as LoggerService;
    service = new GoogleAuthServiceImpl(
      challenges,
      identities,
      authAppService,
      userAppService,
      { isAllowed } as unknown as AllowedUserAppService,
      configService,
      logger,
    );
  });

  afterEach(() => sandbox.restore());

  it('stores only challenge and nonce hashes and completes a login once', async () => {
    const challenge = await service.createChallenge({ purpose: 'login', clientId: 'gaia-web' });

    expect(storedChallenge).to.exist;
    expect(storedChallenge!.challengeHash).not.to.equal(challenge.challengeToken);
    expect(storedChallenge!.nonceHash).not.to.equal(challenge.nonce);
    expect(JSON.stringify(storedChallenge)).not.to.include(challenge.challengeToken);
    expect(JSON.stringify(storedChallenge)).not.to.include(challenge.nonce);

    const result = await service.complete({
      purpose: 'login',
      clientId: 'gaia-web',
      challengeToken: challenge.challengeToken,
      nonce: challenge.nonce,
      credential: 'google-id-token',
      ip: '127.0.0.1',
      userAgent: 'test-agent',
    });

    expect(result.kind).to.equal('login');
    sinon.assert.calledOnce(challenges.consume as sinon.SinonStub);
    sinon.assert.calledWith(
      identities.verifyCredential as sinon.SinonStub,
      'google-id-token',
      challenge.nonce,
    );
    sinon.assert.calledWith(userAppService.registerGoogleUser as sinon.SinonStub, 'google-subject-1');
    sinon.assert.calledWith(authAppService.completeFederatedLogin as sinon.SinonStub, 'user-1');
  });

  it('does not create a user when another consumer wins the challenge race', async () => {
    const challenge = await service.createChallenge({ purpose: 'login', clientId: 'gaia-web' });
    (challenges.consume as sinon.SinonStub).resolves(false);

    let failure: unknown;
    try {
      await service.complete({
        purpose: 'login',
        clientId: 'gaia-web',
        challengeToken: challenge.challengeToken,
        nonce: challenge.nonce,
        credential: 'google-id-token',
        ip: '127.0.0.1',
        userAgent: 'test-agent',
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(AppError);
    expect((failure as AppError).code).to.equal('google_challenge_replayed');
    sinon.assert.notCalled(userAppService.registerGoogleUser as sinon.SinonStub);
    sinon.assert.notCalled(authAppService.completeFederatedLogin as sinon.SinonStub);
  });

  it('binds authenticated challenges to the user, session, and authorization token', async () => {
    const challenge = await service.createChallenge({
      purpose: 'identity_link',
      clientId: 'gaia-web',
      userId: 'user-1',
      sessionId: 'session-1',
      authorizationToken: 'link-token',
    });

    let failure: unknown;
    try {
      await service.complete({
        purpose: 'identity_link',
        clientId: 'gaia-web',
        challengeToken: challenge.challengeToken,
        nonce: challenge.nonce,
        credential: 'google-id-token',
        authorizationToken: 'different-token',
        userId: 'user-1',
        sessionId: 'session-1',
        ip: '127.0.0.1',
        userAgent: 'test-agent',
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(AppError);
    expect((failure as AppError).code).to.equal('google_challenge_mismatch');
    sinon.assert.notCalled(identities.verifyCredential as sinon.SinonStub);
    sinon.assert.notCalled(challenges.consume as sinon.SinonStub);
  });

  it('explains a restricted public Google login rejection without consuming the challenge', async () => {
    getString.withArgs('gaiaAccessMode').returns('restricted');
    isAllowed.resolves(false);
    const challenge = await service.createChallenge({ purpose: 'login', clientId: 'gaia-web' });

    let failure: unknown;
    try {
      await service.complete({
        purpose: 'login',
        clientId: 'gaia-web',
        challengeToken: challenge.challengeToken,
        nonce: challenge.nonce,
        credential: 'google-id-token',
        ip: '127.0.0.1',
        userAgent: 'test-agent',
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(AppError);
    expect((failure as AppError).statusCode).to.equal(403);
    expect((failure as AppError).code).to.equal('google_account_not_allowed');
    expect((failure as Error).message).to.include('primary email');
    sinon.assert.calledWithExactly(loggerInfo, 'Google authentication rejected by deployment access policy', {
      provider: 'google',
      context: 'public_login',
      outcome: 'access_policy_rejected',
    });
    sinon.assert.notCalled(loggerWarn);
    sinon.assert.notCalled(challenges.consume as sinon.SinonStub);
  });

  it('explains a restricted Google rejection during authenticated identity linking', async () => {
    getString.withArgs('gaiaAccessMode').returns('restricted');
    isAllowed.resolves(false);
    const challenge = await service.createChallenge({
      purpose: 'identity_link',
      clientId: 'gaia-web',
      userId: 'user-1',
      sessionId: 'session-1',
      authorizationToken: 'link-token',
    });

    let failure: unknown;
    try {
      await service.complete({
        purpose: 'identity_link',
        clientId: 'gaia-web',
        challengeToken: challenge.challengeToken,
        nonce: challenge.nonce,
        credential: 'google-id-token',
        authorizationToken: 'link-token',
        userId: 'user-1',
        sessionId: 'session-1',
        ip: '127.0.0.1',
        userAgent: 'test-agent',
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(AppError);
    expect((failure as AppError).statusCode).to.equal(403);
    expect((failure as AppError).code).to.equal('google_account_not_allowed');
    expect((failure as Error).message).to.include('primary email');
    sinon.assert.calledWithExactly(loggerWarn, 'Google authentication rejected by deployment access policy', {
      provider: 'google',
      context: 'authenticated_account_access',
      outcome: 'access_policy_rejected',
    });
    sinon.assert.notCalled(challenges.consume as sinon.SinonStub);
    sinon.assert.notCalled(authAppService.linkGoogleIdentity as sinon.SinonStub);
  });

  it('returns a sanitized conflict when a Google identity is linked to another user', async () => {
    (authAppService.linkGoogleIdentity as sinon.SinonStub).rejects(
      new Error('google identity is already linked to another user'),
    );
    const challenge = await service.createChallenge({
      purpose: 'identity_link',
      clientId: 'gaia-web',
      userId: 'user-1',
      sessionId: 'session-1',
      authorizationToken: 'link-token',
    });

    let failure: unknown;
    try {
      await service.complete({
        purpose: 'identity_link',
        clientId: 'gaia-web',
        challengeToken: challenge.challengeToken,
        nonce: challenge.nonce,
        credential: 'google-id-token',
        authorizationToken: 'link-token',
        userId: 'user-1',
        sessionId: 'session-1',
        ip: '127.0.0.1',
        userAgent: 'test-agent',
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(AppError);
    expect((failure as AppError).code).to.equal('identity_link_conflict');
    expect((failure as Error).message).not.to.include('another user');
  });

  it('verifies a hosted credential nonce before consuming the one-time link token', async () => {
    const result = await service.completeHostedLink({
      linkToken: 'hosted-link-token',
      nonce: 'hosted-google-nonce',
      credential: 'signed-google-id-token',
    });

    expect(result.returnUri).to.equal('http://127.0.0.1:54321/account-access/callback');

    sinon.assert.callOrder(
      identities.verifyCredential as sinon.SinonStub,
      authAppService.getIdentityLinkReturnTarget as sinon.SinonStub,
      authAppService.linkGoogleIdentity as sinon.SinonStub,
    );
    sinon.assert.calledWithExactly(
      identities.verifyCredential as sinon.SinonStub,
      'signed-google-id-token',
      'hosted-google-nonce',
    );
    sinon.assert.calledWithExactly(
      authAppService.linkGoogleIdentity as sinon.SinonStub,
      'hosted-link-token',
      'google-subject-1',
      'person@gmail.com',
      'Person',
      true,
      undefined,
      undefined,
    );
  });

  it('binds an Apple hosted Google credential to its link request and forwards the browser session', async () => {
    const appleReturn = 'com.gaiaframework.gaia:/account-access/callback?client_state=' + 'a'.repeat(43);
    (authAppService.getIdentityLinkReturnTarget as sinon.SinonStub).resolves(appleReturn);
    const linkToken = 'one-time-link-token';
    const input = { linkToken, browserAccess: 'browser-session', credential: 'signed-google-id-token' };
    const nonce = createHash('sha256').update(linkToken).digest('base64url');

    await rejects(service.completeHostedLink({ ...input, nonce: 'nonce-for-a-different-request' }),
      (error: unknown) => error instanceof AppError && error.code === 'invalid_link_request');
    sinon.assert.notCalled(authAppService.linkGoogleIdentity as sinon.SinonStub);

    const result = await service.completeHostedLink({ ...input, nonce });
    expect(result.returnUri).to.equal(appleReturn);
    sinon.assert.calledWithExactly(identities.verifyCredential as sinon.SinonStub, input.credential, nonce);
    sinon.assert.calledOnceWithExactly(authAppService.linkGoogleIdentity as sinon.SinonStub,
      linkToken, 'google-subject-1', 'person@gmail.com', 'Person', true, undefined, input.browserAccess);
  });

  it('does not consume a hosted link token when Google credential verification fails', async () => {
    (identities.verifyCredential as sinon.SinonStub).rejects(
      new AppError(401, 'Google authentication failed.', { code: 'google_authentication_failed' }),
    );

    let failure: unknown;
    try {
      await service.completeHostedLink({
        linkToken: 'hosted-link-token',
        nonce: 'hosted-google-nonce',
        credential: 'invalid-google-id-token',
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(AppError);
    sinon.assert.notCalled(authAppService.linkGoogleIdentity as sinon.SinonStub);
  });
});
