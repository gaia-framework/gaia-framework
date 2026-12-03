import { createHash, randomUUID } from 'node:crypto';
import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import { EmailAddressReservationRepositoryImpl } from '../../../src/modules/user/infrastructure/persistence/repositories/EmailAddressReservationRepositoryImpl.js';
import { up as createAuthorizationSessions } from '../../../src/modules/auth/infrastructure/persistence/db/knex/migrations/refresh_tokens/20250623003825_create_refresh_tokens_table.js';
import { up as createUsers } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js';
import { up as addUserStateVersion } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/users/20260801000200_add_user_state_version.js';
import { up as createUserIdentities } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/user_identities/20260329000100_create_user_identities_table.js';
import { up as createEmailAddressReservations } from '../../../src/modules/user/infrastructure/persistence/db/knex/migrations/users/20260330000100_create_email_address_reservations_table.js';
import type { EmailAddressReservation } from '../../../src/modules/user/domain/models/EmailAddressReservation.js';

const describePostgres = process.env.GAIA_RUN_POSTGRES_EMAIL_RESERVATION_TESTS === 'true'
  ? describe
  : describe.skip;

describePostgres('email address reservations PostgreSQL concurrency', function () {
  this.timeout(30_000);
  let admin: Knex;
  let firstDatabase: Knex;
  let secondDatabase: Knex;
  let schemaName: string;

  beforeEach(async () => {
    schemaName = `email_reservation_test_${randomUUID().replaceAll('-', '')}`;
    admin = createPostgresClient();
    await admin.raw('CREATE SCHEMA ??', [schemaName]);
    firstDatabase = createPostgresClient(schemaName);
    secondDatabase = createPostgresClient(schemaName);
    await migrateUp(firstDatabase);
  });

  afterEach(async () => {
    await firstDatabase?.destroy();
    await secondDatabase?.destroy();
    if (admin && schemaName) await admin.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schemaName]);
    await admin?.destroy();
  });

  it('allows exactly one user to reserve an email during a concurrent race', async () => {
    const firstUserId = `email-race-user-${randomUUID()}`;
    const secondUserId = `email-race-user-${randomUUID()}`;
    await firstDatabase('users').insert([
      { id: firstUserId, status: 'active', email: `${firstUserId}@example.invalid` },
      { id: secondUserId, status: 'active', email: `${secondUserId}@example.invalid` },
    ]);

    const targetEmail = `reserved-${randomUUID()}@example.invalid`;
    const firstRepository = new EmailAddressReservationRepositoryImpl(firstDatabase);
    const secondRepository = new EmailAddressReservationRepositoryImpl(secondDatabase);
    const results = await Promise.allSettled([
      firstRepository.createOrReplace(createReservation(firstUserId, targetEmail)),
      secondRepository.createOrReplace(createReservation(secondUserId, targetEmail)),
    ]);

    expect(results.filter(result => result.status === 'fulfilled')).to.have.length(1);
    expect(results.filter(result => result.status === 'rejected')).to.have.length(1);
    const pending = await firstDatabase('email_address_reservations')
      .where({ email: targetEmail, status: 'pending' });
    expect(pending).to.have.length(1);
    expect([firstUserId, secondUserId]).to.include(pending[0].user_id);
  });
});

function createReservation(userId: string, email: string): EmailAddressReservation {
  const now = new Date();
  return {
    id: randomUUID(),
    userId,
    purpose: 'account_email_change',
    email,
    previousEmail: `${userId}@example.invalid`,
    expectedUserStateVersion: 0,
    tokenHash: createHash('sha256').update(randomUUID()).digest('hex'),
    resendCount: 0,
    resendAvailableAt: now,
    createdAt: now,
    updatedAt: now,
    expiresAt: new Date(now.getTime() + 30 * 60 * 1000),
    status: 'pending',
  };
}

async function migrateUp(database: Knex): Promise<void> {
  await createUsers(database);
  await addUserStateVersion(database);
  await createUserIdentities(database);
  await createAuthorizationSessions(database);
  await createEmailAddressReservations(database);
}

function createPostgresClient(searchPath?: string): Knex {
  const connectionString = process.env.POSTGRES_INTEGRATION_DATABASE_URL;
  const ssl = process.env.POSTGRES_DATABASE_SSL_ENABLED === 'true'
    ? {
        rejectUnauthorized:
          process.env.POSTGRES_DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false',
      }
    : undefined;
  return createKnex({
    client: 'pg',
    connection: connectionString
      ? { connectionString, ssl }
      : {
          host: process.env.POSTGRES_DATABASE_HOST ?? 'localhost',
          port: Number(process.env.POSTGRES_PORT ?? 5432),
          database: process.env.POSTGRES_DATABASE_NAME ?? 'gaia',
          user: process.env.POSTGRES_USER,
          password: process.env.POSTGRES_PASSWORD,
          ssl,
        },
    ...(searchPath ? { searchPath: [searchPath] } : {}),
    pool: { min: 0, max: 2 },
  });
}
