import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'chai';
import sinon from 'sinon';
import createKnex, { type Knex } from 'knex';
import { ConfigService } from '@gaia-framework/config';
import { KnexUserDao } from './KnexUserDao.js';
import { UserRepositoryImpl } from '../../repositories/UserRepositoryImpl.js';
import { UserDeletionMaintenanceTask } from '../../../maintenance/UserDeletionMaintenanceTask.js';
import { WinstonLoggerService } from '../../../../../../core/infrastructure/services/logging/WinstonLoggerService.js';
import { GoogleIntegrationServiceImpl } from '../../../../../integrations/application/services/google/GoogleIntegrationServiceImpl.js';
import type { OwnerSignInCapabilities } from '../../../../domain/models/OwnerBootstrap.js';
import { up as createUsers } from '../../db/knex/migrations/users/20250623001214_create_users_table.js';
import { up as addStateVersion } from '../../db/knex/migrations/users/20260801000200_add_user_state_version.js';
import { up as createBootstrap } from '../../db/knex/migrations/owner_bootstrap/20260814000100_create_owner_bootstrap_table.js';
import { up, down } from '../../db/knex/migrations/users/20261023000200_add_user_deletion_retry_after.js';

describe('KnexUserDao durable deletion retry fairness', () => {
  const capabilities: OwnerSignInCapabilities = {
    email: true, msentra: true, apple: true, google: true,
    passkey: { enabled: true, allowedAaguids: null },
  };
  const now = new Date('2026-10-23T12:00:00Z');
  const scheduledAt = new Date('2026-10-22T12:00:00Z');
  const sandbox = sinon.createSandbox();
  let filename: string;
  let first: Knex;
  let second: Knex;

  beforeEach(async () => {
    filename = join(tmpdir(), `gaia-deletion-retry-${randomUUID()}.sqlite`);
    first = connection(filename);
    second = connection(filename);

    await first.raw('PRAGMA journal_mode = WAL');
    await createUsers(first);
    await addStateVersion(first);
    await createBootstrap(first);
    await up(first);
    await first.schema.createTable('oauth_tokens', table => {
      table.string('id').primary();
      table.string('userId').notNullable();
      table.string('refreshToken').notNullable();
    });
  });

  afterEach(async () => {
    sandbox.restore();

    await Promise.all([first.destroy(), second.destroy()]);
    await rm(filename, { force: true });
    await rm(`${filename}-wal`, { force: true });
    await rm(`${filename}-shm`, { force: true });
  });

  it('prioritizes never-attempted users then the oldest retry across fresh batch-one task and DAO instances', async () => {
    await seed('a-failing');
    await seed('b-failing');
    await seed('c-healthy');
    await seed('normal', 'active');
    await seed('future', 'pending_deletion', new Date('2026-11-01T12:00:00Z'));

    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalNumber.withArgs('auth.accountDeletion.purgeBatchSize').returns(1);
    const google = sandbox.createStubInstance(GoogleIntegrationServiceImpl);
    google.disconnectAll.resolves();
    google.disconnectAll.withArgs('a-failing').rejects(new Error('synthetic provider failure'));
    google.disconnectAll.withArgs('b-failing').rejects(new Error('synthetic provider failure'));

    for (let pass = 0; pass < 5; pass++) {
      const database = pass % 2 === 0 ? first : second;
      const repository = new UserRepositoryImpl(new KnexUserDao(database, capabilities));
      const task = new UserDeletionMaintenanceTask(config, sandbox.createStubInstance(WinstonLoggerService), repository, google);

      const result = await task.run({ now: new Date(now.getTime() + pass * 3_600_000), trigger: 'interval' });

      expect(result.details).to.deep.equal(pass === 2 ? { purgedUsers: 1, failedUsers: 0 } : { purgedUsers: 0, failedUsers: 1 });
    }

    expect(google.disconnectAll.args.map(args => args[0])).to.deep.equal(['a-failing', 'b-failing', 'c-healthy', 'a-failing', 'b-failing']);

    expect(await first('users').where({ id: 'c-healthy' }).first()).to.be.undefined;
    expect(await first('oauth_tokens').pluck('userId')).to.have.members(['a-failing', 'b-failing', 'normal', 'future']);

    for (const id of ['a-failing', 'b-failing']) {
      const row = await second('users').where({ id }).first();

      expect(new Date(row.deletionScheduledForAt).getTime()).to.equal(scheduledAt.getTime());
      expect(row.deletionRetryAfter).to.not.be.null;

      expect(await new KnexUserDao(second, capabilities).findByUserId(id)).not.to.have.property('deletionRetryAfter');
    }

    for (const id of ['normal', 'future']) expect((await first('users').where({ id }).first()).deletionRetryAfter).to.be.null;
  });

  it('enforces retry eligibility without changing cancelled accounts or their original schedule', async () => {
    await seed('retrying');
    await seed('cancelled');

    const firstDao = new KnexUserDao(first, capabilities);
    const secondDao = new KnexUserDao(second, capabilities);
    const retryAt = new Date(now.getTime() + 3_600_000);

    await firstDao.deferUserDeletion('retrying', retryAt);
    await second('users').where({ id: 'cancelled' }).update({ status: 'active' });
    await firstDao.deferUserDeletion('cancelled', retryAt);
    await firstDao.deferUserDeletion('missing', retryAt);

    expect(await secondDao.findUsersPendingDeletionBefore(now, 1)).to.deep.equal([]);
    expect((await secondDao.findUsersPendingDeletionBefore(retryAt, 1)).map(user => user.id)).to.deep.equal(['retrying']);
    const cancelled = await second('users').where({ id: 'cancelled' }).first();

    expect(cancelled.deletionRetryAfter).to.be.null;
    expect(new Date(cancelled.deletionScheduledForAt).getTime()).to.equal(scheduledAt.getTime());

    expect(await first('oauth_tokens')).to.have.length(2);
  });

  it('rolls the nullable retry column and index down and up without changing users or schedules', async () => {
    await seed('preserved');
    await down(first);

    expect(await first.schema.hasColumn('users', 'deletionRetryAfter')).to.equal(false);
    expect(await first('users')).to.have.length(1);
    await up(first);
    const row = await second('users').where({ id: 'preserved' }).first();

    expect(row.deletionRetryAfter).to.be.null;
    expect(new Date(row.deletionScheduledForAt).getTime()).to.equal(scheduledAt.getTime());

    const indexes = await first.raw('PRAGMA index_list(users)') as { name: string }[];

    expect(indexes.map(index => index.name)).to.include('users_status_deletionRetryAfter_idx');
  });

  async function seed(id: string, status = 'pending_deletion', scheduledFor = scheduledAt): Promise<void> {
    await first('users').insert({ id, status, deletionScheduledForAt: scheduledFor });
    await first('oauth_tokens').insert({ id, userId: id, refreshToken: 'synthetic-retained-credential' });
  }

  function connection(path: string): Knex {
    return createKnex({ client: 'better-sqlite3', connection: { filename: path }, useNullAsDefault: true, pool: { min: 1, max: 1 } });
  }
});
