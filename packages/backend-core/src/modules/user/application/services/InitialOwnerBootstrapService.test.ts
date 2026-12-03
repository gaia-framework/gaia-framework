import { expect } from 'chai';
import bcrypt from 'bcrypt';
import sinon from 'sinon';
import type { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import { WinstonLoggerService } from '../../../../core/infrastructure/services/logging/WinstonLoggerService.js';
import type { OwnerBootstrapRepository } from '../../domain/ports/repositories/OwnerBootstrapRepository.js';
import { OwnerBootstrapRepositoryImpl } from '../../infrastructure/persistence/repositories/OwnerBootstrapRepositoryImpl.js';
import { InitialOwnerBootstrapService } from './InitialOwnerBootstrapService.js';
import type { OwnerSignInCapabilities } from '../../domain/models/OwnerBootstrap.js';

describe('InitialOwnerBootstrapService', () => {
  const completedBootstrap = {
    id: 'primary' as const,
    initialOwnerUserId: 'owner-1',
    completedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  let sandbox: sinon.SinonSandbox;
  let repository: sinon.SinonStubbedInstance<OwnerBootstrapRepository>;
  let logger: sinon.SinonStubbedInstance<LoggerService>;
  let service: InitialOwnerBootstrapService;
  let capabilities: OwnerSignInCapabilities;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    repository = sandbox.createStubInstance<OwnerBootstrapRepositoryImpl>(OwnerBootstrapRepositoryImpl);
    logger = sandbox.createStubInstance<WinstonLoggerService>(WinstonLoggerService);
    capabilities = {
      email: true,
      msentra: true,
      apple: true,
      google: true,
      passkey: { enabled: true, allowedAaguids: null },
    };
    service = new InitialOwnerBootstrapService(repository, logger, capabilities);
  });

  afterEach(() => sandbox.restore());

  it('does not validate or hash stale credentials after bootstrap is complete', async () => {
    repository.inspect.resolves({
      bootstrap: completedBootstrap,
      hasOwnerRecord: true,
      hasActiveSignInCapableOwner: true,
    });
    const hash = sandbox.stub(bcrypt, 'hash');

    await service.bootstrapInitialOwner({ email: 'not-an-email', password: 'x' });

    sinon.assert.notCalled(hash);
    sinon.assert.notCalled(repository.bootstrap);
    sinon.assert.calledOnce(logger.warn);
  });

  it('fails a fresh installation without both bootstrap credentials', async () => {
    repository.inspect.resolves({
      bootstrap: { ...completedBootstrap, initialOwnerUserId: null, completedAt: null },
      hasOwnerRecord: false,
      hasActiveSignInCapableOwner: false,
    });

    await expectRejected(
      service.bootstrapInitialOwner({ email: 'owner@example.com' }),
      'INITIAL_OWNER_EMAIL and INITIAL_OWNER_PASSWORD',
    );
    sinon.assert.notCalled(repository.bootstrap);
  });

  it('fails before hashing when email authentication is disabled', async () => {
    repository.inspect.resolves({
      bootstrap: { ...completedBootstrap, initialOwnerUserId: null, completedAt: null },
      hasOwnerRecord: false,
      hasActiveSignInCapableOwner: false,
    });
    capabilities.email = false;
    const hash = sandbox.stub(bcrypt, 'hash');

    await expectRejected(
      service.bootstrapInitialOwner({ email: 'owner@example.com', password: 'password' }),
      'GAIA_AUTH_EMAIL_ENABLED=true',
    );

    sinon.assert.notCalled(hash);
    sinon.assert.notCalled(repository.bootstrap);
  });

  it('seals an upgraded installation without requiring bootstrap credentials', async () => {
    repository.inspect.onFirstCall().resolves({
      bootstrap: { ...completedBootstrap, initialOwnerUserId: null, completedAt: null },
      hasOwnerRecord: true,
      hasActiveSignInCapableOwner: true,
    });
    repository.inspect.onSecondCall().resolves({
      bootstrap: completedBootstrap,
      hasOwnerRecord: true,
      hasActiveSignInCapableOwner: true,
    });
    repository.bootstrap.resolves({ status: 'sealed_existing_owner', userId: 'owner-1' });

    await service.bootstrapInitialOwner({});

    sinon.assert.calledOnceWithExactly(repository.bootstrap);
  });

  it('fails startup when a sealed installation has no usable owner', async () => {
    repository.inspect.resolves({
      bootstrap: completedBootstrap,
      hasOwnerRecord: false,
      hasActiveSignInCapableOwner: false,
    });

    await expectRejected(service.bootstrapInitialOwner({}), 'owner:recover');
  });

  it('validates and hashes an offline owner password reset before persistence', async () => {
    repository.inspectPasswordResetTarget.resolves({
      userId: 'owner-1',
      identityId: 'identity-1',
      passwordHash: 'old-hash',
      authSessionVersion: 2,
      stateVersion: 3,
    });

    await service.resetOwnerPassword({
      email: 'OWNER@example.com',
      password: 'a strong owner password',
    });

    sinon.assert.calledOnceWithExactly(repository.inspectPasswordResetTarget, 'owner@example.com');
    sinon.assert.calledOnce(repository.resetPassword);
    const persisted = repository.resetPassword.firstCall.args[0];
    expect(persisted.email).to.equal('owner@example.com');
    expect(persisted.newPasswordHash).to.not.equal('a strong owner password');
    expect(await bcrypt.compare('a strong owner password', persisted.newPasswordHash)).to.equal(true);
  });

  it('rejects invalid owner reset passwords before repository access', async () => {
    await expectRejected(
      service.resetOwnerPassword({ email: 'owner@example.com', password: 'short' }),
      '12 or more',
    );
    sinon.assert.notCalled(repository.inspectPasswordResetTarget);
    sinon.assert.notCalled(repository.resetPassword);
  });
});

async function expectRejected(promise: Promise<unknown>, message: string): Promise<void> {
  try {
    await promise;
    expect.fail('Expected promise to reject');
  } catch (error) {
    expect(error).to.be.instanceOf(Error).and.have.property('message').that.includes(message);
  }
}
