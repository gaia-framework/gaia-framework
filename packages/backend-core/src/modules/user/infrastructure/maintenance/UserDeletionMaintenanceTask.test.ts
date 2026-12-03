import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { UserDeletionMaintenanceTask } from './UserDeletionMaintenanceTask.js';
import { UserRepositoryImpl } from '../persistence/repositories/UserRepositoryImpl.js';
import { WinstonLoggerService } from '../../../../core/infrastructure/services/logging/WinstonLoggerService.js';
import { GoogleIntegrationServiceImpl } from '../../../integrations/application/services/google/GoogleIntegrationServiceImpl.js';
import type { User } from '../../domain/models/User.js';

describe('UserDeletionMaintenanceTask Google cleanup', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function fixture() {
    const config = sandbox.createStubInstance(ConfigService);
    const repository = sandbox.createStubInstance(UserRepositoryImpl);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const google = sandbox.createStubInstance(GoogleIntegrationServiceImpl);
    const user: User = {
      id: 'owner', role: 'user', type: 'user', status: 'pending_deletion', email: 'person@example.com',
      name: 'Person', createdAt: new Date(), updatedAt: new Date()
    };
    repository.findUsersPendingDeletionBefore.resolves([user]);
    repository.purgeAndDeleteUser.resolves();
    repository.deferUserDeletion.resolves();
    google.disconnectAll.resolves();

    return { repository, google, logger, user, task: new UserDeletionMaintenanceTask(config, logger, repository, google) };
  }

  it('revokes owned Google grants before deleting expired accounts', async () => {
    const { task, google, repository } = fixture();

    const result = await task.run({ now: new Date(), trigger: 'interval' });

    expect(result.details).to.deep.equal({ purgedUsers: 1, failedUsers: 0 });
    sinon.assert.calledWithExactly(google.disconnectAll, 'owner');
    expect(google.disconnectAll.calledBefore(repository.purgeAndDeleteUser)).to.equal(true);
  });

  it('keeps the account for a future maintenance retry if provider revocation fails', async () => {
    const { task, google, repository } = fixture();
    google.disconnectAll.rejects(new Error('retry revocation'));
    const now = new Date();

    const result = await task.run({ now, trigger: 'interval' });

    expect(result.details).to.deep.equal({ purgedUsers: 0, failedUsers: 1 });
    sinon.assert.notCalled(repository.purgeAndDeleteUser);
    sinon.assert.calledOnceWithExactly(repository.deferUserDeletion, 'owner', new Date(now.getTime() + 3_600_000));
    google.disconnectAll.resolves();

    expect((await task.run({ now: new Date(), trigger: 'interval' })).details).to.deep.equal({ purgedUsers: 1, failedUsers: 0 });

    sinon.assert.calledWithExactly(repository.purgeAndDeleteUser, 'owner');
  });

  it('continues a mixed batch after failed revocation and logs no provider or account content', async () => {
    const { task, google, repository, logger, user } = fixture();
    repository.findUsersPendingDeletionBefore.resolves([user, { ...user, id: 'other' }]);
    google.disconnectAll.withArgs('owner').rejects(new Error('PRIVATE_PROVIDER_TOKEN person@example.com'));

    const result = await task.run({ now: new Date(), trigger: 'interval' });

    expect(result.details).to.deep.equal({ purgedUsers: 1, failedUsers: 1 });
    sinon.assert.calledWithExactly(google.disconnectAll, 'owner');
    sinon.assert.calledWithExactly(google.disconnectAll, 'other');
    sinon.assert.calledOnceWithExactly(repository.purgeAndDeleteUser, 'other');
    const logs = JSON.stringify([logger.warn.args, logger.debug.args]);

    expect(logs).not.to.include('PRIVATE_PROVIDER_TOKEN').and.not.to.include('person@example.com');
  });

  it('continues after a storage purge failure and leaves cancellation authoritative', async () => {
    const { task, google, repository, user } = fixture();
    repository.findUsersPendingDeletionBefore.resolves([user, { ...user, id: 'other' }]);
    repository.purgeAndDeleteUser.withArgs('owner').rejects(new Error('database unavailable'));

    expect((await task.run({ now: new Date(), trigger: 'interval' })).details).to.deep.equal({ purgedUsers: 1, failedUsers: 1 });

    sinon.assert.calledWithExactly(repository.purgeAndDeleteUser, 'other');

    repository.purgeAndDeleteUser.resetHistory();
    repository.deferUserDeletion.resetHistory();
    const controller = new AbortController();
    google.disconnectAll.callsFake(async () => { controller.abort(); });
    let failure: unknown;

    try { await task.run({ now: new Date(), trigger: 'interval', abortSignal: controller.signal }); } catch (error) { failure = error; }

    expect(failure).to.have.property('name', 'AbortError');
    sinon.assert.notCalled(repository.purgeAndDeleteUser);
    sinon.assert.notCalled(repository.deferUserDeletion);
  });

  it('continues the batch when persisting a retry fails without logging either error', async () => {
    const { task, google, repository, logger, user } = fixture();
    repository.findUsersPendingDeletionBefore.resolves([user, { ...user, id: 'other' }]);
    google.disconnectAll.withArgs('owner').rejects(new Error('PRIVATE_PROVIDER_SECRET'));
    repository.deferUserDeletion.rejects(new Error('PRIVATE_STORAGE_SECRET'));

    expect((await task.run({ now: new Date(), trigger: 'interval' })).details).to.deep.equal({ purgedUsers: 1, failedUsers: 1 });

    sinon.assert.calledOnce(repository.deferUserDeletion);
    sinon.assert.calledOnceWithExactly(repository.purgeAndDeleteUser, 'other');
    expect(JSON.stringify(logger.warn.args)).not.to.include('PRIVATE_PROVIDER_SECRET').and.not.to.include('PRIVATE_STORAGE_SECRET');
  });

  it('propagates cancellation while retry persistence is in progress', async () => {
    const { task, google, repository } = fixture();
    const controller = new AbortController();
    google.disconnectAll.rejects(new Error('provider unavailable'));
    repository.deferUserDeletion.callsFake(async () => { controller.abort(); });
    let failure: unknown;

    try { await task.run({ now: new Date(), trigger: 'interval', abortSignal: controller.signal }); } catch (error) { failure = error; }

    expect(failure).to.have.property('name', 'AbortError');
    sinon.assert.notCalled(repository.purgeAndDeleteUser);
  });
});
